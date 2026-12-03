/**
 * Links in an embedded HTML preview (task a2bbf765).
 *
 * The review preview frames a reviewed HTML document with
 * `sandbox="allow-scripts allow-forms"` and the asset route sends the same
 * sandbox in its CSP, so the document runs in an opaque origin and may not
 * open tabs. That wall stays exactly as it is. Instead, the embedded copy
 * (`?view=prototype` on the asset route, and only there) carries this small
 * script at its end: on a reader's own click on a link it cancels the
 * in-frame navigation and posts `{ type, href }` to the embedding page. The
 * trusted viewer (dashboard/src/lib/preview-links.ts) decides: it requires a
 * live user activation, http or https, no credentials and no Nexus or
 * loopback host, then opens the address itself with noopener and
 * noreferrer, so the destination is an ordinary top-level page.
 *
 * The script is a convenience, not a gate: the document's own scripts can
 * post the same message, so every rule lives in the viewer. Links to the
 * server the preview came from (in-page fragments, another Nexus document's
 * raw copy) and javascript: links are left alone, so they behave exactly as
 * they did before the bridge: inside the frame, or not at all. Only links that
 * leave that server are handed to the viewer.
 *
 * The bytes are appended after the document rather than spliced into its
 * head: nothing ahead of the reader's own markup moves (doctype, the
 * meta charset prescan window), and the script is pure ASCII so it appends
 * to any ASCII-compatible encoding unchanged. UTF-16 documents (a byte order
 * mark) are served without it; their links simply stay inert as before.
 */

/** Message type shared with dashboard/src/lib/preview-links.ts (PREVIEW_LINK_MESSAGE). */
const PREVIEW_LINK_MESSAGE = 'nexus-preview:open-link';

/** Response header naming the transformation, so a reader of the bytes knows they are not the registered asset. */
const PREVIEW_LINK_HEADER = 'X-Nexus-Preview-Links';

const BRIDGE_SOURCE = `(function () {
  "use strict";
  var TYPE = ${JSON.stringify(PREVIEW_LINK_MESSAGE)};
  var embedder = window.parent;
  if (!embedder || embedder === window) return;
  function linkOf(event) {
    var path = typeof event.composedPath === "function" ? event.composedPath() : [event.target];
    for (var i = 0; i < path.length; i++) {
      var node = path[i];
      if (!node || node.nodeType !== 1) continue;
      var name = String(node.localName).toLowerCase();
      if (name !== "a" && name !== "area") continue;
      var href = node.getAttribute("href");
      if (href === null) href = node.getAttributeNS("http://www.w3.org/1999/xlink", "href");
      if (href !== null) return { node: node, href: href };
    }
    return null;
  }
  window.addEventListener("click", function (event) {
    if (!event.isTrusted || event.defaultPrevented || event.button !== 0) return;
    var link = linkOf(event);
    if (!link) return;
    var url;
    try { url = new URL(link.href, link.node.baseURI || document.baseURI); } catch (error) { return; }
    if (url.protocol === "javascript:") return;
    if (url.origin === new URL(document.URL).origin) return;
    event.preventDefault();
    embedder.postMessage({ type: TYPE, href: url.href }, "*");
  });
})();`;

const BRIDGE_TAG = `\n<script data-nexus-preview-links="">${BRIDGE_SOURCE}</script>\n`;

/** True when this request is the dashboard's embedded preview of an HTML asset (never a download). */
function wantsPreviewLinks(req, asset) {
    return asset?.media_type === 'html' && req.query.view === 'prototype' && req.query.download !== '1';
}

/**
 * The document with the bridge appended, in the same form it came in (a
 * string stays a string so Express keeps its charset handling; a Buffer stays
 * bytes). Null when the bytes are UTF-16, which an ASCII append would corrupt.
 */
function withPreviewLinkBridge(body) {
    if (typeof body === 'string') return body + BRIDGE_TAG;
    if (!Buffer.isBuffer(body)) return null;
    if (body.length >= 2 && ((body[0] === 0xfe && body[1] === 0xff) || (body[0] === 0xff && body[1] === 0xfe))) return null;
    return Buffer.concat([body, Buffer.from(BRIDGE_TAG, 'ascii')]);
}

module.exports = { PREVIEW_LINK_MESSAGE, PREVIEW_LINK_HEADER, BRIDGE_SOURCE, BRIDGE_TAG, wantsPreviewLinks, withPreviewLinkBridge };
