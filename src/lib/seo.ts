export const publicPagePaths = ["/", "/blog/", "/projects/", "/navigation/", "/about/", "/privacy/"];

function withTrailingSlash(pathname: string): string {
  return `${pathname.replace(/\/+$/, "")}/`;
}

export function isIndexablePath(pathname: string): boolean {
  const path = withTrailingSlash(pathname);
  return publicPagePaths.includes(path) || /^\/(?:blog(?:\/tags)?|projects)\/[^/]+\/$/.test(path);
}

export function isPrivatePage(pathname: string): boolean {
  return /^\/(?:login|notes|bucketlist)(?:\/|$)/.test(pathname);
}

export function canonicalUrl(site: URL, pathname: string): string {
  const url = new URL(site);
  url.pathname = withTrailingSlash(pathname);
  url.search = "";
  url.hash = "";
  return url.href;
}
