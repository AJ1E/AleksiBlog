import type { APIRoute } from "astro";
import { hasTrustedSameOrigin } from "../../../lib/auth-request";
import { apiError, BFF_TIMEOUT_MS, forward } from "../../../lib/bff";

export const prerender = false;

const NOTES_SYNC_ERROR_ALLOWLIST = {
  errorCodesByStatus: {
    429: ["sync-cooldown"],
    500: ["notes-sync-failed"],
    503: ["sync-unavailable"],
  },
};

export const POST: APIRoute = (context) => {
  if (!context.locals.auth?.isAuthed) {
    return apiError(401, "auth-required", "notes-sync");
  }
  if (!hasTrustedSameOrigin(context.request)) {
    return apiError(403, "origin-forbidden", "notes-sync");
  }

  return forward("notes-sync", "/api/notes/sync", context, {
    isAuthed: true,
    timeoutMs: BFF_TIMEOUT_MS.notesSync,
    errorAllowlist: NOTES_SYNC_ERROR_ALLOWLIST,
  });
};

export const GET: APIRoute = () => apiError(405, "method-not-allowed", "notes-sync");
