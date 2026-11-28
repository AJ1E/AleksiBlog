import type { APIContext } from "astro";

export type BackendId = "ai-usage" | "ip-risk" | "server-status" | "notes-sync";

const BACKEND_DEFAULTS: Record<BackendId, string> = {
  "ai-usage": "http://127.0.0.1:8787",
  "ip-risk": "http://127.0.0.1:8788",
  "server-status": "http://127.0.0.1:8789",
  "notes-sync": "http://127.0.0.1:8790",
};

const ENV_KEY: Record<BackendId, string> = {
  "ai-usage": "AI_USAGE_BACKEND_URL",
  "ip-risk": "IP_RISK_BACKEND_URL",
  "server-status": "SERVER_STATUS_BACKEND_URL",
  "notes-sync": "NOTES_SYNC_BACKEND_URL",
};

/**
 * Total BFF deadlines (request + response body). Kept shorter than Nginx
 * proxy timeouts where applicable so Astro returns structured JSON errors.
 */
export const BFF_TIMEOUT_MS = {
  query: 15_000,
  ipRiskEgress: 28_000,
  ipRiskRefresh: 30_000,
  aiUsageRefresh: 35_000,
  notesSync: 125_000,
} as const;

const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export function getBackendBase(id: BackendId): string {
  const fromEnv = process.env[ENV_KEY[id]]?.trim();
  if (fromEnv) return fromEnv.replace(/\/$/, "");
  return BACKEND_DEFAULTS[id];
}

export type UpstreamErrorAllowlist = {
  /** Allowlisted `{ error }` codes per upstream HTTP status code. */
  errorCodesByStatus?: Record<number, readonly string[]>;
  /** Optional validator for structured non-2xx JSON payloads. */
  allowStructuredError?: (status: number, body: unknown) => unknown | null;
};

export type ForwardOptions = {
  /** When false, sensitive fields are stripped by transformJson. */
  isAuthed: boolean;
  /** Optional response transform (e.g., field stripping). */
  transformJson?: (body: unknown, isAuthed: boolean) => unknown;
  /** Explicitly allowlisted query parameters for the selected upstream path. */
  searchParams?: URLSearchParams;
  /** Total request + body deadline in milliseconds. */
  timeoutMs?: number;
  /** Maximum buffered upstream JSON response body size in bytes. */
  maxResponseBytes?: number;
  /** Finite allowlist of business errors permitted from the upstream helper. */
  errorAllowlist?: UpstreamErrorAllowlist;
};

export type BackendJsonResult =
  | { ok: true; status: number; data: unknown }
  | {
      ok: false;
      kind: "aborted" | "timeout" | "unreachable" | "invalid-response";
      status?: number;
      data?: unknown;
    };

export async function fetchBackendJson(
  backend: BackendId,
  upstreamPath: string,
  request: Request,
  options: {
    searchParams?: URLSearchParams;
    timeoutMs?: number;
    maxResponseBytes?: number;
    forwardBody?: boolean;
  } = {},
): Promise<BackendJsonResult> {
  const clientSignal = request.signal;
  if (clientSignal?.aborted) {
    return { ok: false, kind: "aborted" };
  }

  let url: URL;
  try {
    url = buildUpstreamUrl(backend, upstreamPath, options.searchParams);
  } catch {
    return { ok: false, kind: "unreachable" };
  }

  const timeoutMs = options.timeoutMs ?? BFF_TIMEOUT_MS.query;
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const timeoutController = new AbortController();
  const combinedSignal = clientSignal
    ? AbortSignal.any([timeoutController.signal, clientSignal])
    : timeoutController.signal;

  const init: RequestInit = {
    method: request.method,
    headers: filterRequestHeaders(request.headers, request.method),
    redirect: "error",
    signal: combinedSignal,
  };

  if (
    options.forwardBody !== false &&
    request.method !== "GET" &&
    request.method !== "HEAD" &&
    request.body !== null
  ) {
    init.body = request.body as BodyInit;
    // @ts-expect-error duplex required when streaming a body in Node fetch
    init.duplex = "half";
  }

  const timer = setTimeout(() => {
    timeoutController.abort(new Error("upstream-timeout"));
  }, timeoutMs);

  let upstream: Response;
  let rawText = "";
  try {
    upstream = await fetch(url, init);
    if (upstream.status === 204) {
      return { ok: true, status: 204, data: null };
    }
    rawText = await readResponseTextWithLimit(upstream, combinedSignal, maxResponseBytes);
  } catch {
    if (clientSignal?.aborted) {
      return { ok: false, kind: "aborted" };
    }
    if (timeoutController.signal.aborted) {
      return { ok: false, kind: "timeout" };
    }
    return { ok: false, kind: "unreachable" };
  } finally {
    clearTimeout(timer);
  }

  const contentType = (upstream.headers.get("content-type") || "").toLowerCase();
  if (!contentType.includes("application/json")) {
    return { ok: false, kind: "invalid-response", status: upstream.status };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, kind: "invalid-response", status: upstream.status };
  }

  if (!upstream.ok) {
    return { ok: false, kind: "invalid-response", status: upstream.status, data: parsed };
  }

  return { ok: true, status: upstream.status, data: parsed };
}

