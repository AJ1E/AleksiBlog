import type { APIRoute } from "astro";
import { getCollection } from "astro:content";
import { getPublishedPosts, tagHref } from "../lib/content";
import { canonicalUrl, publicPagePaths } from "../lib/seo";

export const prerender = true;

function escapeXml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export const GET: APIRoute = async ({ site }) => {
  if (!site) throw new Error("Set Astro's site URL to generate sitemap.xml.");

  const [posts, projects] = await Promise.all([
    getPublishedPosts(),
    getCollection("projects", ({ data }) => !data.draft),
  ]);
  const paths = new Set([
    ...publicPagePaths,
    ...posts.map((post) => `/blog/${post.id}/`),
    ...posts.flatMap((post) => post.data.tags.map(tagHref)),
    ...projects.map((project) => `/projects/${project.id}/`),
  ]);
  const entries = [...paths].map((path) => `  <url><loc>${escapeXml(canonicalUrl(site, path))}</loc></url>`);
  const xml = ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">', ...entries, "</urlset>", ""].join("\n");

  return new Response(xml, { headers: { "Content-Type": "application/xml; charset=utf-8" } });
};
