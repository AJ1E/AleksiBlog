#!/usr/bin/env node

import net from "node:net";
import { DEFAULT_SITE_URL, isMainModule } from "./common.mjs";

const KEY_ROUTES = [
  "/",
  "/blog/",
  "/notes/",
  "/projects/",
  "/about/",
  "/navigation/",
  "/login",
];

const PRIVATE_PORTS = [4322, 8787, 8788, 8789];
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"]);

function parseCliArgs(argv) {
  let baseUrl = DEFAULT_SITE_URL;
  let skipPorts = false;
  let timeoutMs = 10000;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--base-url") {
      if (i + 1 >= argv.length) throw new Error("--base-url requires a value");
      baseUrl = argv[++i];
    } else if (arg.startsWith("--base-url=")) {
      baseUrl = arg.slice("--base-url=".length);
    } else if (arg === "--skip-ports") {
      skipPorts = true;
    } else if (arg === "--timeout") {
      if (i + 1 >= argv.length) throw new Error("--timeout requires a value");
      timeoutMs = Number(argv[++i]);
    } else if (arg.startsWith("--timeout=")) {
      timeoutMs = Number(arg.slice("--timeout=".length));
    } else if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: node scripts/release/verify-site.mjs [--base-url <url>] [--skip-ports] [--timeout <ms>]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`Invalid --timeout value: ${timeoutMs}`);
  }

  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error(`Invalid --base-url: ${baseUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`--base-url must use http or https: ${baseUrl}`);
  }

  return {
    baseUrl: parsed.origin + parsed.pathname.replace(/\/+$/, ""),
    skipPorts,
    timeoutMs,
  };
}

function detectHtmlErrorMarker(html) {
  if (!html || html.trim().length < 50) {
    return "empty-or-truncated-html";
  }
  if (!/<html[\s>]|<!doctype\s+html/i.test(html)) {
    return "missing-html-root";
  }
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch) {
    const title = titleMatch[1].replace(/\s+/g, " ").trim();
    if (/^(?:404|500|502|503|504)\b/i.test(title)) {
      return `error-title(${title})`;
    }
    if (/^(?:Internal Server Error|502 Bad Gateway|504 Gateway Time-?out|AstroError|Error)$/i.test(title)) {
      return `error-title(${title})`;
    }
  }
  if (/<center>nginx(?:\/[\d.]+)?<\/center>/i.test(html)) {
    return "nginx-error-page";
  }
  if (/id=["']__astro_error["']|class=["'][^"']*astro-error|Application error: a server-side exception/i.test(html)) {
    return "astro-ssr-error";
  }
  return null;
}

function getAttr(tag, attrName) {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
  const m = tag.match(re);
  if (!m) return "";
  return (m[1] ?? m[2] ?? m[3] ?? "").replace(/&amp;/g, "&").trim();
}

function extractLocalAssets(homeHtml, baseOrigin, limit = 15) {
  const seen = new Set();
  const assets = [];

  const addCandidate = (rawUrl) => {
    if (!rawUrl || assets.length >= limit) return;
    const trimmed = rawUrl.trim();
    if (
      !trimmed ||
      trimmed.startsWith("data:") ||
      trimmed.startsWith("javascript:") ||
      trimmed.startsWith("mailto:") ||
      trimmed.startsWith("#")
    ) {
      return;
    }
    let resolved;
    try {
      resolved = new URL(trimmed, baseOrigin);
    } catch {
      return;
    }
    if (resolved.origin !== baseOrigin) return;
    if (!seen.has(resolved.href)) {
      seen.add(resolved.href);
      assets.push(resolved.href);
    }
  };

  const linkTags = homeHtml.match(/<link\b[^>]*>/gi) || [];
  for (const tag of linkTags) {
    const rel = getAttr(tag, "rel").toLowerCase();
    const href = getAttr(tag, "href");
    if (!href) continue;
    const relTokens = rel.split(/\s+/).filter(Boolean);
    const isAssetRel = relTokens.some((r) =>
      ["stylesheet", "icon", "shortcut", "apple-touch-icon", "preload", "modulepreload", "manifest"].includes(r),
    );
    const isAssetExt = /\.(?:css|js|mjs|woff2?|ttf|otf|svg|png|jpe?g|webp|ico)(?:\?|$)/i.test(href);
    if (isAssetRel || isAssetExt) {
      addCandidate(href);
    }
  }

  const scriptTags = homeHtml.match(/<script\b[^>]*>/gi) || [];
  for (const tag of scriptTags) {
    const src = getAttr(tag, "src");
    if (src) addCandidate(src);
  }

  const mediaTags = homeHtml.match(/<(?:img|source)\b[^>]*>/gi) || [];
  for (const tag of mediaTags) {
    const src = getAttr(tag, "src");
    if (src) addCandidate(src);
  }

  return assets;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 10000) {
  return fetch(url, {
    ...options,
    signal: AbortSignal.timeout(timeoutMs),
  });
}

function isVirtualTunnelIp(ip) {
  if (!ip) return false;
  const clean = ip.replace(/^::ffff:/i, "");
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(clean)) {
    const [a, b] = clean.split(".").map(Number);
    // Common TUN / FakeIP ranges: 28.0.0.0/8, 198.18.0.0/15, 100.64.0.0/10
    if (a === 28) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  const lower = clean.toLowerCase();
  return lower.startsWith("2001:2::") || lower.startsWith("fc") || lower.startsWith("fd");
}

function checkPortClosed(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    let connectedViaTunnel = false;
    let bytesReceived = 0;

    const finish = (reachable, ok, detail) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ port, reachable, ok, detail });
    };

    socket.setTimeout(Math.min(timeoutMs, 3500));
    socket.once("connect", () => {
      const remoteAddr = socket.remoteAddress || "";
      if (!isVirtualTunnelIp(remoteAddr)) {
        finish(true, false, `connection accepted by ${remoteAddr} (port exposed)`);
        return;
      }
      // Local TUN/FakeIP interfaces accept TCP handshakes before dialing upstream;
      // probe with an HTTP request to see whether the remote port actually responds.
      connectedViaTunnel = true;
      socket.setTimeout(Math.min(timeoutMs, 2500));
      socket.write(`GET / HTTP/1.0\r\nHost: ${host}\r\n\r\n`);
    });
    socket.on("data", (chunk) => {
      bytesReceived += chunk.length;
      finish(true, false, `port exposed (received ${bytesReceived} bytes)`);
    });
    socket.once("end", () => {
      if (connectedViaTunnel && bytesReceived === 0) {
        finish(false, true, "remote closed without data (not reachable)");
      }
    });
    socket.once("timeout", () => {
      if (connectedViaTunnel) {
        finish(false, true, "tunnel probe timed out with 0 bytes (blocked/filtered)");
      } else {
        finish(false, true, "timed out (blocked/filtered)");
      }
    });
    socket.once("error", (err) => {
      if (err.code === "ENOTFOUND") {
        finish(false, false, "ENOTFOUND (DNS resolution failed)");
        return;
      }
      finish(false, true, err.code || err.message || "connection refused");
    });
  });
}

export async function verifySite(options = {}) {
  const baseUrl = (options.baseUrl || DEFAULT_SITE_URL).replace(/\/+$/, "");
  const skipPorts = Boolean(options.skipPorts);
  const timeoutMs = options.timeoutMs ?? 10000;
  const quiet = Boolean(options.quiet);

  const baseParsed = new URL(baseUrl);
  const baseOrigin = baseParsed.origin;
  const hostname = baseParsed.hostname;

  const log = (msg) => {
    if (!quiet) console.log(msg);
  };

  const results = {
    ok: true,
    baseUrl,
    routes: [],
    assets: [],
    headers: [],
    apis: [],
    ports: [],
  };

  let homeHtml = "";
  let homeHeaders = null;

  // 1. Key routes
  for (const route of KEY_ROUTES) {
    const url = `${baseUrl}${route}`;
    try {
      const res = await fetchWithTimeout(url, { method: "GET" }, timeoutMs);
      const html = await res.text();
      const ct = (res.headers.get("content-type") || "").toLowerCase();
      const marker = detectHtmlErrorMarker(html);
      const ok = res.status === 200 && ct.includes("text/html") && !marker;
      if (route === "/" && res.status === 200) {
        homeHtml = html;
        homeHeaders = res.headers;
      }
      const detail = ok
        ? `HTTP ${res.status}`
        : `HTTP ${res.status}, content-type='${ct}'${marker ? `, marker=${marker}` : ""}`;
      results.routes.push({ route, url, status: res.status, ok, detail });
      if (!ok) results.ok = false;
      log(`[${ok ? "PASS" : "FAIL"}] route ${route} -> ${detail}`);
    } catch (err) {
      results.ok = false;
      const detail = err.message || String(err);
      results.routes.push({ route, url, status: 0, ok: false, detail });
      log(`[FAIL] route ${route} -> ${detail}`);
    }
  }

  // 2. Local assets from /
  const assetUrls = homeHtml ? extractLocalAssets(homeHtml, baseOrigin, 15) : [];
  if (assetUrls.length === 0) {
    log("[WARN] No local asset URLs extracted from / HTML");
  } else {
    log(`[INFO] Checking ${assetUrls.length} local asset(s) referenced by /...`);
    for (const assetUrl of assetUrls) {
      const displayPath = assetUrl.slice(baseOrigin.length) || assetUrl;
      try {
        const res = await fetchWithTimeout(assetUrl, { method: "GET" }, timeoutMs);
        if (res.body) {
          const reader = res.body.getReader();
          await reader.read();
          await reader.cancel().catch(() => {});
        }
        const ok = res.status === 200;
        if (!ok) results.ok = false;
        results.assets.push({ url: assetUrl, status: res.status, ok });
        log(`[${ok ? "PASS" : "FAIL"}] asset ${displayPath} -> HTTP ${res.status}`);
      } catch (err) {
        results.ok = false;
        results.assets.push({ url: assetUrl, status: 0, ok: false, detail: err.message });
        log(`[FAIL] asset ${displayPath} -> ${err.message}`);
      }
    }
  }

  // 3. Security headers on /
  const requiredHeaders = [
    { name: "x-content-type-options", expected: "nosniff" },
    { name: "x-frame-options", expected: "deny" },
  ];
  for (const h of requiredHeaders) {
    const actual = homeHeaders ? (homeHeaders.get(h.name) || "").trim() : "";
    const ok = actual.toLowerCase() === h.expected;
    if (!ok) results.ok = false;
    results.headers.push({ header: h.name, expected: h.expected, actual, ok });
    log(
      `[${ok ? "PASS" : "FAIL"}] header ${h.name} -> '${actual || "<missing>"}' (expected '${h.expected}')`,
    );
  }

  // 4. API endpoints
  // 4a. Anonymous POST /api/notes/sync -> 401 or 403
  try {
    const notesRes = await fetchWithTimeout(
      `${baseUrl}/api/notes/sync`,
      {
        method: "POST",
        headers: { accept: "application/json" },
      },
      timeoutMs,
    );
    await notesRes.text();
    const ok = notesRes.status === 401 || notesRes.status === 403;
    if (!ok) results.ok = false;
    results.apis.push({ endpoint: "POST /api/notes/sync", status: notesRes.status, ok });
    log(`[${ok ? "PASS" : "FAIL"}] POST /api/notes/sync (anonymous) -> HTTP ${notesRes.status}`);
  } catch (err) {
    results.ok = false;
    results.apis.push({ endpoint: "POST /api/notes/sync", status: 0, ok: false, detail: err.message });
    log(`[FAIL] POST /api/notes/sync -> ${err.message}`);
  }

  // 4b. GET /api/ip-risk/visitor -> 200 JSON
  try {
    const ipRes = await fetchWithTimeout(
      `${baseUrl}/api/ip-risk/visitor`,
      {
        method: "GET",
        headers: { accept: "application/json" },
      },
      timeoutMs,
    );
    const ct = (ipRes.headers.get("content-type") || "").toLowerCase();
    let parsedJson = null;
    let jsonOk = false;
    try {
      parsedJson = await ipRes.json();
      jsonOk = parsedJson !== null && typeof parsedJson === "object";
    } catch {
      jsonOk = false;
    }
    const ok = ipRes.status === 200 && ct.includes("application/json") && jsonOk;
    if (!ok) results.ok = false;
    results.apis.push({ endpoint: "GET /api/ip-risk/visitor", status: ipRes.status, ok });
    log(
      `[${ok ? "PASS" : "FAIL"}] GET /api/ip-risk/visitor -> HTTP ${ipRes.status} (json=${jsonOk})`,
    );
  } catch (err) {
    results.ok = false;
    results.apis.push({ endpoint: "GET /api/ip-risk/visitor", status: 0, ok: false, detail: err.message });
    log(`[FAIL] GET /api/ip-risk/visitor -> ${err.message}`);
  }

  // 5. Private helper/Astro port checks
  if (skipPorts || LOCAL_HOSTS.has(hostname.toLowerCase())) {
    const reason = skipPorts ? "--skip-ports" : `local host (${hostname})`;
    log(`[SKIP] private port checks (${reason})`);
  } else {
    const portChecks = await Promise.all(
      PRIVATE_PORTS.map((port) => checkPortClosed(hostname, port, timeoutMs)),
    );
    results.ports = portChecks;
    for (const p of portChecks) {
      if (!p.ok) results.ok = false;
      log(`[${p.ok ? "PASS" : "FAIL"}] port ${hostname}:${p.port} -> ${p.detail}`);
    }
  }

  return results;
}

if (isMainModule(import.meta.url)) {
  try {
    const args = parseCliArgs(process.argv.slice(2));
    const summary = await verifySite(args);
    process.exit(summary.ok ? 0 : 1);
  } catch (err) {
    console.error(`verify-site error: ${err.message}`);
    process.exit(1);
  }
}
