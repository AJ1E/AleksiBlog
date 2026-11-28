import { defineMiddleware } from "astro:middleware";
import { readAuthFromCookies } from "./lib/auth";
import { isPrivatePage } from "./lib/seo";

export const onRequest = defineMiddleware(async (context, next) => {
  if (context.url.pathname === "/about") {
    return context.redirect("/about/", 301);
  }

  // Cookies are unavailable while Astro builds prerendered pages.
  context.locals.auth = {
    isAuthed: context.isPrerendered ? false : readAuthFromCookies(context.cookies),
  };
  const response = await next();
  const pathname = context.url.pathname;
  if (context.isPrerendered || pathname.startsWith("/api/")) return response;
  if (!context.locals.auth.isAuthed && !isPrivatePage(pathname)) return response;

  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "private, no-store");
  return new Response(response.body, { headers, status: response.status, statusText: response.statusText });
});
