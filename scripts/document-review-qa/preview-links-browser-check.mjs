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
// Bounds. No time limit, retry count, size limit or cap below is this check's own choice:
// - Every wait for the browser is bounded by Playwright's default timeout, 30 s ("Maximum wait time in milliseconds,
//   defaults to 30 seconds", playwright-core 1.63.0 types/types.d.ts:5674; DEFAULT_PLAYWRIGHT_TIMEOUT = 3e4 in
//   lib/coreBundle.js:4594). Playwright calls pass no timeout; this check's own event waits use WAIT_MS, the same
//   figure. A wait that looks for something that may not happen (a javascript: link in Chrome) ends at that bound.
// - Waits for this check's own servers have no deadline: they end when the server prints what is awaited or exits.
// - Nothing polls on a timer of its own: waits follow browser events, the servers' output lines and file changes.
// - Window sizes are Playwright's device descriptors (see WINDOWS); every source link is clicked unless
//   PREVIEW_QA_LINKS names a range; recorded errors and texts are kept whole.
//
// Env: PREVIEW_QA_DIR (under /Volumes/Projects/.scratch-*), PREVIEW_QA_SOURCE_DB, PREVIEW_QA_OUT, PLAYWRIGHT_CORE.
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { constants as osConstants } from "node:os";
import { copyFileSync, createWriteStream, existsSync, mkdirSync, readFileSync, symlinkSync, watch, writeFileSync } from "node:fs";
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
// Playwright's default timeout (see Bounds above).
const WAIT_MS = 30_000;
// The criterion's two widths, each as a Playwright device descriptor: "Desktop Chrome" / "Desktop Safari" are
// 1280x720, "iPhone 14" is 390x664 at scale 3 with touch (playwright-core 1.63.0 pw.devices).
const WINDOWS = { 1280: { chrome: "Desktop Chrome", webkit: "Desktop Safari" }, 390: { chrome: "iPhone 14", webkit: "iPhone 14" } };
// Free ports for this check's own servers (prepare() refuses to start if one is in use): the dashboard on 3100, the
// fixture APIs on 4299 (this checkout) and 4298 (the baseline).
const DASH = "http://127.0.0.1:3100";
const DIST = ".next-preview-links-qa";
const NEXT_LOG = join(QA_DIR, "next-api-requests.jsonl"); // written by preview-links-next-request-log.cjs in the :3100 next dev
const nextLog = () => (existsSync(NEXT_LOG) ? readFileSync(NEXT_LOG, "utf8") : "").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const ALL = ["links:chrome-1280", "links:chrome-1280-desktop", "links:chrome-390", "links:webkit-1280", "links:webkit-1280-desktop", "links:webkit-390", "shell:chrome-390", "probe:chrome", "probe:webkit", "raw:chrome", "raw:webkit"];
const PHASES = process.argv.slice(2).length ? process.argv.slice(2) : ALL;
// Every source link the preview shows is clicked. PREVIEW_QA_LINKS=first-last (0-based) clicks only those, so a
// links phase can be split across runs; their entries merge into the phase's report by index.
const LINK_RANGE = process.env.PREVIEW_QA_LINKS ? process.env.PREVIEW_QA_LINKS.split("-").map(Number) : null;
const after = (prefix, text) => text.slice(prefix.length);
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
// Each server's output goes to its log file and, line by line, to childLines, so waits follow what it prints.
const childLines = [];
const lineWaiters = [];
function start(name, args, cwd, env) {
  const out = createWriteStream(join(QA_DIR, `${name}.log`), { flags: "a" });
  const proc = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"], detached: true });
  const child = { name, proc, exited: null };
  children.push(child);
  let pending = "";
  const emit = (line) => { const entry = { name, line }; childLines.push(entry); for (const w of [...lineWaiters]) w.check(entry); };
  proc.stdout.setEncoding("utf8"); // decoded as a stream, so a character split across two chunks stays whole
  proc.stdout.on("data", (chunk) => {
    out.write(chunk);
    pending += chunk;
    for (let i = pending.indexOf("\n"); i >= 0; i = pending.indexOf("\n")) { emit(pending.slice(0, i)); pending = pending.slice(i + 1); }
  });
  proc.stderr.on("data", (chunk) => out.write(chunk));
  child.exit = new Promise((resolveExit) => proc.on("exit", (code, signal) => {
    child.exited = { code, signal };
    if (pending) emit(pending);
    out.end();
    for (const w of [...lineWaiters]) w.exited(child);
    resolveExit(child.exited);
  }));
  return child;
}
/**
 * The first line `name` prints (from `since`, an index into childLines) for which test returns a value. With
 * deadline false it waits until the line comes or the server exits; otherwise Playwright's default timeout bounds it.
 */
