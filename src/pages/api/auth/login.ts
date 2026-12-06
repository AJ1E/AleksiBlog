import type { APIRoute } from "astro";
import { checkPassword, setAuthCookie } from "../../../lib/auth";
import { hasTrustedSameOrigin, isSecureAuthRequest, safeNextPath } from "../../../lib/auth-request";

export const prerender = false;

export const POST: APIRoute = async ({ request, cookies }) => {
  const contentType = request.headers.get("content-type") || "";
  if (!contentType.includes("application/json")) {
    return json({ error: "unsupported-content-type" }, 415);
  }
  if (!hasTrustedSameOrigin(request)) {
    return json({ error: "origin-forbidden" }, 403);
  }

  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ error: "invalid-request" }, 400);
  }
  const { password, next: requestedNext } = body as Record<string, unknown>;
  const next = safeNextPath(typeof requestedNext === "string" ? requestedNext : null);

  let ok = false;
  try {
    ok = typeof password === "string" && checkPassword(password);
  } catch {
    return json({ error: "missing-config" }, 503);
  }

  if (!ok) {
    return json({ error: "bad-password" }, 401);
  }

  setAuthCookie(cookies, isSecureAuthRequest(request));
  return json({ ok: true, next });
};

export const GET: APIRoute = () => new Response("Method Not Allowed", { status: 405 });

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
