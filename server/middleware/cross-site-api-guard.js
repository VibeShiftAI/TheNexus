/**
 * Cross-site requests to the Nexus API (task a2bbf765).
 *
 * Every request that reaches the API is served as the local user (see
 * `authenticate` in server/server.js). A reviewed HTML document in the review
 * preview runs in a sandboxed frame with an opaque origin, which browsers
 * report as `Sec-Fetch-Site: cross-site`; its CSP already stops fetch, XHR,
 * beacons, sockets and form submission, but it could still make the API act
 * by loading an image from an API path or by navigating its own frame there.
 * About twenty write routes already refuse cross-site requests one at a time;
 * this refuses them for the whole API, before any route runs, with two
 * exceptions that keep working exactly as before:
 *
 * - a top-level GET navigation (`Sec-Fetch-Dest: document`), such as a link
 *   to a raw document followed from mail or chat. A sandboxed preview can
 *   neither navigate the top window nor open a tab, and the review viewer
 *   never opens a Nexus address on a document's behalf.
 * - GET or HEAD of a document's raw copy or one of its assets
 *   (`/api/documents/:id/raw`, `/api/documents/:id/assets/:key`): what a
 *   previewed or opened document loads from inside its own sandbox.
 *
 * Requests without Fetch Metadata (Praxis, curl, the native apps' own HTTP
 * clients, older browsers) are unaffected, as with the per-route checks. The
 * dashboard applies the same rule to the one API route it serves itself
 * (dashboard/src/lib/cross-site-api.ts, called from dashboard/src/proxy.ts).
 */

/** Paths under /api a sandboxed document may load cross-site: a document's raw copy and its assets. */
const DOCUMENT_CONTENT = /^\/documents\/[^/]+\/(?:raw|assets\/[^/]+)\/?$/;

/**
 * Whether a request to `path` (relative to /api) must be refused. `site` and
 * `dest` are the request's Sec-Fetch-Site and Sec-Fetch-Dest headers.
 */
function refusesCrossSiteApiRequest({ method, path, site, dest }) {
    if (site !== 'cross-site') return false;
    const read = method === 'GET' || method === 'HEAD';
    if (read && dest === 'document') return false;
    if (read && DOCUMENT_CONTENT.test(path)) return false;
    return true;
}

function createCrossSiteApiGuard() {
    return function crossSiteApiGuard(req, res, next) {
        const refused = refusesCrossSiteApiRequest({
            method: req.method,
            path: req.path,
            site: req.get('sec-fetch-site'),
            dest: req.get('sec-fetch-dest'),
        });
        if (!refused) return next();
        return res.status(403).json({ error: 'Same-origin requests only', code: 'cross_site' });
    };
}

module.exports = { createCrossSiteApiGuard, refusesCrossSiteApiRequest, DOCUMENT_CONTENT };