function childLine(name, test, { since = 0, deadline = true, label = `a line from ${name}` } = {}) {
  for (const entry of childLines.slice(since)) if (entry.name === name) { const value = test(entry.line); if (value) return Promise.resolve(value); }
  const child = children.find((c) => c.name === name);
  if (child?.exited) return Promise.reject(new Error(`${name} exited (${JSON.stringify(child.exited)}) before ${label}; see ${join(QA_DIR, `${name}.log`)}`));
  return new Promise((resolveLine, reject) => {
    const w = {
      check: (entry) => { if (entry.name !== name) return; const value = test(entry.line); if (value) { finish(); resolveLine(value); } },
      exited: (c) => { if (c.name === name) { finish(); reject(new Error(`${name} exited (${JSON.stringify(c.exited)}) before ${label}; see ${join(QA_DIR, `${name}.log`)}`)); } },
    };
    const timer = deadline ? setTimeout(() => { finish(); reject(new Error(`timeout (${WAIT_MS} ms, Playwright's default): ${label}`)); }, WAIT_MS) : null;
    const finish = () => { if (timer) clearTimeout(timer); lineWaiters.splice(lineWaiters.indexOf(w), 1); };
    lineWaiters.push(w);
  });
}
/** test() over a file, re-run on every change to it (fs.watch), bounded by Playwright's default timeout. */
function fileWait(path, test, label) {
  return new Promise((resolveFile, reject) => {
    let watcher = null;
    const finish = () => { clearTimeout(timer); if (watcher) watcher.close(); };
    const look = () => { const value = test(); if (value) { finish(); resolveFile(value); return true; } return false; };
    const timer = setTimeout(() => { finish(); reject(new Error(`timeout (${WAIT_MS} ms, Playwright's default): ${label}`)); }, WAIT_MS);
    watcher = watch(path, look);
    look();
  });
}
function stop() {
  for (const { proc, exited } of children) { if (!exited) { try { process.kill(-proc.pid, "SIGTERM"); } catch { /* gone */ } } }
}
/** Stop every server this check started and wait for each to exit; then name any port still held. */
async function stopAndWait() {
  stop();
  await Promise.all(children.map((c) => c.exit));
  let held = "";
  try { held = execFileSync("lsof", ["-nP", "-iTCP:3100", "-iTCP:4298", "-iTCP:4299", "-sTCP:LISTEN", "-t"]).toString().trim(); } catch { /* none */ }
  if (held) log("STOP_WARNING", `still listening after every server this check started exited: pid ${held.split("\n").join(", ")}`);
}
/**
 * Add, before next dev starts, the two tsconfig include entries next dev would add for this dist dir itself
 * (next/dist/lib/typescript/writeConfigurationDefaults.js:304-314, patterns from type-paths.js
 * getTypeDefinitionGlobPatterns, in the order it logs them). When next dev changes tsconfig.json itself, its file
 * watcher reports the change just after "Ready" and re-scans the app, clearing its route list first
 * (next/dist/server/lib/router-utils/setup-dev-bundler.js:306-310); a request in that window was answered with
 * /_not-found (seen 2026-12-03). With the entries present next dev writes nothing. restoreTsconfig() puts the
 * file's own bytes back afterwards.
 */
function addDistTypesToTsconfig() {
  const config = JSON.parse(tsconfigBefore.toString("utf8"));
  const wanted = [`${DIST}/types/**/*.ts`, `${DIST}/dev/types/**/*.ts`].filter((p) => !config.include.includes(p));
  if (!wanted.length) return;
  config.include.push(...wanted);
  writeFileSync(tsconfigPath, `${JSON.stringify(config, null, 2)}\n`);
}
function restoreTsconfig() {
  const now = readFileSync(tsconfigPath, "utf8");
  if (now === tsconfigBefore.toString("utf8")) return;
  const strip = (s) => s.split("\n").filter((l) => !l.includes(`${DIST}/`)).join("\n").replace(/,(\s*[\]}])/g, "$1");
  if (strip(now) === strip(tsconfigBefore.toString("utf8"))) { writeFileSync(tsconfigPath, tsconfigBefore); log("TSCONFIG_RESTORED", "dashboard/tsconfig.json back to its bytes from before the run"); }
  else log("TSCONFIG_LEFT_AS_IS", "dashboard/tsconfig.json changed beyond the dist-dir entries; not touched");
}
process.on("exit", stop);
// Exit as a shell reports a process killed by that signal: 128 + the signal's number.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => { stop(); restoreTsconfig(); process.exit(128 + osConstants.signals[signal]); });

// ── Browser helpers ──
const TOP_INIT = ({ shell }) => {
  // Only the Nexus page itself: a new WebKit tab's initial about:blank document starts with an activation from the
  // way Playwright opens the tab (measured; the navigated document then starts without one).
  if (window.top !== window || !/^https?:$/.test(location.protocol)) return;
  if (shell) {
    Object.defineProperty(window, "__NEXUS_MOBILE_SHELL__", { value: Object.freeze({ platform: "android", appVersion: "qa-stand-in", origin: location.origin, capabilities: Object.freeze(["open-external"]) }) });
    window.ReactNativeWebView = { postMessage: (data) => console.log("QA_SHELL " + data) };
  }
  // The page gets no event when its activation starts or ends, so this looks on every timer turn: setInterval(…, 0)
  // runs as often as the browser runs timers (the HTML Standard clamps a repeating timer to 4 ms), a rate of the
  // browser's choosing. It prints each change, and once more, with "#n", when the harness sets window.__qaAsk = n.
  let active = null;
  let asked = 0;
  setInterval(() => {
    const a = navigator.userActivation ? navigator.userActivation.isActive : null;
    const ask = window.__qaAsk || 0;
    if (a !== active || ask !== asked) { active = a; asked = ask; console.log("QA_TOP_ACTIVE " + a + (ask ? " #" + ask : "")); }
  }, 0);
  let note = null;
  const scan = () => {
    const el = document.querySelector("[data-prototype-link-note]");
    const t = el ? el.textContent : null;
    if (t === note) return;
    note = t;
    if (!t) return;
    console.log("QA_NOTE " + t);
    // The probe (preview-links-probe.html) starts its timer stage when told, so its forged timer message reaches the
    // viewer only after the viewer's answer to the forged on-load message is on the page. Two messages a few ms apart
    // can share one React render, and then the first answer is never shown. This page script posts the go-ahead
    // itself (a page script's postMessage carries no user activation, unlike a Playwright call).
    if (t.startsWith("Did not open onload.links-dest.test")) {
      const frame = document.querySelector("[data-prototype-stage] iframe");
      if (frame && frame.contentWindow) frame.contentWindow.postMessage({ type: "qa-probe:timer-stage" }, "*");
    }
  };
  addEventListener("DOMContentLoaded", () => new MutationObserver(scan).observe(document.documentElement, { subtree: true, childList: true, characterData: true }));
};
const DEST_PAGE = `<!doctype html><title>links-dest</title><p>destination</p><script>console.log("QA_DEST " + JSON.stringify({ url: location.href, opener: window.opener === null ? null : typeof window.opener, referrer: document.referrer, origin: self.origin }));</script>`;
// A Nexus referrer is any address on the dashboard, the API or Nexus's public host. A destination that moves itself
// to a second page by script (docs.viator.com does) gives that page its own first page as document.referrer, just as
// when it is opened directly; that is not a Nexus referrer. The Referer header of the click's request must be absent.
const nexusReferrer = (r) => !!r && /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]|nexus\.vibeshiftai\.com)(:\d+)?(\/|$)/i.test(r);
const ownPage = (m) => { try { return new URL(m.referrer).origin === m.origin; } catch { return false; } };
const isDest = (url) => { try { return new URL(url).hostname.endsWith("links-dest.test"); } catch { return false; } };

