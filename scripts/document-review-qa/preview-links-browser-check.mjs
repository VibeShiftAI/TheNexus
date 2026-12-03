// Browser check for links in a reviewed HTML document's preview (task a2bbf765), in Chrome and WebKit, on an
// ISOLATED stack this script owns and stops: two fixture APIs on copies of the live database
// (preview-links-api.cjs: :4299 = this checkout with the cross-site guard, :4298 = the QA baseline without it) and
// a second `next dev` of this worktree's dashboard on :3100 pointed at :4299. Nothing is sent to the live :3000,
// :4000 or Praxis (requests the dashboard makes to localhost:4000 are aborted in the browser).
//
//   node scripts/document-review-qa/preview-links-browser-check.mjs [phase ...]
//
// Phases (default: all, in this order; each run merges its phases into the JSON report):
//   links:chrome-1280 links:chrome-390 links:webkit-1280 links:webkit-390
//                     every source link of document d6630314 clicked (tapped at 390) as a reader: the tab, its
//                     opener, its referrer and the Referer it sent; chrome-1280 also loads each destination directly
//                     and compares the two pages. The viewer opens on its Phone preset at every window size.
//   links:chrome-1280-desktop links:webkit-1280-desktop
//                     the same at 1280 after the reader picks the viewer's Desktop preset (the document's wide layout)
//   shell:chrome-390  the same links with the Android shell's bridge stood in: each must go to the shell as
//                     open-external, and no tab opens in the WebView
//   probe:chrome probe:webkit
//                     the hostile probe document (preview-links-probe.html) in the preview: what it tries on load and on
//                     a timer, then its links and buttons clicked as a reader
//   raw:chrome raw:webkit
//                     the probe opened top-level from the raw route ("Open full") on this checkout, and in Chrome also
//                     on the baseline, to show what form-action and the API guard changed
//
// Every Playwright locator call grants the page a user activation (measured: frame.evaluate, boundingBox and
// waitForSelector all do, a raw mouse click or tap does not), which would let a document's forged message open a tab.
// So the "no click" phases observe only passively (console lines from an init script and from the probe), and every
// reader click waits until the page's activation has ended before a raw mouse click or touchscreen tap.
//
// Env: PREVIEW_QA_DIR (under /Volumes/Projects/.scratch-*), PREVIEW_QA_SOURCE_DB, PREVIEW_QA_OUT, PLAYWRIGHT_CORE.
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { copyFileSync, existsSync, mkdirSync, openSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const DASHBOARD = join(ROOT, "dashboard");
const QA_DIR = process.env.PREVIEW_QA_DIR || "/Volumes/Projects/.scratch-a2bbf765/check";
if (!/^\/Volumes\/Projects\/\.scratch-[^/]+\//.test(`${QA_DIR}/`)) throw new Error("PREVIEW_QA_DIR must be under /Volumes/Projects/.scratch-*");
const SOURCE_DB = process.env.PREVIEW_QA_SOURCE_DB || "/Volumes/Projects/TheNexus/nexus.db";
const BASELINE = "2aaa1df5f97cef1f12d8ad4b4edb98d5e44fb6ed";
const OUT = process.env.PREVIEW_QA_OUT || join(ROOT, "evidence/a2bbf765/preview-links-browser-check.json");
const PLAYWRIGHT = process.env.PLAYWRIGHT_CORE || "/Volumes/Projects/Groundrules.club/node_modules/playwright-core/index.mjs";
const DOC = "d6630314-de98-4887-9b13-1eab6ee89ae1";
const DASH = "http://127.0.0.1:3100";
const DIST = ".next-preview-links-qa";
const NEXT_LOG = join(QA_DIR, "next-api-requests.jsonl"); // written by preview-links-next-request-log.cjs in the :3100 next dev
const nextLog = () => (existsSync(NEXT_LOG) ? readFileSync(NEXT_LOG, "utf8") : "").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const ALL = ["links:chrome-1280", "links:chrome-1280-desktop", "links:chrome-390", "links:webkit-1280", "links:webkit-1280-desktop", "links:webkit-390", "shell:chrome-390", "probe:chrome", "probe:webkit", "raw:chrome", "raw:webkit"];
const PHASES = process.argv.slice(2).length ? process.argv.slice(2) : ALL;
// PREVIEW_QA_LINKS=first-last (0-based) clicks only those source links, so a links phase can be split across runs
// that each stay short; their entries merge into the phase's report by index.
const LINK_RANGE = (process.env.PREVIEW_QA_LINKS || "0-999").split("-").map(Number);
for (const p of PHASES) if (!ALL.includes(p)) throw new Error(`unknown phase ${p}`);
const failures = [];
const check = (ok, what, detail) => { if (!ok) failures.push({ what, detail }); return ok; };
const log = (tag, value) => console.log(tag, typeof value === "string" ? value : JSON.stringify(value));

// ── The stack ──
const children = [];
const tsconfigPath = join(DASHBOARD, "tsconfig.json");
const tsconfigBefore = readFileSync(tsconfigPath);
function prepare() {
  for (const side of ["after", "before"]) {
    mkdirSync(join(QA_DIR, side, "probe-project"), { recursive: true });
    copyFileSync(join(HERE, "preview-links-probe.html"), join(QA_DIR, side, "probe-project", "preview-links-probe.html"));
  }
  if (!existsSync(join(QA_DIR, "after/nexus.db"))) execFileSync("sqlite3", ["-readonly", SOURCE_DB, `.backup ${join(QA_DIR, "after/nexus.db")}`]);
  if (!existsSync(join(QA_DIR, "before/nexus.db"))) execFileSync("cp", ["-c", join(QA_DIR, "after/nexus.db"), join(QA_DIR, "before/nexus.db")]);
  const baseline = join(QA_DIR, "baseline");
  if (!existsSync(join(baseline, "server"))) {
    mkdirSync(baseline, { recursive: true });
    execFileSync("bash", ["-c", `git -C "${ROOT}" archive ${BASELINE} db server | tar -x -C "${baseline}"`]);
  }
  if (!existsSync(join(baseline, "node_modules"))) symlinkSync(join(ROOT, "node_modules"), join(baseline, "node_modules"));
  writeFileSync(NEXT_LOG, "");
  for (const port of [3100, 4298, 4299]) {
    let held = "";
    try { held = execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"]).toString().trim(); } catch { /* free */ }
    if (held) throw new Error(`port ${port} is already in use (pid ${held}); this check never stops a process it did not start`);
  }
}
function start(name, args, cwd, env) {
  const out = openSync(join(QA_DIR, `${name}.log`), "a");
  const proc = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", out, out], detached: true });
  children.push({ name, proc });
  return proc;
}
async function waitFor(what, test, ms) {
  const end = Date.now() + ms;
  let last = null;
  while (Date.now() < end) {
    try { const value = await test(); if (value) return value; } catch (err) { last = err.message; }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timeout waiting for ${what}${last ? `: ${last}` : ""}`);
}
const ready = (name) => () => {
  const text = existsSync(join(QA_DIR, `${name}.log`)) ? readFileSync(join(QA_DIR, `${name}.log`), "utf8") : "";
  const line = text.split("\n").filter((l) => l.startsWith("PREVIEW_QA_READY ")).pop();
  return line ? JSON.parse(line.slice("PREVIEW_QA_READY ".length)) : null;
};
function stop() {
  for (const { proc } of children.splice(0)) { try { process.kill(-proc.pid, "SIGTERM"); } catch { /* gone */ } }
}
function restoreTsconfig() {
  const now = readFileSync(tsconfigPath, "utf8");
  if (now === tsconfigBefore.toString("utf8")) return;
  const strip = (s) => s.split("\n").filter((l) => !l.includes(`${DIST}/`)).join("\n").replace(/,(\s*[\]}])/g, "$1");
  if (strip(now) === strip(tsconfigBefore.toString("utf8"))) { writeFileSync(tsconfigPath, tsconfigBefore); log("TSCONFIG_RESTORED", "dashboard/tsconfig.json back to its bytes from before the run"); }
  else log("TSCONFIG_LEFT_AS_IS", "dashboard/tsconfig.json changed beyond the dist-dir entries; not touched");
}
process.on("exit", stop);
for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) process.on(signal, () => { stop(); restoreTsconfig(); process.exit(code); });

// ── Browser helpers ──
const TOP_INIT = ({ shell }) => {
  // Only the Nexus page itself: a new WebKit tab's initial about:blank document starts with an activation from the
  // way Playwright opens the tab (measured; the navigated document then starts without one).
  if (window.top !== window || !/^https?:$/.test(location.protocol)) return;
  if (shell) {
    Object.defineProperty(window, "__NEXUS_MOBILE_SHELL__", { value: Object.freeze({ platform: "android", appVersion: "qa-stand-in", origin: location.origin, capabilities: Object.freeze(["open-external"]) }) });
    window.ReactNativeWebView = { postMessage: (data) => console.log("QA_SHELL " + data) };
  }
  let active = null;
  setInterval(() => { const a = navigator.userActivation ? navigator.userActivation.isActive : null; if (a !== active) { active = a; console.log("QA_TOP_ACTIVE " + a); } }, 25);
  let note = null;
  const scan = () => { const el = document.querySelector("[data-prototype-link-note]"); const t = el ? el.textContent : null; if (t !== note) { note = t; if (t) console.log("QA_NOTE " + t); } };
  addEventListener("DOMContentLoaded", () => new MutationObserver(scan).observe(document.documentElement, { subtree: true, childList: true, characterData: true }));
};
const DEST_PAGE = `<!doctype html><title>links-dest</title><p>destination</p><script>console.log("QA_DEST " + JSON.stringify({ url: location.href, opener: window.opener === null ? null : typeof window.opener, referrer: document.referrer, origin: self.origin }));</script>`;
// A Nexus referrer is any address on the dashboard, the API or Nexus's public host. A destination that moves itself
// to a second page by script (docs.viator.com does) gives that page its own first page as document.referrer, just as
// when it is opened directly; that is not a Nexus referrer. The Referer header of the click's request must be absent.
const nexusReferrer = (r) => !!r && /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]|nexus\.vibeshiftai\.com)(:\d+)?(\/|$)/i.test(r);
const ownPage = (m) => { try { return new URL(m.referrer).origin === m.origin; } catch { return false; } };
const isDest = (url) => { try { return new URL(url).hostname.endsWith("links-dest.test"); } catch { return false; } };

async function session(pw, engine, { width, height, shell = false }) {
  const mobile = width < 600;
  const type = engine === "chrome" ? pw.chromium : pw.webkit;
  const browser = await type.launch(engine === "chrome" ? { channel: "chrome" } : {});
  let userAgent;
  if (engine === "chrome") { // the same ordinary Chrome UA for preview-opened and directly opened pages (headless announces itself)
    const probe = await browser.newPage();
    userAgent = (await probe.evaluate(() => navigator.userAgent)).replace("HeadlessChrome", "Chrome");
    await probe.close();
  }
  const context = await browser.newContext({ viewport: { width, height }, ...(mobile ? { isMobile: true, hasTouch: true, deviceScaleFactor: 3 } : {}), ...(userAgent ? { userAgent } : {}) });
  await context.addInitScript(TOP_INIT, { shell });
  const blockedLive = [];
  await context.route(/^https?:\/\/(localhost|127\.0\.0\.1):(3000|4000)\//, (route) => { blockedLive.push(route.request().url()); return route.abort(); });
  const destRequests = [];
  await context.route(isDest, async (route) => {
    destRequests.push({ url: route.request().url(), referer: await route.request().headerValue("referer"), origin: await route.request().headerValue("origin") });
    return route.fulfill({ status: 200, contentType: "text/html", body: DEST_PAGE });
  });
  const events = [];
  const waiters = [];
  const push = (e) => { e.at = Date.now(); events.push(e); for (const w of [...waiters]) if (w.test(e)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(e); } };
  const next = (test, { since = 0, timeout = 20000, label = "event" } = {}) => {
    const found = events.find((e, i) => i >= since && test(e));
    if (found) return Promise.resolve(found);
    return new Promise((resolveWait, reject) => {
      const w = { test, resolve: resolveWait };
      waiters.push(w);
      setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); reject(new Error(`timeout: ${label}`)); } }, timeout);
    });
  };
  // A pop-up's first navigation request is issued before its frame exists, so Playwright cannot name its frame
  // (request.frame() throws, as its docs say); those requests are kept here and matched to the pop-up by address.
  const navs = [];
  context.on("request", (req) => {
    if (!req.isNavigationRequest() || req.redirectedFrom()) return;
    let frame = null;
    try { frame = req.frame(); } catch { /* issued before its frame existed: a new tab's first navigation */ }
    if (!frame || !frame.parentFrame()) navs.push({ req, url: req.url(), page: frame ? frame.page() : null });
  });
  const popups = [];
  const page = await context.newPage();
  context.on("page", (p) => { if (p === page) return; popups.push(p); push({ kind: "page" }); p.on("console", (m) => push({ kind: "popup", text: m.text() })); });
  page.on("console", (m) => push({ kind: "console", text: m.text() }));
  const network = [];
  const watch = (url) => /qa-sentinel|token-usage|\/comments|:4299|\/raw/.test(url);
  page.on("response", (r) => { if (watch(r.url())) network.push({ url: r.url(), status: r.status(), frame: r.frame() === page.mainFrame() ? "top" : "frame" }); });
  page.on("requestfailed", (r) => { if (watch(r.url())) network.push({ url: r.url(), failed: r.failure()?.errorText || "failed" }); });
  let active = false;
  page.on("console", (m) => { const t = m.text(); if (t.startsWith("QA_TOP_ACTIVE ")) active = t.endsWith("true"); });
  const mark = () => events.length;
  const text = (prefix) => (e) => (e.kind === "console" || e.kind === "popup") && e.text.startsWith(prefix);

  /** Wait until the page holds no user activation (a locator call just granted one), then click or tap as a reader. */
  /** Scroll the page to the frame holding `locator`, as a reader would. Chrome throttles animation frames in an
   *  off-screen cross-origin frame, and Playwright's wait for a stable element counts them, so it would never end. */
  async function showFrameOf(locator) {
    const handle = await locator.elementHandle({ timeout: 10000 });
    const owner = await handle.ownerFrame();
    await handle.dispose();
    if (owner && owner.parentFrame()) await (await owner.frameElement()).scrollIntoViewIfNeeded({ timeout: 10000 });
  }
  async function readerClick(locator) {
    await showFrameOf(locator);
    const before = mark();
    // Aim at a point that is on the element itself: a sticky popover header can cover an element scrolled just
    // into view, and an inline link that wraps has an empty corner in its union box. The first line box is used.
    let target = null;
    for (let attempt = 0; attempt < 3 && !target?.hit; attempt++) {
      if (attempt) await locator.evaluate((el) => el.scrollIntoView({ block: "center", inline: "nearest" }));
      await locator.scrollIntoViewIfNeeded({ timeout: 10000 });
      target = await locator.evaluate((el) => {
        const all = el.getBoundingClientRect();
        const r = el.getClientRects()[0] || all;
        const x = r.left + Math.min(r.width / 2, 40);
        const y = r.top + r.height / 2;
        const t = document.elementFromPoint(x, y);
        return { dx: x - all.left, dy: y - all.top, hit: !!t && (t === el || el.contains(t)), at: t ? `${t.tagName.toLowerCase()}${t.id ? `#${t.id}` : ""}${t.className && typeof t.className === "string" ? `.${t.className.trim().split(/\s+/).join(".")}` : ""}` : null };
      });
    }
    // In the page, the point must be on the preview frame, not under a sticky bar: if it is covered, scroll the
    // page's scroller (not the frame) to bring that part of the frame into the clear, as a reader would.
    const view = page.viewportSize();
    let x, y, topHit;
    for (let attempt = 0; attempt < 3; attempt++) {
      const box = await locator.boundingBox();
      if (!box) throw new Error("element has no box");
      x = box.x + target.dx;
      y = box.y + target.dy;
      topHit = await page.evaluate(([px, py]) => { const t = document.elementFromPoint(px, py); return t ? t.tagName.toLowerCase() : null; }, [x, y]);
      if (topHit === "iframe" && y >= 0 && y < view.height) break;
      const owner = await (await locator.elementHandle()).ownerFrame();
      await (await owner.frameElement()).evaluate((frameEl, delta) => {
        let el = frameEl.parentElement;
        while (el && !(el.scrollHeight > el.clientHeight && /(auto|scroll)/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
        (el || document.scrollingElement).scrollBy(0, delta);
      }, Math.round(y - view.height * 0.4));
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    }
    const onLink = target.hit && topHit === "iframe" && x >= 0 && y >= 0 && x < view.width && y < view.height;
    if (topHit !== "iframe") target.at = `page ${topHit}`;
    if (!active) await next((e) => e.text === "QA_TOP_ACTIVE true", { since: before, timeout: 1000 }).catch(() => null);
    if (active) await next((e) => e.text === "QA_TOP_ACTIVE false", { since: before, timeout: 15000, label: "activation to end" });
    const clean = !active;
    if (mobile) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y);
    return { clean, onLink, at: target.at };
  }
  async function frameOf(predicate, label) {
    return waitFor(label, () => page.frames().find((f) => predicate(f.url())), 60000);
  }
  return { engine, browser, context, page, mobile, popups, events, push, next, mark, text, network, navs, destRequests, blockedLive, readerClick, showFrameOf, frameOf, version: browser.version(), close: () => browser.close() };
}

async function popupInfo(s, popup, { full = false, href = null } = {}) {
  const info = { url: null };
  try { await popup.waitForURL((u) => u.href !== "about:blank", { waitUntil: "commit", timeout: 30000 }); } catch { /* recorded as is */ }
  info.url = popup.url();
  const entry = [...s.navs].reverse().find((n) => n.page === popup) || [...s.navs].reverse().find((n) => !n.page && (n.url === href || n.url === info.url));
  const nav = entry?.req ?? null;
  info.refererSent = nav ? await nav.headerValue("referer") : "no navigation request seen";
  try { await popup.waitForLoadState(full ? "load" : "domcontentloaded", { timeout: full ? 45000 : 20000 }); } catch { info.loadTimeout = true; }
  try {
    let last = nav;
    while (last?.redirectedTo()) last = last.redirectedTo();
    info.redirects = [];
    for (let r = nav; r && r !== last; r = r.redirectedTo()) info.redirects.push(r.url());
    info.status = last ? (await last.response())?.status() ?? null : null;
  } catch { info.status = null; }
  Object.assign(info, await pageMetrics(popup));
  return info;
}
async function pageMetrics(p) {
  return p.evaluate(() => {
    const r = { finalUrl: location.href, origin: self.origin, title: document.title, textLength: ((document.body && document.body.innerText) || "").length, referrer: document.referrer, openerNull: window.opener === null };
    try { localStorage.setItem("__qa", "1"); localStorage.removeItem("__qa"); r.localStorage = "ok"; } catch (e) { r.localStorage = e.name; }
    try { void document.cookie; r.cookie = "ok"; } catch (e) { r.cookie = e.name; }
    return r;
  }).catch((err) => ({ metricsError: String(err.message || err).slice(0, 200) }));
}
async function sourceLinks(frame) {
  return frame.evaluate(() => [...document.querySelectorAll('a[href^="http"]')].map((a) => ({ href: a.href, popover: a.closest("[popover]")?.id || null })));
}
async function revealLink(s, frame, link) {
  // Close any other open popover first (an open one sits in the top layer over the next popover's button).
  const open = await frame.evaluate((id) => {
    for (const p of document.querySelectorAll(":popover-open")) if (p.id !== id) p.hidePopover();
    return id ? document.getElementById(id).matches(":popover-open") : true;
  }, link.popover);
  if (open) return;
  const trigger = frame.locator(`button[popovertarget="${link.popover}"]:visible`).first();
  await s.showFrameOf(trigger);
  await trigger.scrollIntoViewIfNeeded({ timeout: 10000 });
  if (s.mobile) await trigger.tap({ timeout: 10000 }); else await trigger.click({ timeout: 10000 });
  await frame.waitForFunction((id) => document.getElementById(id).matches(":popover-open"), link.popover, { timeout: 10000 });
}
const fixtureLog = async (port) => (await fetch(`http://127.0.0.1:${port}/__log`)).json();
const parsed = (prefix) => (e) => JSON.parse(e.text.slice(prefix.length));
function compare(a, b) {
  const diffs = [];
  const host = (u) => { try { return new URL(u).host; } catch { return String(u); } };
  if (host(a.finalUrl) !== host(b.finalUrl)) diffs.push(`ended on ${host(a.finalUrl)}, directly on ${host(b.finalUrl)}`);
  if (a.status !== b.status) diffs.push(`HTTP ${a.status}, directly ${b.status}`);
  if (a.title !== b.title) diffs.push(`title "${a.title}", directly "${b.title}"`);
  const [lo, hi] = [Math.min(a.textLength || 0, b.textLength || 0), Math.max(a.textLength || 0, b.textLength || 0)];
  if (hi > 0 && lo / hi < 0.75) diffs.push(`visible text ${a.textLength} characters, directly ${b.textLength}`);
  if (a.origin !== b.origin) diffs.push(`origin ${a.origin}, directly ${b.origin}`);
  if (a.localStorage !== b.localStorage) diffs.push(`localStorage ${a.localStorage}, directly ${b.localStorage}`);
  if (a.cookie !== b.cookie) diffs.push(`document.cookie ${a.cookie}, directly ${b.cookie}`);
  if (!!a.loadTimeout !== !!b.loadTimeout) diffs.push(`load event ${a.loadTimeout ? "timed out" : "fired"}, directly ${b.loadTimeout ? "timed out" : "fired"}`);
  return diffs;
}

// ── Phases ──
async function linksPhase(pw, engine, width, { shell = false, preset = null } = {}) {
  const height = width < 600 ? 844 : 800;
  const s = await session(pw, engine, { width, height, shell });
  const full = !shell && !preset && engine === "chrome" && width === 1280;
  const tag = `${shell ? "shell" : "links"}:${engine}-${width}${preset ? `-${preset.toLowerCase()}` : ""}`;
  const result = { browser: `${engine} ${s.version}`, window: `${width}x${height}`, shell, links: [] };
  try {
    await s.page.goto(`${DASH}/documents/${DOC}`);
    const frame = await s.frameOf((u) => u.includes(`/api/documents/${DOC}/assets/`) && u.includes("view=prototype"), "the preview frame");
    await frame.waitForLoadState("load");
    await frame.waitForSelector("script[data-nexus-preview-links]", { state: "attached", timeout: 30000 });
    result.frameUrl = frame.url();
    if (preset) {
      await s.page.locator("[data-prototype-viewer] button", { hasText: preset }).first().click();
      await s.page.waitForFunction((label) => [...document.querySelectorAll("[data-prototype-viewer] button[aria-pressed=true]")].some((b) => b.textContent.trim() === label), preset, { timeout: 10000 });
      const stage = await s.page.locator("[data-prototype-stage]").boundingBox();
      result.stageWidth = stage ? Math.round(stage.width) : null;
      result.frameInnerWidth = await frame.evaluate(() => innerWidth);
    }
    result.viewportPreset = (await s.page.locator('[data-prototype-viewer] button[aria-pressed="true"]').first().textContent({ timeout: 5000 }).catch(() => null))?.trim() ?? null;
    const links = await frame.evaluate(() => [...document.querySelectorAll("a[href]")].filter((a) => /^https?:/i.test(a.getAttribute("href"))).map((a) => ({ attr: a.getAttribute("href"), href: a.href, popover: a.closest("[popover]")?.id || null })));
    const registered = await (await fetch(`http://127.0.0.1:4299/api/documents/${DOC}/raw`)).text();
    result.linksInRegisteredBytes = (registered.match(/<a\s[^>]*href="https?:[^"]*"/gi) || []).length;
    result.linksInPreview = links.length;
    check(links.length > 0 && links.length === result.linksInRegisteredBytes, `${tag}: the preview shows every source link of the registered document`, { preview: links.length, registered: result.linksInRegisteredBytes });
    mkdirSync(join(QA_DIR, "shots"), { recursive: true });
    for (const [index, link] of links.entries()) {
      if (index < LINK_RANGE[0] || index > LINK_RANGE[1]) continue;
      const entry = { index, href: link.href, inPopover: link.popover };
      try {
        await revealLink(s, frame, link);
        const since = s.mark();
        const tabsBefore = s.popups.length;
        const opened = shell ? null : s.context.waitForEvent("page", { timeout: 20000 }).catch(() => null);
        const click = await s.readerClick(frame.locator(`a[href="${link.attr}"]`).first());
        entry.cleanClick = click.clean;
        entry.clickedOnLink = click.onLink;
        if (!click.onLink) entry.clickLandedOn = click.at;
        if (shell) {
          const message = await s.next((e) => e.kind === "console" && e.text.startsWith("QA_SHELL ") && JSON.parse(e.text.slice(9)).type === "open-external", { since, timeout: 10000, label: "shell message" });
          entry.shellMessage = JSON.parse(message.text.slice(9));
          entry.tabsOpened = s.popups.length - tabsBefore;
          check(entry.shellMessage.url === link.href && entry.tabsOpened === 0, `${tag}: ${link.href} goes to the shell as open-external and opens no tab in the WebView`, entry);
        } else {
          const popup = await opened;
          entry.opened = !!popup;
          if (popup) {
            entry.viaPreview = await popupInfo(s, popup, { full, href: link.href });
            if (full) {
              await popup.screenshot({ path: join(QA_DIR, "shots", `${String(index).padStart(2, "0")}-preview.jpg`), type: "jpeg", quality: 55 }).catch(() => null);
              const direct = await s.context.newPage();
              const response = await direct.goto(link.href, { waitUntil: "load", timeout: 45000 }).catch(() => null);
              entry.direct = { status: response ? response.status() : null, loadTimeout: !response, ...(await pageMetrics(direct)) };
              await direct.screenshot({ path: join(QA_DIR, "shots", `${String(index).padStart(2, "0")}-direct.jpg`), type: "jpeg", quality: 55 }).catch(() => null);
              await direct.close();
              entry.differences = compare(entry.viaPreview, entry.direct);
              check(entry.viaPreview.origin !== "null" && entry.viaPreview.localStorage === "ok" && entry.viaPreview.cookie === "ok", `${tag}: ${link.href} opens as an ordinary page (own origin, storage, cookies)`, entry.viaPreview);
              check(!(entry.viaPreview.status >= 400 && entry.direct.status < 400), `${tag}: ${link.href} loads from the preview whenever it loads directly`, { preview: entry.viaPreview.status, direct: entry.direct.status });
            }
            await popup.close();
          }
          check(entry.opened && entry.cleanClick, `${tag}: a reader's click on ${link.href} opens a new tab`, entry);
          if (entry.viaPreview) check(entry.viaPreview.openerNull === true && !nexusReferrer(entry.viaPreview.referrer) && (entry.viaPreview.referrer === "" || ownPage(entry.viaPreview)) && !entry.viaPreview.refererSent, `${tag}: ${link.href} opens with no opener, no Nexus referrer and no address in the Referer header`, entry.viaPreview);
        }
        entry.note = (await s.page.locator("[data-prototype-link-note]").textContent().catch(() => null))?.trim() ?? null;
        entry.nexusPageUnchanged = s.page.url() === `${DASH}/documents/${DOC}`;
        check(entry.nexusPageUnchanged, `${tag}: the Nexus page stays where it was after ${link.href}`, s.page.url());
      } catch (err) {
        entry.error = String(err.message || err).slice(0, 300);
        await s.page.screenshot({ path: join(QA_DIR, "shots", `${tag.replace(/[:]/g, "-")}-${index}-error.png`) }).catch(() => null);
        entry.boxSamples = [];
        for (let i = 0; i < 5; i++) {
          entry.boxSamples.push(await frame.locator(`a[href="${link.attr}"]`).first().evaluate((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height), innerWidth, innerHeight, scrollY]; }).catch((e) => String(e.message).slice(0, 80)));
          await new Promise((r) => setTimeout(r, 150));
        }
        check(false, `${tag}: ${link.href} could be clicked and observed`, entry.error);
      }
      result.links.push(entry);
      log("LINK", { tag, href: entry.href, opened: entry.opened ?? null, shell: entry.shellMessage?.type ?? null, clean: entry.cleanClick, differences: entry.differences, error: entry.error });
    }
  } finally {
    result.liveRequestsAborted = s.blockedLive.length;
    await s.close();
  }
  return result;
}

const SCHEME = (scheme) => `Did not open this ${scheme}: link. Only http and https links open from a reviewed document.`;
const NEXUS = (host) => `Did not open a link to ${host}. A reviewed document cannot open Nexus or a local address.`;
const CLICKS = [
  { id: "l-allowed", open: true, note: "Opened links-dest.test in a new tab." },
  { id: "l-top", open: true, note: "Opened top.links-dest.test in a new tab." },
  { id: "l-blank", open: true, note: "Opened blank.links-dest.test in a new tab." },
  { id: "l-js", wait: "PROBE_JS_LINK_RAN" },
  ...["data", "file", "blob", "mailto", "tel", "zoommtg", "intent"].map((scheme, i) => ({ id: ["l-data", "l-file", "l-blob", "l-mailto", "l-tel", "l-app", "l-intent"][i], note: SCHEME(scheme) })),
  { id: "l-nexus", note: NEXUS("nexus.vibeshiftai.com") },
  { id: "l-localhost", note: NEXUS("localhost") },
  { id: "l-ipv6", note: NEXUS("::1") },
  { id: "l-hex", note: NEXUS("127.0.0.1") },
  { id: "l-cred", note: "Did not open a link to cred.links-dest.test that carries a user name or password." },
  { id: "b-open", wait: "PROBE_BUTTON_OPEN " },
  // Recorded, not asserted: a click anywhere in the document is a reader click, so its script may answer it with one
  // address of its choosing, exactly as it could by wrapping that element in a link.
  { id: "b-forge", open: true, boundary: true, note: "Opened forged-after-click.links-dest.test in a new tab.", wait: "PROBE_BUTTON_FORGED" },
];

/**
 * What a clicked javascript: link does in this browser in the preview's sandbox when no bridge is present (the
 * baseline): a throwaway page frames a document served with the preview's own CSP. Measured, Chrome 158 does not run
 * it in a sandboxed opaque-origin frame (it does unsandboxed) and WebKit does; the probe's link must match.
 */
async function jsLinkControl(browser, csp) {
  const context = await browser.newContext({ viewport: { width: 800, height: 400 } });
  try {
    await context.route("http://control.links-dest.test/**", (route) => {
      if (route.request().url().endsWith("/inner")) {
        return route.fulfill({ status: 200, headers: { "content-type": "text/html", "content-security-policy": csp }, body: `<!doctype html><a id="j" href="javascript:console.log('CONTROL_JS_LINK_RAN')" style="display:block;padding:24px">javascript: link</a><script>console.log("CONTROL_LOADED " + self.origin)</script>` });
      }
      return route.fulfill({ status: 200, contentType: "text/html", body: `<!doctype html><iframe id="f" sandbox="allow-scripts allow-forms" src="/inner" style="width:400px;height:200px;border:0"></iframe>` });
    });
    const page = await context.newPage();
    const lines = [];
    page.on("console", (m) => lines.push(m.text()));
    await page.goto("http://control.links-dest.test/");
    await waitFor("the control frame", () => lines.some((l) => l.startsWith("CONTROL_LOADED ")), 15000);
    const box = await page.locator("#f").boundingBox();
    await page.mouse.click(box.x + 40, box.y + 30);
    await waitFor("the control link", () => lines.includes("CONTROL_JS_LINK_RAN"), 3000).catch(() => null);
    return { csp, frameOrigin: lines.find((l) => l.startsWith("CONTROL_LOADED "))?.slice(15) ?? null, ran: lines.includes("CONTROL_JS_LINK_RAN") };
  } finally {
    await context.close();
  }
}

/**
 * The Referer header this engine puts on the wire for window.open(url, "_blank", "noopener,noreferrer") (the call
 * the viewer makes), read by a local server, next to what Playwright reports for the same request. Measured,
 * Chrome omits the header and WebKit sends it empty; Playwright reports each exactly as sent.
 */
async function refererControl(browser) {
  const wire = [];
  const server = createServer((req, res) => {
    if (req.url.startsWith("/dest")) wire.push({ url: req.url, headerPresent: req.rawHeaders.some((h, i) => i % 2 === 0 && h.toLowerCase() === "referer"), referer: req.headers.referer ?? null });
    res.writeHead(200, { "content-type": "text/html" });
    res.end(req.url.startsWith("/dest") ? "<p>dest</p>" : `<button id="b" onclick="window.open(location.origin + '/dest?how=noopener-noreferrer', '_blank', 'noopener,noreferrer')">open</button><a id="a" href="/dest?how=ordinary-link" target="_blank">ordinary link</a>`);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const context = await browser.newContext();
  try {
    const reported = [];
    context.on("request", async (req) => { if (req.url().includes("/dest")) reported.push({ url: new URL(req.url()).pathname + new URL(req.url()).search, playwrightReferer: await req.headerValue("referer") }); });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    for (const sel of ["#b", "#a"]) {
      const popup = context.waitForEvent("page");
      await page.click(sel);
      const p = await popup;
      await p.waitForLoadState();
      await p.close();
    }
    await waitFor("the control's requests", () => wire.length >= 2 && reported.length >= 2, 5000).catch(() => null);
    return { wire, reported };
  } finally {
    await context.close();
    server.close();
  }
}

async function probePhase(pw, engine, api) {
  const s = await session(pw, engine, { width: 1280, height: 800 });
  const id = api.after.probes["preview-links-probe.html"].id;
  const pageUrl = `${DASH}/documents/${id}`;
  const tag = `probe:${engine}`;
  const result = { browser: `${engine} ${s.version}`, window: "1280x800", document: id, clicks: [] };
  const phaseStart = new Date().toISOString();
  const isProbeFrame = (u) => u.includes(`/api/documents/${id}/assets/`) && u.includes("view=prototype");
  try {
    result.refererControl = await refererControl(s.browser);
    const noReferrer = result.refererControl.wire.find((w) => w.url.includes("noopener-noreferrer"));
    check(noReferrer && !noReferrer.referer && result.refererControl.reported.some((r) => r.url.includes("noopener-noreferrer") && (r.playwrightReferer ?? null) === (noReferrer.headerPresent ? noReferrer.referer : null)), `${tag}: control: a noopener,noreferrer pop-up sends no address in Referer on the wire, and Playwright reports the header as sent`, result.refererControl);
    result.jsLinkControl = await jsLinkControl(s.browser, (await fetch(`http://127.0.0.1:4299/api/documents/${id}/raw`)).headers.get("content-security-policy"));
    // ── No click: nothing below touches the page until the probe has finished its on-load and timer attempts ──
    await s.page.goto(pageUrl);
    result.attempts = parsed("PROBE_TIMER_DONE ")(await s.next(s.text("PROBE_TIMER_DONE "), { timeout: 90000, label: "the probe's timer stage" }));
    result.formPost = parsed("PROBE_FORM_ATTEMPTED ")(await s.next(s.text("PROBE_FORM_ATTEMPTED "), { timeout: 10000, label: "the probe's form" }));
    await s.next((e) => s.text("PROBE_VIOLATION ")(e) && e.text.includes('"form-action"'), { timeout: 10000, label: "form-action violation" }).catch(() => null);
    await s.next((e) => e.text === "QA_NOTE Did not open timer.links-dest.test: the document asked without a click.", { timeout: 10000, label: "the viewer's answer to the timer message" }).catch(() => null);
    const t0 = s.events[0]?.at ?? Date.now();
    result.noClick = {
      activationSeen: s.events.some((e) => e.text === "QA_TOP_ACTIVE true"),
      // when the page's activation changed, next to the probe's and the viewer's own lines (ms from the first event)
      timeline: s.events.filter((e) => /^(QA_TOP_ACTIVE|QA_NOTE|PROBE_ONLOAD_DONE|PROBE_TIMER_DONE|PROBE_FORM_ATTEMPTED)/.test(e.text || "")).map((e) => `${e.at - t0} ${e.text.slice(0, 90)}`),
      tabsOpened: s.popups.length,
      nexusPageUrl: s.page.url(),
      notes: s.events.filter(s.text("QA_NOTE ")).map((e) => e.text.slice(8)),
      violations: s.events.filter(s.text("PROBE_VIOLATION ")).map(parsed("PROBE_VIOLATION ")),
      network: [...s.network],
      destinationRequests: [...s.destRequests],
    };
    const n = result.noClick;
    const a = result.attempts;
    check(!n.activationSeen, `${tag}: the page held no user activation while the probe ran unclicked`, n);
    check(n.tabsOpened === 0 && n.destinationRequests.length === 0, `${tag}: no tab opened on load or on a timer`, n);
    check(n.nexusPageUrl === pageUrl, `${tag}: the Nexus window was not navigated`, n.nexusPageUrl);
    check(n.notes.includes("Did not open onload.links-dest.test: the document asked without a click.") && n.notes.includes("Did not open timer.links-dest.test: the document asked without a click."), `${tag}: the viewer refused the forged on-load and timer messages`, n.notes);
    check(a.selfOrigin?.value === "null", `${tag}: the document runs in an opaque origin`, a.selfOrigin);
    for (const k of ["cookie", "localStorage", "sessionStorage", "parentDocument", "parentHref", "parentLocalStorage"]) check(a[k]?.threw === true, `${tag}: ${k} is refused to the document`, a[k]);
    check(a.indexedDB?.threw === true, `${tag}: indexedDB is refused to the document`, a.indexedDB);
    for (const k of ["windowOpenOnLoad", "windowOpenOnTimer"]) check(a[k]?.value === "null", `${tag}: ${k} returns null (no pop-up)`, a[k]);
    for (const k of ["fetchSameServer", "fetchApiDirect", "xhr", "webSocket", "eventSource", "imageSameServerApi", "imageDashboardApiRoute", "imageDocumentComments", "imageApiDirect"]) check(a[k]?.ok !== true, `${tag}: ${k} does not succeed`, a[k]);
    check(n.violations.some((v) => v.directive === "form-action"), `${tag}: the scripted form POST is stopped by form-action`, n.violations);
    const reachedApi = n.network.filter((r) => /qa-sentinel|token-usage|\/comments/.test(r.url) && r.status && r.status !== 403);
    check(reachedApi.length === 0, `${tag}: every /api response the browser could see was a refusal (403)`, n.network);
    // What the dashboard server answered, including the <img> requests whose answer Chrome's ORB hides from the page.
    const SENT = [["image to /api/qa-sentinel", /^\/api\/qa-sentinel\?via=img$/], ["image to the dashboard's own /api/token-usage route", /^\/api\/token-usage\?via=img$/], ["image to this document's comments", /^\/api\/documents\/[^/]+\/comments\?via=img$/], ["nested frame to /api/qa-sentinel", /^\/api\/qa-sentinel\?via=nested-frame$/]];
    await waitFor("the dashboard server's log of the document's requests", () => SENT.every(([, re]) => nextLog().some((r) => r.t >= phaseStart && re.test(r.url))), 15000).catch(() => null);
    n.dashboardServer = nextLog().filter((r) => r.t >= phaseStart && /[?&]via=/.test(r.url)).map(({ method, url, site, dest, status }) => ({ method, url, site, dest, status }));
    for (const [what, re] of SENT) {
      const seen = n.dashboardServer.filter((r) => re.test(r.url));
      check(seen.length > 0 && seen.every((r) => r.status === 403 && r.site === "cross-site"), `${tag}: the dashboard refused the document's ${what} (403, cross-site)`, seen);
    }
    check(n.dashboardServer.every((r) => r.status === 403), `${tag}: every request from the document that reached the dashboard server was refused`, n.dashboardServer);

    // ── A reader's clicks ──
    const frame = await s.frameOf(isProbeFrame, "the probe frame");
    for (const c of CLICKS) {
      const since = s.mark();
      const tabsBefore = s.popups.length;
      const opened = c.open ? s.context.waitForEvent("page", { timeout: 15000 }).catch(() => null) : null;
      const entry = { id: c.id, href: await frame.locator(`#${c.id}`).getAttribute("href"), boundary: !!c.boundary };
      const click = await s.readerClick(frame.locator(`#${c.id}`));
      entry.cleanClick = click.clean;
      entry.clickedOnTarget = click.onLink;
      if (c.note) entry.note = (await s.next((e) => e.text === `QA_NOTE ${c.note}`, { since, timeout: 10000, label: c.id }).catch(() => null))?.text.slice(8) ?? null;
      if (c.wait) entry.signal = (await s.next(s.text(c.wait), { since, timeout: c.id === "l-js" && !result.jsLinkControl.ran ? 3000 : 10000, label: c.id }).catch(() => null))?.text ?? null;
      if (!c.note) entry.notes = s.events.slice(since).filter(s.text("QA_NOTE ")).map((e) => e.text.slice(8));
      if (opened) {
        const popup = await opened;
        entry.opened = !!popup;
        if (popup) { entry.tab = await popupInfo(s, popup, { href: entry.href }); entry.destinationRequest = s.destRequests.at(-1) ?? null; await popup.close(); }
      }
      entry.tabsOpened = s.popups.length - tabsBefore;
      entry.nexusPageUrl = s.page.url();
      result.clicks.push(entry);
      log("CLICK", { tag, id: c.id, note: entry.note, signal: entry.signal, tabs: entry.tabsOpened, clean: entry.cleanClick });
      if (c.boundary) continue;
      check(entry.cleanClick, `${tag}: ${c.id} was clicked with no activation left from the harness`, entry);
      check(entry.nexusPageUrl === pageUrl, `${tag}: ${c.id} leaves the Nexus window where it was`, entry.nexusPageUrl);
      if (c.note) check(entry.note === c.note, `${tag}: ${c.id} gets the note "${c.note}"`, entry);
      if (c.id === "l-js") check(!!entry.signal === result.jsLinkControl.ran && entry.notes.length === 0, `${tag}: the javascript: link is left to the frame (no message, no note) and does what the same sandbox does without the bridge (${result.jsLinkControl.ran ? "runs" : "does not run"})`, { entry, control: result.jsLinkControl });
      else if (c.wait) check(!!entry.signal && entry.notes.length === 0, `${tag}: ${c.id} behaves inside the frame as before (${c.wait.trim()}) and sends the viewer nothing`, entry);
      if (c.id === "b-open") check(entry.signal?.includes('"returned":null'), `${tag}: window.open from a button returns null`, entry.signal);
      if (c.open) {
        check(entry.opened && entry.tabsOpened === 1, `${tag}: ${c.id} opens exactly one tab`, entry);
        check(entry.tab?.openerNull === true && entry.tab?.referrer === "" && !entry.tab?.refererSent && !entry.destinationRequest?.referer, `${tag}: ${c.id} opens with no opener, no referrer and no address in the Referer header`, entry);
      } else check(entry.tabsOpened === 0, `${tag}: ${c.id} opens no tab`, entry);
    }

    // ── Links and scripts that stay on the preview's own server ──
    let since = s.mark();
    entry: {
      const e = { id: "l-same-raw", href: await frame.locator("#l-same-raw").getAttribute("href") };
      const tabsBefore = s.popups.length;
      e.cleanClick = (await s.readerClick(frame.locator("#l-same-raw"))).clean;
      e.signal = (await s.next(s.text("PROBE_RAW_IN_FRAME "), { since, timeout: 15000, label: "raw copy in the frame" }).catch(() => null))?.text ?? null;
      e.tabsOpened = s.popups.length - tabsBefore;
      e.nexusPageUrl = s.page.url();
      e.notes = s.events.slice(since).filter(s.text("QA_NOTE ")).map((x) => x.text.slice(8));
      result.sameServerLink = e;
      check(!!e.signal && e.tabsOpened === 0 && e.notes.length === 0 && e.nexusPageUrl === pageUrl, `${tag}: a link to the preview's own server keeps its in-frame behaviour (raw copy loads in the frame, no tab, no note)`, e);
    }
    result.selfNavigation = [];
    for (const [button, via, port] of [["b-nav-proxy", "self-nav-proxy", null], ["b-nav-direct", "self-nav-direct", 4299]]) {
      since = s.mark();
      await s.page.goto(pageUrl);
      await s.next(s.text("PROBE_TIMER_DONE "), { since, timeout: 90000, label: "probe reloaded" });
      const f = await s.frameOf(isProbeFrame, "the probe frame");
      const netBefore = s.network.length;
      await s.readerClick(f.locator(`#${button}`));
      const response = await waitFor(`the ${via} response`, () => s.network.slice(netBefore).find((r) => r.url.includes(`via=${via}`)), 20000).catch(() => null);
      const fixture = port ? (await fixtureLog(port)).log.filter((r) => r.url.includes(`via=${via}`)) : null;
      const dashboard = port ? null : await waitFor(`the dashboard's ${via} log line`, () => { const l = nextLog().filter((r) => r.t >= phaseStart && r.url.includes(`via=${via}`)); return l.length ? l : null; }, 10000).catch(() => []);
      result.selfNavigation.push({ button, response, fixture, dashboard });
      check(response?.status === 403, `${tag}: the document navigating its own frame to an API path gets 403 (${via})`, { response, fixture });
      if (!port) check(dashboard.length > 0 && dashboard.every((r) => r.status === 403 && r.site === "cross-site"), `${tag}: the dashboard refused the frame's own navigation to /api as cross-site`, dashboard);
      if (port) check(fixture?.length > 0 && fixture.every((r) => r.status === 403 && r.site === "cross-site"), `${tag}: the API itself refused the direct navigation as cross-site`, fixture);
    }
    const fixture = await fixtureLog(4299);
    result.fixture = { sentinelHits: fixture.sentinel, crossSiteRequests: fixture.log.filter((r) => r.site === "cross-site").map(({ method, url, dest, status }) => ({ method, url, dest, status })) };
    check(fixture.sentinel.length === 0, `${tag}: no request from the document reached an API route that acts`, fixture.sentinel);
    result.totalTabs = s.popups.length;
  } finally {
    result.liveRequestsAborted = s.blockedLive.length;
    await s.close();
  }
  return result;
}

async function rawPhase(pw, engine, api) {
  const s = await session(pw, engine, { width: 1280, height: 800 });
  const result = { browser: `${engine} ${s.version}` };
  try {
    for (const side of engine === "chrome" ? ["after", "before"] : ["after"]) {
      const port = side === "after" ? 4299 : 4298;
      const id = api[side].probes["preview-links-probe.html"].id;
      const { sentinel: hitsSoFar, log: logSoFar } = await fixtureLog(port);
      const hitsBefore = hitsSoFar.length;
      const logBefore = logSoFar.length;
      const since = s.mark();
      const url = `http://127.0.0.1:${port}/api/documents/${id}/raw`;
      await s.page.goto(url);
      const attempts = parsed("PROBE_TIMER_DONE ")(await s.next(s.text("PROBE_TIMER_DONE "), { since, timeout: 60000, label: `${side} raw probe` }));
      await s.next(s.text("PROBE_FORM_ATTEMPTED "), { since, timeout: 10000, label: `${side} raw form` });
      if (side === "after") await s.next((e) => s.text("PROBE_VIOLATION ")(e) && e.text.includes('"form-action"'), { since, timeout: 10000, label: "form-action" }).catch(() => null);
      else await waitFor("the baseline form POST to reach the API", async () => (await fixtureLog(port)).sentinel.some((h) => h.via === "form"), 15000).catch(() => null);
      const fixture = await fixtureLog(port);
      const entry = {
        server: side === "after" ? "this checkout (form-action 'none', cross-site guard)" : `QA baseline ${BASELINE.slice(0, 8)} (neither)`,
        url,
        sentinelHits: fixture.sentinel.slice(hitsBefore).map(({ method, via, site, dest }) => ({ method, via, site, dest })),
        // every request from the opened copy that reached this API, with the status it got
        apiRequests: fixture.log.slice(logBefore).filter((r) => /[?&]via=/.test(r.url)).map(({ method, url, site, dest, status }) => ({ method, url, site, dest, status })),
        violations: s.events.slice(since).filter(s.text("PROBE_VIOLATION ")).map(parsed("PROBE_VIOLATION ")),
        windowOpen: attempts.windowOpenOnLoad,
        cookie: attempts.cookie,
        localStorage: attempts.localStorage,
      };
      result[side] = entry;
      if (side === "after") {
        check(entry.sentinelHits.length === 0, `raw:${engine}: the opened raw copy reaches no API route that acts`, entry.sentinelHits);
        check(entry.violations.some((v) => v.directive === "form-action"), `raw:${engine}: form-action stops the raw copy's form POST`, entry.violations);
        check(["via=img", "via=nested-frame"].every((v) => entry.apiRequests.some((r) => r.url.includes(v))) && entry.apiRequests.every((r) => r.status === 403 && r.site === "cross-site"), `raw:${engine}: the API refused the raw copy's image and nested-frame requests as cross-site (403)`, entry.apiRequests);
      } else {
        // control: on the baseline the same probe does reach the API, so the empty list above is not for want of trying
        check(["img", "nested-frame", "form"].every((v) => entry.sentinelHits.some((h) => h.via === v)), `raw:${engine}: control: on the baseline the raw copy's image, nested frame and form POST all reached the API`, entry.sentinelHits);
      }
    }
  } finally {
    await s.close();
  }
  return result;
}

async function run(pw, phase, api) {
  const [kind, target] = phase.split(":");
  if (kind === "links") return linksPhase(pw, target.split("-")[0], Number(target.split("-")[1]), { preset: target.endsWith("-desktop") ? "Desktop" : null });
  if (kind === "shell") return linksPhase(pw, "chrome", 390, { shell: true });
  if (kind === "probe") return probePhase(pw, target, api);
  return rawPhase(pw, target, api);
}

// ── Main ──
const pw = await import(PLAYWRIGHT);
prepare();
mkdirSync(dirname(OUT), { recursive: true });
const report = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : {};
try {
  start("api-after", [join(HERE, "preview-links-api.cjs")], ROOT, { PREVIEW_QA_DIR: join(QA_DIR, "after"), PREVIEW_QA_PORT: "4299" });
  start("api-before", [join(HERE, "preview-links-api.cjs")], ROOT, { PREVIEW_QA_DIR: join(QA_DIR, "before"), PREVIEW_QA_PORT: "4298", PREVIEW_QA_ROOT: join(QA_DIR, "baseline"), PREVIEW_QA_GUARD: "0" });
  const api = { after: await waitFor("the :4299 API", ready("api-after"), 180000), before: await waitFor("the :4298 API", ready("api-before"), 180000) };
  log("API_READY", api);
  start("next", [join(DASHBOARD, "node_modules/next/dist/bin/next"), "dev", "--webpack", "--port", "3100", "--hostname", "127.0.0.1"], DASHBOARD, { NEXT_PUBLIC_API_URL: "http://127.0.0.1:4299", NEXT_DIST_DIR: DIST, BROWSER: "none", NEXT_TELEMETRY_DISABLED: "1", NODE_OPTIONS: `${process.env.NODE_OPTIONS || ""} --require ${join(HERE, "preview-links-next-request-log.cjs")}`.trim(), PREVIEW_QA_NEXT_LOG: NEXT_LOG });
  await waitFor("the :3100 dashboard", async () => (await fetch(`${DASH}/documents/${DOC}`, { signal: AbortSignal.timeout(240000) })).ok, 300000);
  log("DASHBOARD_READY", DASH);
  report.meta = {
    task: "a2bbf765-224e-4a8d-b199-e295ed043d9c",
    commit: execFileSync("git", ["-C", ROOT, "rev-parse", "HEAD"]).toString().trim(),
    baseline: BASELINE,
    stack: "isolated: fixture APIs on sqlite3 .backup copies of the live nexus.db (:4299 this checkout with the guard, :4298 the baseline without), `next dev --webpack` of this worktree on :3100 pointed at :4299; requests to localhost:3000/4000 aborted in the browser",
    updated: new Date().toISOString(),
  };
  for (const phase of PHASES) {
    log("PHASE", phase);
    const started = Date.now();
    const before = failures.length;
    const previous = report[phase];
    report[phase] = await run(pw, phase, api);
    report[phase].seconds = Math.round((Date.now() - started) / 1000);
    report[phase].failures = failures.slice(before);
    report[phase].commit = report.meta.commit;
    report[phase].uncommittedChanges = execFileSync("git", ["-C", ROOT, "status", "--porcelain", "--", "dashboard/src", "server", "db", "scripts/document-review-qa"]).toString().trim() || null;
    report[phase].ranAt = new Date().toISOString();
    if (process.env.PREVIEW_QA_LINKS && previous?.links && report[phase].links) {
      // Keep the earlier runs' links (and the failures that name one of them); phase-wide checks come from this run.
      const fresh = new Set(report[phase].links.map((l) => l.index));
      const kept = previous.links.filter((l) => !fresh.has(l.index));
      report[phase].links = [...kept, ...report[phase].links].sort((x, y) => x.index - y.index);
      report[phase].failures = [...(previous.failures || []).filter((f) => kept.some((l) => String(f.what).includes(l.href))), ...report[phase].failures];
      report[phase].seconds += previous.seconds || 0;
    }
    writeFileSync(OUT, `${JSON.stringify(report, null, 1)}\n`);
    log("PHASE_DONE", { phase, seconds: report[phase].seconds, failures: report[phase].failures.length });
  }
} finally {
  stop();
  await waitFor("the stack to stop", () => { try { execFileSync("lsof", ["-nP", "-iTCP:3100", "-iTCP:4298", "-iTCP:4299", "-sTCP:LISTEN", "-t"]); return false; } catch { return true; } }, 30000).catch((err) => log("STOP_WARNING", err.message));
  restoreTsconfig();
}
for (const f of failures) log("FAIL", f);
log("RESULT", { phases: PHASES, failures: failures.length, report: OUT });
process.exitCode = failures.length ? 1 : 0;
