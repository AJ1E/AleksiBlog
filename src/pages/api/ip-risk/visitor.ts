import net from "node:net";
import type { APIRoute } from "astro";
import { BFF_TIMEOUT_MS, fetchBackendJson, maskIp } from "../../../lib/bff";

export const prerender = false;

const TRUST_PROXY_HEADERS = process.env.TRUST_PROXY_HEADERS === "1";

const UNAVAILABLE_MESSAGE = "访客 IP 画像服务暂时不可用，请稍后再试。";

export const GET: APIRoute = async ({ request }) => {
  const ip = getVisitorIp(request.headers);
  if (!ip) {
    return json(
      {
        unavailable: true,
        reason: "visitor-ip-unavailable",
        message: "当前环境没有提供可识别的公网访客 IP。部署到服务器并配置反向代理后即可显示真实访问 IP。",
      },
      200,
    );
  }

  const upstreamRequest = new Request(request.url, {
    method: "GET",
    headers: { accept: "application/json" },
    signal: request.signal,
  });

  const result = await fetchBackendJson("ip-risk", "/api/ip-risk/lookup", upstreamRequest, {
    searchParams: new URLSearchParams({ ip }),
    timeoutMs: BFF_TIMEOUT_MS.query,
    forwardBody: false,
  });

  if (!result.ok) {
    if (result.kind === "aborted") {
      return json(
        {
          unavailable: true,
          reason: "request-cancelled",
          message: "请求已取消。",
        },
        499,
      );
    }

    return json(
      {
        unavailable: true,
        reason: "ip-risk-helper-unreachable",
        message: UNAVAILABLE_MESSAGE,
      },
      200,
    );
  }

  if (!result.data || typeof result.data !== "object" || Array.isArray(result.data)) {
    return json(
      {
        unavailable: true,
        reason: "ip-risk-helper-unreachable",
        message: UNAVAILABLE_MESSAGE,
      },
      200,
    );
  }

  return json(stripVisitorIpRisk(result.data), 200);
};

function stripVisitorIpRisk(body: unknown): unknown {
  if (!body || typeof body !== "object") return body;
  const snapshot = body as Record<string, any>;

  return {
    ...snapshot,
    egress: snapshot.egress
      ? { ...snapshot.egress, ip: maskIp(snapshot.egress.ip) }
      : snapshot.egress,
    network: snapshot.network
      ? { ...snapshot.network, rdns: null, cidr: null }
      : snapshot.network,
    traces: snapshot.traces
      ? {
          claude: snapshot.traces.claude
            ? { ...snapshot.traces.claude, ip: maskIp(snapshot.traces.claude.ip) }
            : snapshot.traces.claude,
          cloudflare: snapshot.traces.cloudflare
            ? { ...snapshot.traces.cloudflare, ip: maskIp(snapshot.traces.cloudflare.ip) }
            : snapshot.traces.cloudflare,
        }
      : snapshot.traces,
    locked: { fullIp: true, rdns: true, cidr: true },
  };
}

function getVisitorIp(headers: Headers): string {
  // Nginx overwrites X-Real-IP with the TCP peer address. Never trust a
  // client-supplied forwarding header unless that reverse-proxy contract has
  // explicitly been enabled in production.
  if (!TRUST_PROXY_HEADERS) return "";
  const candidates = [headers.get("x-real-ip")];

  return candidates.map(cleanIpCandidate).find(isPublicIp) || "";
}

function cleanIpCandidate(value: string | null | undefined): string {
  const raw = String(value || "").trim().replace(/^"|"$/g, "");
  if (!raw) return "";
  if (raw.startsWith("[") && raw.includes("]")) return raw.slice(1, raw.indexOf("]"));
  if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(raw)) return raw.slice(0, raw.lastIndexOf(":"));
  return raw;
}

function isPublicIp(value: string): boolean {
  if (!value) return false;
  const family = net.isIP(value);
  if (family === 4) return isPublicIpv4(value);
  if (family === 6) return isPublicIpv6(value);
  return false;
}

function isPublicIpv4(value: string): boolean {
  const parts = value.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  return true;
}

function isPublicIpv6(value: string): boolean {
  const groups = parseIpv6Hextets(value);
  if (!groups) return false;

  const isAllZeroPrefix =
    groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0;

  // :: and ::1
  if (isAllZeroPrefix && groups[5] === 0 && groups[6] === 0 && (groups[7] === 0 || groups[7] === 1)) {
    return false;
  }

  // IPv4-mapped IPv6 (::ffff:a.b.c.d)
  if (isAllZeroPrefix && groups[5] === 0xffff) {
    const ipv4 = [
      (groups[6] >> 8) & 0xff,
      groups[6] & 0xff,
      (groups[7] >> 8) & 0xff,
      groups[7] & 0xff,
    ].join(".");
    return isPublicIpv4(ipv4);
  }

  // fc00::/7 (Unique local), fe80::/10 (Link-local), ff00::/8 (Multicast)
  if ((groups[0] & 0xfe00) === 0xfc00) return false;
  if ((groups[0] & 0xffc0) === 0xfe80) return false;
  if ((groups[0] & 0xff00) === 0xff00) return false;
  // 2001:db8::/32 (Documentation)
  if (groups[0] === 0x2001 && groups[1] === 0x0db8) return false;

  return true;
}

function parseIpv6Hextets(value: string): number[] | null {
  const lower = value.toLowerCase();
  const [headPart, tailPart, ...extra] = lower.split("::");
  if (extra.length > 0) return null;

  const parseSegment = (segment: string): number[] | null => {
    if (!segment) return [];
    const parts = segment.split(":");
    const out: number[] = [];
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      if (part.includes(".")) {
        if (i !== parts.length - 1 || net.isIP(part) !== 4) return null;
        const octets = part.split(".").map(Number);
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
        out.push(Number.parseInt(part, 16));
      }
    }
    return out;
  };

  const head = parseSegment(headPart);
  if (!head) return null;

  if (tailPart === undefined) {
    return head.length === 8 ? head : null;
  }

  const tail = parseSegment(tailPart);
  if (!tail) return null;

  const missing = 8 - (head.length + tail.length);
  if (missing < 1) return null;

  return [...head, ...new Array<number>(missing).fill(0), ...tail];
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