export async function forward(
  backend: BackendId,
  upstreamPath: string,
  context: APIContext,
  options: ForwardOptions,
): Promise<Response> {
  const result = await fetchBackendJson(backend, upstreamPath, context.request, {
    searchParams: options.searchParams,
    timeoutMs: options.timeoutMs,
    maxResponseBytes: options.maxResponseBytes,
  });

  if (!result.ok) {
    if (result.kind === "aborted") {
      return bffJsonResponse(
        {
          error: "request-cancelled",
          backend,
          message: "The request was cancelled.",
        },
        499,
      );
    }

    if (result.kind === "timeout") {
      return bffJsonResponse(
        {
          error: "backend-timeout",
          backend,
          message: "The requested service timed out.",
        },
        504,
      );
    }

    if (result.kind === "invalid-response" && typeof result.status === "number" && result.status >= 400) {
      const allowed = matchAllowedError(result.status, result.data, options.errorAllowlist);
      if (allowed) {
        return bffJsonResponse(allowed, result.status);
      }
      return bffJsonResponse(
        {
          error: "backend-error",
          backend,
          message: "The requested service is temporarily unavailable.",
        },
        502,
      );
    }

    return bffJsonResponse(
      {
        error: "backend-unreachable",
        backend,
        message: "The requested service is temporarily unavailable.",
      },
      502,
    );
  }

  if (result.status === 204) {
    return new Response(null, {
      status: 204,
      headers: { "cache-control": "no-store" },
    });
  }

  const payload = options.transformJson
    ? options.transformJson(result.data, options.isAuthed)
    : result.data;

  return bffJsonResponse(payload, result.status);
}

function matchAllowedError(
  status: number,
  body: unknown,
  allowlist?: UpstreamErrorAllowlist,
): unknown | null {
  if (!allowlist) return null;

  if (allowlist.allowStructuredError) {
    const structured = allowlist.allowStructuredError(status, body);
    if (structured !== null && structured !== undefined) {
      return structured;
    }
  }

  const allowedCodes = allowlist.errorCodesByStatus?.[status];
  if (
    allowedCodes &&
    body &&
    typeof body === "object" &&
    !Array.isArray(body) &&
    typeof (body as Record<string, unknown>).error === "string"
  ) {
    const code = (body as Record<string, unknown>).error as string;
    if (allowedCodes.includes(code)) {
      return { error: code };
    }
  }

  return null;
}

function buildUpstreamUrl(
  backend: BackendId,
  upstreamPath: string,
  searchParams?: URLSearchParams,
): URL {
  if (!upstreamPath.startsWith("/") || upstreamPath.startsWith("//")) {
    throw new Error("invalid-upstream-path");
  }
  const baseUrl = new URL(`${getBackendBase(backend)}/`);
  const url = new URL(upstreamPath, baseUrl);
  if (url.origin !== baseUrl.origin) {
    throw new Error("upstream-origin-mismatch");
  }
  for (const [key, value] of searchParams ?? []) {
    url.searchParams.append(key, value);
  }
  return url;
}

async function readResponseTextWithLimit(
  response: Response,
  signal: AbortSignal,
  maxBytes: number,
): Promise<string> {
  if (signal.aborted) {
    throw signal.reason ?? new Error("aborted");
  }
  if (!response.body) {
    return "";
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  let rejectAbort: ((reason?: unknown) => void) | null = null;
  const abortPromise = new Promise<never>((_, reject) => {
    rejectAbort = reject;
  });

  const onAbort = () => {
    void reader.cancel(signal.reason).catch(() => {});
    rejectAbort?.(signal.reason ?? new Error("aborted"));
  };
  signal.addEventListener("abort", onAbort, { once: true });

  try {
    while (true) {
      const { done, value } = await Promise.race([reader.read(), abortPromise]);
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel(new Error("response-too-large")).catch(() => {});
          throw new Error("response-too-large");
        }
        chunks.push(value);
      }
    }
  } finally {
    signal.removeEventListener("abort", onAbort);
  }

  if (signal.aborted) {
    throw signal.reason ?? new Error("aborted");
  }

  const decoder = new TextDecoder();
  let out = "";
  for (const chunk of chunks) {
    out += decoder.decode(chunk, { stream: true });
  }
  out += decoder.decode();
  return out;
}

function filterRequestHeaders(headers: Headers, method: string): Headers {
  const out = new Headers();
  // Helpers do not need browser identity, cookies, forwarding headers, or
  // arbitrary client supplied metadata. Only forward content negotiation.
  const accept = headers.get("accept");
  if (accept) out.set("accept", accept);
  if (method !== "GET" && method !== "HEAD") {
    const contentType = headers.get("content-type");
    if (contentType) out.set("content-type", contentType);
  }
  return out;
}

/**
 * Emit only explicit, safe response headers. Never forward upstream headers
 * such as Set-Cookie, Location, Access-Control-*, Server, or ETag.
 */
function bffResponseHeaders(): Headers {
  return new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
}

function bffJsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: bffResponseHeaders(),
  });
}

export function apiError(status: number, error: string, scope?: string): Response {
  return bffJsonResponse({ error, ...(scope ? { scope } : {}) }, status);
}

/**
 * Mask an IP for the unauthed view: keep first two octets, replace the
 * remaining octets with a wildcard. IPv6 only keeps the first hextet.
 */
export function maskIp(ip: string | undefined | null): string {
  if (!ip || typeof ip !== "string") return "";
  if (ip.includes(":")) {
    const head = ip.split(":")[0];
    return `${head}:****`;
  }
  const parts = ip.split(".");
  if (parts.length !== 4) return "***";
  return `${parts[0]}.${parts[1]}.*.*`;
}
