/**
 * Cross-site requests to the dashboard's /api paths (task a2bbf765), refused
 * in src/proxy.ts by the same rule the Nexus API applies before its own routes
 * (server/middleware/cross-site-api-guard.js).
 *
 * A reviewed HTML document in the review preview runs in a sandboxed frame
 * with an opaque origin, so everything it requests is `Sec-Fetch-Site:
 * cross-site`. Its CSP stops fetch, XHR, beacons, sockets and forms, but an
 * image or a navigation of its own frame can still reach an /api path. Most of
 * those paths are proxied to the Nexus API, which refuses them itself; this
 * also covers the API route the dashboard serves on its own
 * (app/api/token-usage). Allowed cross-site, as before: a top-level GET
 * navigation (a link followed in a tab of its own) and GET or HEAD of a
 * document's raw copy or one of its assets (what a previewed or opened
 * document loads inside its sandbox).
 */

const API_PATH = /^\/api(?:\/|$)/i;
const DOCUMENT_CONTENT = /^\/api\/documents\/[^/]+\/(?:raw|assets\/[^/]+)\/?$/;

export function refusesCrossSiteApi({ method, pathname, site, dest }: { method: string; pathname: string; site: string | null; dest: string | null }): boolean {
    if (site !== "cross-site" || !API_PATH.test(pathname)) return false;
    const read = method === "GET" || method === "HEAD";
    if (read && dest === "document") return false;
    if (read && DOCUMENT_CONTENT.test(pathname)) return false;
    return true;
}