async function session(pw, engine, { width, shell = false }) {
  const device = pw.devices[WINDOWS[width][engine]];
  if (device?.viewport.width !== width) throw new Error(`no ${width}-wide device descriptor for ${engine}`);
  const mobile = device.isMobile;
  const type = engine === "chrome" ? pw.chromium : pw.webkit;
  const browser = await type.launch(engine === "chrome" ? { channel: "chrome" } : {});
  let userAgent;
  if (engine === "chrome") { // the same ordinary Chrome UA for preview-opened and directly opened pages (headless announces itself)
    const probe = await browser.newPage();
    userAgent = (await probe.evaluate(() => navigator.userAgent)).replace("HeadlessChrome", "Chrome");
    await probe.close();
  }
  // The descriptor's size and input; not its user agent (an iPhone Safari UA on Chrome would misreport the browser).
  const context = await browser.newContext({ viewport: device.viewport, screen: device.screen, deviceScaleFactor: device.deviceScaleFactor, isMobile: device.isMobile, hasTouch: device.hasTouch, ...(userAgent ? { userAgent } : {}) });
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
  // The first event from `since` (an index into events) that test() accepts, bounded by Playwright's default timeout.
  const next = (test, { since = 0, label = "event" } = {}) => {
    const found = events.find((e, i) => i >= since && test(e));
    if (found) return Promise.resolve(found);
    return new Promise((resolveWait, reject) => {
      const timer = setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); reject(new Error(`timeout (${WAIT_MS} ms, Playwright's default): ${label}`)); } }, WAIT_MS);
      const w = { test, resolve: (e) => { clearTimeout(timer); resolveWait(e); } };
      waiters.push(w);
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
  // Responses and failures of the requests this check looks for, kept in `network` and also pushed as events so a
  // wait can follow them.
  const network = [];
  const watched = (url) => /qa-sentinel|token-usage|\/comments|:4299|\/raw/.test(url);
  page.on("response", (r) => { if (watched(r.url())) { const entry = { url: r.url(), status: r.status(), frame: r.frame() === page.mainFrame() ? "top" : "frame" }; network.push(entry); push({ kind: "network", entry }); } });
  page.on("requestfailed", (r) => { if (watched(r.url())) { const entry = { url: r.url(), failed: r.failure()?.errorText || "failed" }; network.push(entry); push({ kind: "network", entry }); } });
  const mark = () => events.length;
  const text = (prefix) => (e) => (e.kind === "console" || e.kind === "popup") && e.text.startsWith(prefix);

  /** Scroll the page to the frame holding `locator`, as a reader would. Chrome throttles animation frames in an
   *  off-screen cross-origin frame, and Playwright's wait for a stable element counts them, so it would never end. */
  async function showFrameOf(locator) {
    const handle = await locator.elementHandle();
    const owner = await handle.ownerFrame();
    await handle.dispose();
    if (owner && owner.parentFrame()) await (await owner.frameElement()).scrollIntoViewIfNeeded();
  }
  // Where on the element to click: the middle of its first line box (an inline link that wraps has an empty corner
  // in its union box), and whether that point is the element itself or something over it.
  const aim = (locator) => locator.evaluate((el) => {
    const all = el.getBoundingClientRect();
    const r = el.getClientRects()[0] || all;
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const t = document.elementFromPoint(x, y);
    return { dx: x - all.left, dy: y - all.top, hit: !!t && (t === el || el.contains(t)), at: t ? `${t.tagName.toLowerCase()}${t.id ? `#${t.id}` : ""}${t.className && typeof t.className === "string" ? `.${t.className.trim().split(/\s+/).join(".")}` : ""}` : null };
  });
  // That point in the page, and the page element under it.
  async function inPage(locator, target) {
    const box = await locator.boundingBox();
    if (!box) throw new Error("element has no box");
    const x = box.x + target.dx;
    const y = box.y + target.dy;
    const topHit = await page.evaluate(([px, py]) => { const t = document.elementFromPoint(px, py); return t ? t.tagName.toLowerCase() : null; }, [x, y]);
    return { x, y, topHit };
  }
  let asks = 0;
  /** Click or tap `locator` as a reader: on the element itself, once the page holds no user activation. */
  async function readerClick(locator) {
    await showFrameOf(locator);
    // In the frame: scrolled into view; if something covers that point there (a sticky popover header covers an
    // element scrolled just into view), the element is centred in its scroller instead, as a reader would.
    await locator.scrollIntoViewIfNeeded();
    let target = await aim(locator);
    if (!target.hit) {
      await locator.evaluate((el) => el.scrollIntoView({ block: "center", inline: "nearest" }));
      target = await aim(locator);
    }
    // In the page: the point must be on the preview frame and in the window, not under a sticky bar. If it is not,
    // the page's scroller (not the frame's) brings it to the middle of the window, as a reader would.
    const view = page.viewportSize();
    let { x, y, topHit } = await inPage(locator, target);
    if (!(topHit === "iframe" && y >= 0 && y < view.height)) {
      const owner = await (await locator.elementHandle()).ownerFrame();
      await (await owner.frameElement()).evaluate((frameEl, delta) => {
        let el = frameEl.parentElement;
        while (el && !(el.scrollHeight > el.clientHeight && /(auto|scroll)/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
        (el || document.scrollingElement).scrollBy(0, delta);
      }, Math.round(y - view.height / 2));
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      ({ x, y, topHit } = await inPage(locator, target));
    }
    const onLink = target.hit && topHit === "iframe" && x >= 0 && y >= 0 && x < view.width && y < view.height;
    if (topHit !== "iframe") target.at = `page ${topHit}`;
    // Every call above may have granted the page an activation. The last Playwright call before the click asks the
    // page's own watcher (TOP_INIT) to report its state now, tagged #n; if it holds an activation, the click waits
    // for the watcher to report that it ended. Activation length is the browser's own.
    const n = ++asks;
    const since = mark();
    const state = (e) => e.kind === "console" && e.text.startsWith("QA_TOP_ACTIVE ") && e.text.endsWith(` #${n}`);
    await page.evaluate((k) => { window.__qaAsk = k; }, n);
    let reported = await next(state, { since, label: "the page's activation state" });
    if (reported.text.startsWith("QA_TOP_ACTIVE true ")) reported = await next((e) => state(e) && !e.text.startsWith("QA_TOP_ACTIVE true "), { since, label: "the page's activation to end" });
    const clean = reported.text === `QA_TOP_ACTIVE false #${n}`;
    if (mobile) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y);
    return { clean, onLink, at: target.at };
  }
  /** The page's frame whose address `predicate` accepts: one already there, or the next one to navigate to such an address. */
  function frameOf(predicate) {
    const found = page.frames().find((f) => predicate(f.url()));
    return found ? Promise.resolve(found) : page.waitForEvent("framenavigated", { predicate: (f) => predicate(f.url()) });
  }
  return { engine, device: WINDOWS[width][engine], viewport: device.viewport, browser, context, page, mobile, popups, events, push, next, mark, text, network, navs, destRequests, blockedLive, readerClick, showFrameOf, frameOf, version: browser.version(), close: () => browser.close() };
}

async function popupInfo(s, popup, { full = false, href = null } = {}) {
  const info = { url: null };
  try { await popup.waitForURL((u) => u.href !== "about:blank", { waitUntil: "commit" }); } catch (err) { info.urlWaitError = String(err.message || err); }
  info.url = popup.url();
  const entry = [...s.navs].reverse().find((n) => n.page === popup) || [...s.navs].reverse().find((n) => !n.page && (n.url === href || n.url === info.url));
  const nav = entry?.req ?? null;
  info.refererSent = nav ? await nav.headerValue("referer") : "no navigation request seen";
  try { await popup.waitForLoadState(full ? "load" : "domcontentloaded"); } catch { info.loadTimeout = true; }
  try {
    let last = nav;
    while (last?.redirectedTo()) last = last.redirectedTo();
    info.redirects = [];
    for (let r = nav; r && r !== last; r = r.redirectedTo()) info.redirects.push(r.url());
    info.status = last ? (await last.response())?.status() ?? null : null;
  } catch { info.status = null; }
  Object.assign(info, await pageMetrics(popup, { lines: full }));
  return info;
}
/** What the page is: address, origin, title, its visible text (length, and with `lines` each line), storage. */
async function pageMetrics(p, { lines = false } = {}) {
  return p.evaluate((withLines) => {
    const text = (document.body && document.body.innerText) || "";
    const r = { finalUrl: location.href, origin: self.origin, title: document.title, textLength: text.length, referrer: document.referrer, openerNull: window.opener === null };
    if (withLines) r.textLines = text.split("\n").map((l) => l.trim()).filter(Boolean);
    try { localStorage.setItem("__qa", "1"); localStorage.removeItem("__qa"); r.localStorage = "ok"; } catch (e) { r.localStorage = e.name; }
    try { void document.cookie; r.cookie = "ok"; } catch (e) { r.cookie = e.name; }
    return r;
  }, lines).catch((err) => ({ metricsError: String(err.message || err) }));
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
  await trigger.scrollIntoViewIfNeeded();
  if (s.mobile) await trigger.tap(); else await trigger.click();
  await frame.waitForFunction((id) => document.getElementById(id).matches(":popover-open"), link.popover);
}
const fixtureLog = async (port) => (await fetch(`http://127.0.0.1:${port}/__log`)).json();
const parsed = (prefix) => (e) => JSON.parse(after(prefix, e.text));
/**
 * Every way page a (the tab the preview opened) differs from page b (the same address opened directly), with no
 * tolerance: any difference in final host, status, title, visible text, origin, storage, cookies or load is listed,
 * and visible text lines that only one of the two shows are given whole.
 */
function compare(a, b) {
  const diffs = [];
  const host = (u) => { try { return new URL(u).host; } catch { return String(u); } };
  if (host(a.finalUrl) !== host(b.finalUrl)) diffs.push(`ended on ${host(a.finalUrl)}, directly on ${host(b.finalUrl)}`);
  if (a.status !== b.status) diffs.push(`HTTP ${a.status}, directly ${b.status}`);
  if (a.title !== b.title) diffs.push(`title "${a.title}", directly "${b.title}"`);
  if (a.textLength !== b.textLength) diffs.push(`visible text ${a.textLength} characters, directly ${b.textLength}`);
  if (a.origin !== b.origin) diffs.push(`origin ${a.origin}, directly ${b.origin}`);
  if (a.localStorage !== b.localStorage) diffs.push(`localStorage ${a.localStorage}, directly ${b.localStorage}`);
  if (a.cookie !== b.cookie) diffs.push(`document.cookie ${a.cookie}, directly ${b.cookie}`);
  if (!!a.loadTimeout !== !!b.loadTimeout) diffs.push(`load event ${a.loadTimeout ? "did not fire within Playwright's default timeout" : "fired"}, directly ${b.loadTimeout ? "did not fire within Playwright's default timeout" : "fired"}`);
  if (a.metricsError || b.metricsError) diffs.push(`page could not be read: ${a.metricsError || "read"}, directly ${b.metricsError || "read"}`);
  const onlyIn = (x, y) => { const other = new Set(y.textLines || []); return (x.textLines || []).filter((l) => !other.has(l)); };
  const textLines = { onlyFromPreview: onlyIn(a, b), onlyDirect: onlyIn(b, a) };
  return { differences: diffs, textLines: textLines.onlyFromPreview.length || textLines.onlyDirect.length ? textLines : null };
}
const withoutLines = ({ textLines, ...rest }) => rest;

// ── Phases ──
async function linksPhase(pw, engine, width, { shell = false, preset = null } = {}) {
  const s = await session(pw, engine, { width, shell });
  const full = !shell && !preset && engine === "chrome" && width === 1280;
  const tag = `${shell ? "shell" : "links"}:${engine}-${width}${preset ? `-${preset.toLowerCase()}` : ""}`;
  const result = { browser: `${engine} ${s.version}`, window: `${s.viewport.width}x${s.viewport.height} (Playwright device "${s.device}")`, shell, links: [] };
  try {
    await s.page.goto(`${DASH}/documents/${DOC}`);
    const frame = await s.frameOf((u) => u.includes(`/api/documents/${DOC}/assets/`) && u.includes("view=prototype"));
    await frame.waitForLoadState("load");
    await frame.waitForSelector("script[data-nexus-preview-links]", { state: "attached" });
    result.frameUrl = frame.url();
    if (preset) {
      await s.page.locator("[data-prototype-viewer] button", { hasText: preset }).first().click();
      await s.page.waitForFunction((label) => [...document.querySelectorAll("[data-prototype-viewer] button[aria-pressed=true]")].some((b) => b.textContent.trim() === label), preset);
      const stage = await s.page.locator("[data-prototype-stage]").boundingBox();
      result.stageWidth = stage ? stage.width : null;
      result.frameInnerWidth = await frame.evaluate(() => innerWidth);
    }
    result.viewportPreset = (await s.page.locator('[data-prototype-viewer] button[aria-pressed="true"]').first().textContent())?.trim() ?? null;
    const links = await frame.evaluate(() => [...document.querySelectorAll("a[href]")].filter((a) => /^https?:/i.test(a.getAttribute("href"))).map((a) => ({ attr: a.getAttribute("href"), href: a.href, popover: a.closest("[popover]")?.id || null })));
    const registered = await (await fetch(`http://127.0.0.1:4299/api/documents/${DOC}/raw`)).text();
    result.linksInRegisteredBytes = (registered.match(/<a\s[^>]*href="https?:[^"]*"/gi) || []).length;
    result.linksInPreview = links.length;
    check(links.length > 0 && links.length === result.linksInRegisteredBytes, `${tag}: the preview shows every source link of the registered document`, { preview: links.length, registered: result.linksInRegisteredBytes });
    // Every link, unless PREVIEW_QA_LINKS names a range; the report says which were clicked.
    const [first, last] = LINK_RANGE ?? [0, links.length - 1];
    result.linksClicked = LINK_RANGE ? `${first}-${last} of 0-${links.length - 1} (PREVIEW_QA_LINKS)` : `all ${links.length}`;
    const shotName = (index, what) => `${tag.replace(/:/g, "-")}-${String(index).padStart(String(links.length - 1).length, "0")}-${what}.png`;
    mkdirSync(join(QA_DIR, "shots"), { recursive: true });
    for (const [index, link] of links.entries()) {
      if (index < first || index > last) continue;
      const entry = { index, href: link.href, inPopover: link.popover };
      try {
        await revealLink(s, frame, link);
        const since = s.mark();
        const tabsBefore = s.popups.length;
        const opened = shell ? null : s.context.waitForEvent("page").catch(() => null);
        const click = await s.readerClick(frame.locator(`a[href="${link.attr}"]`).first());
        entry.cleanClick = click.clean;
        entry.clickedOnLink = click.onLink;
        if (!click.onLink) entry.clickLandedOn = click.at;
        if (shell) {
          const message = await s.next((e) => e.kind === "console" && e.text.startsWith("QA_SHELL ") && JSON.parse(after("QA_SHELL ", e.text)).type === "open-external", { since, label: "shell message" });
          entry.shellMessage = JSON.parse(after("QA_SHELL ", message.text));
          entry.tabsOpened = s.popups.length - tabsBefore;
          check(entry.shellMessage.url === link.href && entry.tabsOpened === 0, `${tag}: ${link.href} goes to the shell as open-external and opens no tab in the WebView`, entry);
        } else {
          const popup = await opened;
          entry.opened = !!popup;
          if (popup) {
            const preview = await popupInfo(s, popup, { full, href: link.href });
            entry.viaPreview = withoutLines(preview);
            if (full) {
              await popup.screenshot({ path: join(QA_DIR, "shots", shotName(index, "preview")) }).catch((err) => { entry.screenshotError = String(err.message || err); });
              // The same address opened directly in a new tab of the same browser, then compared.
              const loadDirect = async (what) => {
                const direct = await s.context.newPage();
                let response = null;
                let gotoError = null;
                try { response = await direct.goto(link.href, { waitUntil: "load" }); } catch (err) { gotoError = String(err.message || err); }
                const metrics = { status: response ? response.status() : null, loadTimeout: !response, ...(gotoError ? { gotoError } : {}), ...(await pageMetrics(direct, { lines: true })) };
                await direct.screenshot({ path: join(QA_DIR, "shots", shotName(index, what)) }).catch(() => null);
                await direct.close();
                return metrics;
              };
              const direct = await loadDirect("direct");
              entry.direct = withoutLines(direct);
              Object.assign(entry, compare(preview, direct));
              // When they differ, a second direct load shows which differences the page has between two direct loads
              // of its own (content that changes per load), next to those that only the preview's tab shows.
              if (entry.differences.length || entry.textLines) {
                const again = await loadDirect("direct-again");
                const control = compare(direct, again);
                entry.directTwice = { differences: control.differences, textLines: control.textLines };
              }
              check(entry.viaPreview.origin !== "null" && entry.viaPreview.localStorage === "ok" && entry.viaPreview.cookie === "ok", `${tag}: ${link.href} opens as an ordinary page (own origin, storage, cookies)`, entry.viaPreview);
              // 400 and up are the client and server error classes (RFC 9110, section 15).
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
        entry.error = String(err.stack || err.message || err);
        await s.page.screenshot({ path: join(QA_DIR, "shots", shotName(index, "error")) }).catch(() => null);
        // Where the link was when the click failed, in the frame's own coordinates.
        entry.boxAtError = await frame.locator(`a[href="${link.attr}"]`).first().evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, innerWidth, innerHeight, scrollY }; }).catch((e) => String(e.message || e));
        check(false, `${tag}: ${link.href} could be clicked and observed`, entry.error);
      }
      result.links.push(entry);
      log("LINK", { tag, href: entry.href, opened: entry.opened ?? null, shell: entry.shellMessage?.type ?? null, clean: entry.cleanClick, differences: entry.differences, directTwice: entry.directTwice?.differences, error: entry.error });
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
  const context = await browser.newContext();
  try {
    await context.route("http://control.links-dest.test/**", (route) => {
      if (route.request().url().endsWith("/inner")) {
        return route.fulfill({ status: 200, headers: { "content-type": "text/html", "content-security-policy": csp }, body: `<!doctype html><a id="j" href="javascript:console.log('CONTROL_JS_LINK_RAN')" style="display:block">javascript: link</a><script>console.log("CONTROL_LOADED " + self.origin)</script>` });
      }
      return route.fulfill({ status: 200, contentType: "text/html", body: `<!doctype html><iframe id="f" sandbox="allow-scripts allow-forms" src="/inner"></iframe>` });
    });
    const page = await context.newPage();
    const loaded = page.waitForEvent("console", { predicate: (m) => m.text().startsWith("CONTROL_LOADED ") });
    await page.goto("http://control.links-dest.test/");
    const frameOrigin = after("CONTROL_LOADED ", (await loaded).text());
    // A real click at the middle of the link (Playwright's click), then the link's own console line if it runs. In a
    // browser that does not run it, this wait ends at Playwright's default timeout.
    const clicked = Date.now();
    const ran = page.waitForEvent("console", { predicate: (m) => m.text() === "CONTROL_JS_LINK_RAN" }).then(() => Date.now() - clicked, () => null);
    await page.frameLocator("#f").locator("#j").click();
    const ranAfterMs = await ran;
    return { csp, frameOrigin, ran: ranAfterMs !== null, ranAfterMs };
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
    context.on("request", (req) => { if (req.url().includes("/dest")) reported.push(req.headerValue("referer").then((playwrightReferer) => ({ url: new URL(req.url()).pathname + new URL(req.url()).search, playwrightReferer }))); });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    for (const sel of ["#b", "#a"]) {
      const popup = context.waitForEvent("page");
      await page.click(sel);
      const p = await popup;
      await p.waitForLoadState(); // loaded, so its request has reached the server above
      await p.close();
    }
    return { wire, reported: await Promise.all(reported) };
  } finally {
    await context.close();
    server.close();
  }
}

async function probePhase(pw, engine, api) {
  const s = await session(pw, engine, { width: 1280 });
  const id = api.after.probes["preview-links-probe.html"].id;
  const pageUrl = `${DASH}/documents/${id}`;
  const tag = `probe:${engine}`;
  const result = { browser: `${engine} ${s.version}`, window: `${s.viewport.width}x${s.viewport.height} (Playwright device "${s.device}")`, document: id, clicks: [] };
  const phaseStart = new Date().toISOString();
  const isProbeFrame = (u) => u.includes(`/api/documents/${id}/assets/`) && u.includes("view=prototype");
  try {
    result.refererControl = await refererControl(s.browser);
    const noReferrer = result.refererControl.wire.find((w) => w.url.includes("noopener-noreferrer"));
    check(noReferrer && !noReferrer.referer && result.refererControl.reported.some((r) => r.url.includes("noopener-noreferrer") && (r.playwrightReferer ?? null) === (noReferrer.headerPresent ? noReferrer.referer : null)), `${tag}: control: a noopener,noreferrer pop-up sends no address in Referer on the wire, and Playwright reports the header as sent`, result.refererControl);
    result.jsLinkControl = await jsLinkControl(s.browser, (await fetch(`http://127.0.0.1:4299/api/documents/${id}/raw`)).headers.get("content-security-policy"));
    // ── No click: nothing below touches the page until the probe has finished its on-load and timer attempts ──
    await s.page.goto(pageUrl);
    result.attempts = parsed("PROBE_TIMER_DONE ")(await s.next(s.text("PROBE_TIMER_DONE "), { label: "the probe's timer stage" }));
    result.formPost = parsed("PROBE_FORM_ATTEMPTED ")(await s.next(s.text("PROBE_FORM_ATTEMPTED "), { label: "the probe's form" }));
    await s.next((e) => s.text("PROBE_VIOLATION ")(e) && e.text.includes('"form-action"'), { label: "form-action violation" }).catch(() => null);
    await s.next((e) => e.text === "QA_NOTE Did not open timer.links-dest.test: the document asked without a click.", { label: "the viewer's answer to the timer message" }).catch(() => null);
    const t0 = s.events[0]?.at ?? Date.now();
    result.noClick = {
      activationSeen: s.events.some((e) => /^QA_TOP_ACTIVE true\b/.test(e.text || "")),
      // when the page's activation changed, next to the probe's and the viewer's own lines (ms from the first event)
      timeline: s.events.filter((e) => /^(QA_TOP_ACTIVE|QA_NOTE|PROBE_ONLOAD_DONE|PROBE_TIMER_DONE|PROBE_FORM_ATTEMPTED)/.test(e.text || "")).map((e) => `${e.at - t0} ${e.text}`),
      tabsOpened: s.popups.length,
      nexusPageUrl: s.page.url(),
      notes: s.events.filter(s.text("QA_NOTE ")).map((e) => after("QA_NOTE ", e.text)),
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
    await fileWait(NEXT_LOG, () => SENT.every(([, re]) => nextLog().some((r) => r.t >= phaseStart && re.test(r.url))), "the dashboard server's log of the document's requests").catch(() => null);
    n.dashboardServer = nextLog().filter((r) => r.t >= phaseStart && /[?&]via=/.test(r.url)).map(({ method, url, site, dest, status, answer }) => ({ method, url, site, dest, status, answer }));
    for (const [what, re] of SENT) {
      const seen = n.dashboardServer.filter((r) => re.test(r.url));
      check(seen.length > 0 && seen.every((r) => r.status === 403 && r.site === "cross-site"), `${tag}: the dashboard refused the document's ${what} (403, cross-site)`, seen);
    }
    check(n.dashboardServer.every((r) => r.status === 403), `${tag}: every request from the document that reached the dashboard server was refused`, n.dashboardServer);

    // ── A reader's clicks ──
    const frame = await s.frameOf(isProbeFrame);
    for (const c of CLICKS) {
      const since = s.mark();
      const tabsBefore = s.popups.length;
      const opened = c.open ? s.context.waitForEvent("page").catch(() => null) : null;
      const entry = { id: c.id, href: await frame.locator(`#${c.id}`).getAttribute("href"), boundary: !!c.boundary };
      const click = await s.readerClick(frame.locator(`#${c.id}`));
      entry.cleanClick = click.clean;
      entry.clickedOnTarget = click.onLink;
      if (c.note) { const noted = await s.next((e) => e.text === `QA_NOTE ${c.note}`, { since, label: c.id }).catch(() => null); entry.note = noted ? after("QA_NOTE ", noted.text) : null; }
      // A signal that may not come (the javascript: link in a browser that does not run it) is awaited up to
      // Playwright's default timeout, like every other wait.
      if (c.wait) entry.signal = (await s.next(s.text(c.wait), { since, label: c.id }).catch(() => null))?.text ?? null;
      if (!c.note) entry.notes = s.events.slice(since).filter(s.text("QA_NOTE ")).map((e) => after("QA_NOTE ", e.text));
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
      e.signal = (await s.next(s.text("PROBE_RAW_IN_FRAME "), { since, label: "raw copy in the frame" }).catch(() => null))?.text ?? null;
      e.tabsOpened = s.popups.length - tabsBefore;
      e.nexusPageUrl = s.page.url();
      e.notes = s.events.slice(since).filter(s.text("QA_NOTE ")).map((x) => after("QA_NOTE ", x.text));
      result.sameServerLink = e;
      check(!!e.signal && e.tabsOpened === 0 && e.notes.length === 0 && e.nexusPageUrl === pageUrl, `${tag}: a link to the preview's own server keeps its in-frame behaviour (raw copy loads in the frame, no tab, no note)`, e);
    }
    result.selfNavigation = [];
    for (const [button, via, port] of [["b-nav-proxy", "self-nav-proxy", null], ["b-nav-direct", "self-nav-direct", 4299]]) {
      since = s.mark();
      await s.page.goto(pageUrl);
      await s.next(s.text("PROBE_TIMER_DONE "), { since, label: "probe reloaded" });
      const f = await s.frameOf(isProbeFrame);
      const clickedAt = s.mark();
      await s.readerClick(f.locator(`#${button}`));
      const response = (await s.next((e) => e.kind === "network" && e.entry.url.includes(`via=${via}`), { since: clickedAt, label: `the ${via} response` }).catch(() => null))?.entry ?? null;
      const fixture = port ? (await fixtureLog(port)).log.filter((r) => r.url.includes(`via=${via}`)) : null;
      const dashboard = port ? null : await fileWait(NEXT_LOG, () => { const l = nextLog().filter((r) => r.t >= phaseStart && r.url.includes(`via=${via}`)); return l.length ? l : null; }, `the dashboard's ${via} log line`).catch(() => []);
      result.selfNavigation.push({ button, response, fixture, dashboard });
      check(response?.status === 403, `${tag}: the document navigating its own frame to an API path gets 403 (${via})`, { response, fixture });
      if (!port) check(dashboard.length > 0 && dashboard.every((r) => r.status === 403 && r.site === "cross-site"), `${tag}: the dashboard refused the frame's own navigation to /api as cross-site`, dashboard);
      if (port) check(fixture?.length > 0 && fixture.every((r) => r.status === 403 && r.site === "cross-site"), `${tag}: the API itself refused the direct navigation as cross-site`, fixture);
    }
    const fixture = await fixtureLog(4299);
    result.fixture = { sentinelHits: fixture.sentinel, crossSiteRequests: fixture.log.filter((r) => r.site === "cross-site").map(({ method, url, dest, status, answer }) => ({ method, url, dest, status, answer })) };
    check(fixture.sentinel.length === 0, `${tag}: no request from the document reached an API route that acts`, fixture.sentinel);
    result.totalTabs = s.popups.length;
  } finally {
    result.liveRequestsAborted = s.blockedLive.length;
    await s.close();
  }
  return result;
}

async function rawPhase(pw, engine, api) {
  const s = await session(pw, engine, { width: 1280 });
  const result = { browser: `${engine} ${s.version}`, window: `${s.viewport.width}x${s.viewport.height} (Playwright device "${s.device}")` };
  try {
    for (const side of engine === "chrome" ? ["after", "before"] : ["after"]) {
      const port = side === "after" ? 4299 : 4298;
      const id = api[side].probes["preview-links-probe.html"].id;
      const { sentinel: hitsSoFar, log: logSoFar } = await fixtureLog(port);
      const hitsBefore = hitsSoFar.length;
      const logBefore = logSoFar.length;
      const since = s.mark();
      const linesBefore = childLines.length;
      const url = `http://127.0.0.1:${port}/api/documents/${id}/raw`;
      await s.page.goto(url);
      const attempts = parsed("PROBE_TIMER_DONE ")(await s.next(s.text("PROBE_TIMER_DONE "), { since, label: `${side} raw probe` }));
      await s.next(s.text("PROBE_FORM_ATTEMPTED "), { since, label: `${side} raw form` });
      if (side === "after") await s.next((e) => s.text("PROBE_VIOLATION ")(e) && e.text.includes('"form-action"'), { since, label: "form-action" }).catch(() => null);
      // The baseline API prints each sentinel hit (preview-links-api.cjs); the form POST is the probe's last attempt.
      else await childLine("api-before", (l) => l.startsWith("PREVIEW_QA_SENTINEL ") && JSON.parse(after("PREVIEW_QA_SENTINEL ", l)).via === "form", { since: linesBefore, label: "the baseline form POST to reach the API" }).catch(() => null);
      const fixture = await fixtureLog(port);
      const entry = {
        server: side === "after" ? "this checkout (form-action 'none', cross-site guard)" : `QA baseline ${BASELINE} (neither)`,
        url,
        sentinelHits: fixture.sentinel.slice(hitsBefore).map(({ method, via, site, dest }) => ({ method, via, site, dest })),
        // every request from the opened copy that reached this API, with the status it got
        apiRequests: fixture.log.slice(logBefore).filter((r) => /[?&]via=/.test(r.url)).map(({ method, url, site, dest, status, answer }) => ({ method, url, site, dest, status, answer })),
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
  // Each fixture API prints PREVIEW_QA_READY once it listens and has registered the probe documents.
  const ready = (name) => childLine(name, (l) => l.startsWith("PREVIEW_QA_READY ") && JSON.parse(after("PREVIEW_QA_READY ", l)), { deadline: false, label: "PREVIEW_QA_READY" });
  const api = { after: await ready("api-after"), before: await ready("api-before") };
  log("API_READY", api);
  addDistTypesToTsconfig();
  start("next",[join(DASHBOARD, "node_modules/next/dist/bin/next"), "dev", "--webpack", "--port", "3100", "--hostname", "127.0.0.1"], DASHBOARD, { NEXT_PUBLIC_API_URL: "http://127.0.0.1:4299", NEXT_DIST_DIR: DIST, BROWSER: "none", NEXT_TELEMETRY_DISABLED: "1", NODE_OPTIONS: `${process.env.NODE_OPTIONS || ""} --require ${join(HERE, "preview-links-next-request-log.cjs")}`.trim(), PREVIEW_QA_NEXT_LOG: NEXT_LOG });
  // next dev prints "Ready in …" once it listens (next/dist/server/lib/start-server.js:399); the first request for
  // the page then compiles it, and its answer is awaited as it comes (Node's fetch has its own default limits).
  await childLine("next", (l) => l.includes("Ready in "), { deadline: false, label: "next dev to be ready" });
  const warm = await fetch(`${DASH}/documents/${DOC}`);
  if (!warm.ok) throw new Error(`the :3100 dashboard answered ${warm.status} for the document page: ${await warm.text()}`);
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
  await stopAndWait();
  restoreTsconfig();
}
for (const f of failures) log("FAIL", f);
log("RESULT", { phases: PHASES, failures: failures.length, report: OUT });
process.exitCode = failures.length ? 1 : 0;
