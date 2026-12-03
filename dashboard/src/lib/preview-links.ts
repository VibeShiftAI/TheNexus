/**
 * Links in a reviewed HTML document's preview (task a2bbf765).
 *
 * The preview frame stays exactly as strict as before: `sandbox="allow-scripts
 * allow-forms"` here and the same sandbox in the asset route's CSP, so the
 * document has an opaque origin, no Nexus cookies or storage, no network
 * (`connect-src 'none'`), no form submission (`form-action 'none'`), no top
 * navigation and no pop-ups. The embedded copy
 * of the document carries a small server-added script
 * (server/services/preview-link-bridge.js) that turns a reader's click on a
 * link into a `{ type, href }` message to this page. This module is the
 * trusted side of that seam and treats every message as untrusted, because
 * the document's own scripts can post the same thing:
 *
 * - the reader's click must still be live (`navigator.userActivation`), so a
 *   script on load or on a timer opens nothing;
 * - only http and https open; userinfo in the address (a disguised host) is
 *   refused;
 * - nothing on Nexus's own hosts or on a loopback address opens, so a click in
 *   a document can never send the reader's signed-in session (or a local
 *   service that trusts loopback) a request the document chose;
 * - the address opens with `noopener,noreferrer` (no handle back to Nexus, no
 *   Referer), or through the Android shell's `open-external` message, which
 *   hands it to the system browser.
 *
 * The opened page is an ordinary top-level page in the reader's browser, not a
 * sandboxed one, which is why this route was chosen over `allow-popups`.
 */
import { getMobileShell, postToShell } from "@/lib/mobile-shell";

/** Message type shared with server/services/preview-link-bridge.js (PREVIEW_LINK_MESSAGE). */
export const PREVIEW_LINK_MESSAGE = "nexus-preview:open-link";

/** Nexus's own public host (the Cloudflare tunnel). The page's own host is added at the call. */
const NEXUS_HOSTNAMES = new Set(["nexus.vibeshiftai.com"]);

export type PreviewLinkRefusal = "unreadable" | "scheme" | "credentials" | "nexus" | "no_click";

export type PreviewLinkDecision =
    | { open: true; url: string; host: string }
    | { open: false; reason: PreviewLinkRefusal; scheme?: string; host?: string };

/** A message in the bridge's shape. Says nothing about whether it may open. */
export function isPreviewLinkMessage(data: unknown): data is { type: typeof PREVIEW_LINK_MESSAGE; href: unknown } {
    return !!data && typeof data === "object" && (data as { type?: unknown }).type === PREVIEW_LINK_MESSAGE;
}

function bareHost(hostname: string): string {
    return hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
}

/**
 * Loopback names and addresses, after the URL parser's normalisation
 * (`http://0x7f.1/` and `http://2130706433/` both arrive as 127.0.0.1;
 * `[::ffff:127.0.0.1]` arrives as `::ffff:7f00:1`). `0.0.0.0` and `::` reach
 * the local machine too on macOS and Linux.
 */
export function isLoopbackHost(hostname: string): boolean {
    const host = bareHost(hostname);
    if (host === "localhost" || host.endsWith(".localhost")) return true;
    if (host === "::1" || host === "::" || host === "0.0.0.0") return true;
    if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    return /^::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}$/.test(host);
}

/**
 * Whether one link request from the preview may open. `pageHostname` is the
 * host this dashboard is served from; `activated` is the page's transient user
 * activation at the moment the message arrived.
 */
export function decidePreviewLink(href: unknown, { pageHostname, activated }: { pageHostname: string; activated: boolean }): PreviewLinkDecision {
    if (typeof href !== "string") return { open: false, reason: "unreadable" };
    let url: URL;
    try {
        url = new URL(href);
    } catch {
        return { open: false, reason: "unreadable" };
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return { open: false, reason: "scheme", scheme: url.protocol.replace(/:$/, "") };
    const host = bareHost(url.hostname);
    if (url.username || url.password) return { open: false, reason: "credentials", host };
    if (NEXUS_HOSTNAMES.has(host) || host === bareHost(pageHostname) || isLoopbackHost(host)) return { open: false, reason: "nexus", host };
    if (!activated) return { open: false, reason: "no_click", host };
    return { open: true, url: url.href, host };
}

/** The page's transient user activation; false where the browser cannot say (fail closed). */
export function hasTransientActivation(): boolean {
    if (typeof navigator === "undefined") return false;
    const activation = (navigator as Navigator & { userActivation?: { isActive?: boolean } }).userActivation;
    return activation?.isActive === true;
}

/**
 * Open an approved address outside Nexus: the Android shell's system browser
 * when the page runs inside it, otherwise a new browser tab with no opener and
 * no referrer (the desktop shell hands that new-window request to the system
 * browser itself).
 */
export function openPreviewLink(url: string): "shell" | "tab" {
    if (getMobileShell()?.capabilities.includes("open-external") && postToShell({ type: "open-external", url })) return "shell";
    window.open(url, "_blank", "noopener,noreferrer");
    return "tab";
}

/** One line for the reader saying what happened to the link they clicked. */
export function previewLinkNote(decision: PreviewLinkDecision, via: "shell" | "tab" | null = null): string {
    if (decision.open) return via === "shell" ? `Opened ${decision.host} in your browser.` : `Opened ${decision.host} in a new tab.`;
    switch (decision.reason) {
        case "scheme":
            return `Did not open this ${decision.scheme}: link. Only http and https links open from a reviewed document.`;
        case "credentials":
            return `Did not open a link to ${decision.host} that carries a user name or password.`;
        case "nexus":
            return `Did not open a link to ${decision.host}. A reviewed document cannot open Nexus or a local address.`;
        case "no_click":
            return `Did not open ${decision.host}: the document asked without a click.`;
        default:
            return "Did not open a link the preview could not read.";
    }
}

/**
 * The frame's own address for the embedded copy: `view=prototype` asks the
 * asset route for the link bridge, and `frame` makes the address unique to
 * this frame. Before this change every asset response was cached as immutable
 * for a year, so a fixed preview address fetched from a server without the
 * bridge would otherwise stay pinned in the browser cache after the server
 * gained it.
 */
export function previewFrameSrc(src: string, frame: string): string {
    return `${src}${src.includes("?") ? "&" : "?"}view=prototype&frame=${encodeURIComponent(frame)}`;
}

/** A fresh frame token (only ever used as a cache key, never as a secret). */
export function newFrameToken(): string {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}
