#!/usr/bin/env node
/**
 * Real-browser check for task f7c2a738 (2026-12-10): Antigravity (the agy CLI)
 * is offered wherever Claude Code and Codex are offered as executors or models.
 *
 * One foreground process owns the stack and tears it down by process group:
 *   - scripts/antigravity-parity-check-api.cjs: the real Nexus routers the
 *     checked pages call, on a temporary SQLite database, and a stand-in Praxis
 *     (both on OS-assigned loopback ports; see that file's header);
 *   - `next dev --webpack` from CHECK_DASHBOARD (default: this checkout) on an
 *     OS-assigned port, NEXT_PUBLIC_API_URL pointing at that API, dist dir
 *     .next-verify-agy, HOME and the LLM-call ledger pointed into the temp dir.
 *     Webpack, not Turbopack: a Praxis worktree links dashboard/node_modules
 *     from the shared checkout and Turbopack refuses a symlink that leaves the
 *     repo root. next dev rewrites dashboard/tsconfig.json (and may write
 *     next-env.d.ts) for a custom dist dir; teardown puts the exact bytes back;
 *   - headless Chrome over raw CDP. The dashboard's socket.io client calls
 *     localhost:4000; Chrome maps localhost:4000 and 127.0.0.1:4000 to the
 *     check API and :54322 and :3000 to a closed port, and CDP's Fetch domain
 *     rewrites every :4000 request to the check API and refuses every :54322
 *     and :3000 request, so nothing reaches the live services. Every request is
 *     recorded (requests.txt) with the port that answered it.
 *   The children get this process's environment without any variable whose
 *   name contains KEY, TOKEN, SECRET, PASSWORD or CREDENTIAL.
 *
 * No step waits a fixed time. Readiness comes from the children themselves
 * (the API's CHECK_READY line, next dev's "Ready in" line, Chrome's "DevTools
 * listening on" line; any of them exiting first fails the run). A page is
 * settled when its load event has fired and every request of the current
 * document (loaderId) in flight after a painted frame has finished (a poller's
 * repeat of a path already waited on is not waited on again). UI waits poll a
 * DOM condition once per animation frame under a deadline that fails the step;
 * a triggered request is awaited in the network log. Time limits here are
 * failure bounds only (AbortSignal.timeout), never waits; one that runs out
 * stops its step and counts as a failed check. Before every layout
 * read (a size, a line count, where an element sits) the page's stylesheet
 * must apply (needStyled). Before every still
 * the page's stylesheet must apply (window.__qa.css()) and stay the same while
 * the still is taken, and every running animation that ends (a transition, a
 * fade) must have finished, with none begun after that last look (a count of
 * starts) and none moving just after the capture; endless ones (a spinner, a
 * pulsing dot) are left running. Three tries; then, for a still whose step can
 * rebuild its state, a reload, the rebuild and three more; then a failure. A
 * still with nothing to rebuild its state is not reloaded, since a reload can
 * lose what it shows.
 * Every still is a real window (1440x900 at 1x, 390x844 at 2x with touch) with
 * its subject scrolled into view, and the subject's rect must lie inside it.
 * A subject centred under the sticky page header is moved down to clear it,
 * and the still fails if the header still paints over the subject's top edge
 * (or over the row header a still must show with its subject), or if a 9 by 5
 * grid of hit tests across either finds any fixed or sticky element over it
 * (the page header, the docks, a toast). A grid point beyond the subject's
 * rounded corners is not on it and is listed, not counted; in D a transparent
 * probe planted over half the rounded header chat dialog must be counted, so
 * the hit tests are shown to find what does paint over a subject.
 *
 * Per viewport, after the stack state is reset through the API:
 *   A1 Model Control, Praxis Agent Backend: Antigravity as primary (no
 *      fallback, "None"), then Codex primary with Antigravity as fallback;
 *      each saved and kept across a reload.
 *   A2 Antigravity Default Model: agy display names only; one saved and kept.
 *      Every Model Control card icon keeps its 22 px size beside its text.
 *   A3 Call-site Roles: morning.rank on cli:antigravity/gemini-4-neon at high;
 *      with both selects showing, nothing sticks out of the row and the role
 *      name is drawn whole; the role keeps its description through the saves,
 *      and the resolved line wraps so the lane and description show whole.
 *   A4 Model ladder: every position marked as on its starting assignment
 *      while no ladder is saved; position 4 first choice on Antigravity, with
 *      Automatic behind it naming the newest version of the model the
 *      position starts on (the newest Opus the registry copy lists, Opus 5.5
 *      today), saved (all five positions) through the relay to the stand-in
 *      Praxis, kept, thinking level shown, and no starting marks left.
 *   A5 Council Models: an Antigravity seat added to the default bench and
 *      saved; the aggregator menu offers the Antigravity seat and only
 *      subscription CLI seats (the best-free seat stays a reference choice);
 *      a bench saved with the best-free aggregator is named, then saved with
 *      the Antigravity seat aggregating; the Antigravity arbiter pin is
 *      checked on /ops (step E).
 *   A6 Model status shows the Antigravity card for the ladder's agy model,
 *      whose row says its quota was not fully read (the last agy usage read
 *      failed), that runs are still admitted and what to run, with the
 *      model's id and the command each drawn on one line; the usage
 *      panel says why the Antigravity quota figure is missing, with the
 *      command and the time of the last check each drawn on one line.
 *   A7 Stale Antigravity model list: the Antigravity Default Model section,
 *      the Call-site Roles card, the ladder and the Council Models section
 *      each show exactly one stale Antigravity note (scoped per card) with
 *      the reason and the refresh command, which wraps only at a space or
 *      after a slash; with a fresh list none shows.
 *   B  Task screen: dispatch bar on Antigravity with an agy model (saved as
 *      the task default, dispatched with the operator flag through the real
 *      proof middleware and relay), run history row and its no-follow-up
 *      note (the still shows the row header that names the run with it), QA
 *      review row, reload keeps the bar's choice. Each still of the bar waits
 *      until its Worker options show each CLI's credential state from the
 *      page's own /api/model-control/options reply.
 *   C  Inbox morning plan: a slot moved to Antigravity with an agy model,
 *      approved; the resolve payload carries both overrides.
 *   D  Chat: settings modal switches the chat executor to Antigravity and
 *      sets an agy model, and its thinking note says where Default runs an
 *      agy model; the header control round-trips executor and model, every
 *      model button in its dialog shows its whole name, and the dialog lies
 *      inside the window whether opened mid-window or from just under the
 *      page header; both are kept across a reload. The overlay check's
 *      control runs on that dialog (a planted probe must be counted).
 *   E  Ops: the Antigravity run's model line, with every chip, the title and
 *      the time inside its row, and the Antigravity arbiter pin.
 *
 *   node scripts/antigravity-parity-browser-check.mjs
 *
 * Env: CHECK_OUT (docs/reviews/2026-12-10-antigravity-parity-evidence/browser),
 * CHECK_DASHBOARD, CHECK_SERVER_ROOT (repo whose db/ and server/ the API
 * loads), CHECK_CHROME, CHECK_TRACE=1 (print in-flight requests while
 * settling), CHECK_STEP_LIMIT_MS (failure bound for one wait, 60000). Writes
 * <out>/*.png, report.json, requests.txt, check-output.txt and
 * browser-console.txt; prints CHECK_OK / CHECK_FAIL lines and CHECK_RESULT;
 * exits 1 on any failed assertion.
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const here = path.dirname(fileURLToPath(import.meta.url));
const NEXUS = path.resolve(here, "..", "..");
const DASHBOARD = path.resolve(process.env.CHECK_DASHBOARD || path.join(NEXUS, "dashboard"));
const OUT = path.resolve(process.env.CHECK_OUT || path.join(NEXUS, "docs/reviews/2026-12-10-antigravity-parity-evidence/browser"));
const TRACE = process.env.CHECK_TRACE === "1";
const LIMIT = Number(process.env.CHECK_STEP_LIMIT_MS || 60_000);
// The first request for a route makes next dev compile it; that is a failure bound too, only longer.
const COMPILE_LIMIT = 300_000;
const HOME = os.homedir();
const LIVE_PORTS = new Set([4000, 54322, 3000]);
const CHROME = [process.env.CHECK_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/usr/bin/google-chrome"]
  .filter(Boolean).find((p) => fs.existsSync(p));
if (!CHROME) { console.error("No Chrome binary found; set CHECK_CHROME."); process.exit(2); }
const NEXT_BIN = path.join(DASHBOARD, "node_modules", "next", "dist", "bin", "next");

// ── evidence folder: only this run's files ──
fs.mkdirSync(OUT, { recursive: true });
const OWN_FILES = new Set(["report.json", "requests.txt", "check-output.txt", "browser-console.txt"]);
for (const name of fs.readdirSync(OUT)) if (name.endsWith(".png") || OWN_FILES.has(name)) fs.rmSync(path.join(OUT, name));
const scrub = (value) => String(value).split(HOME).join("~");
const OUTPUT_FILE = path.join(OUT, "check-output.txt");
for (const level of ["log", "error"]) {
  const write = console[level].bind(console);
  console[level] = (...args) => {
    const line = scrub(args.map((a) => (typeof a === "string" ? a : a instanceof Error ? a.stack || a.message : JSON.stringify(a))).join(" "));
    fs.appendFileSync(OUTPUT_FILE, line + "\n");
    write(line);
  };
}

const failures = [];
let passed = 0;
const check = (ok, label, detail) => {
  console.log(`${ok ? "CHECK_OK  " : "CHECK_FAIL"} ${label}${detail ? ` :: ${detail}` : ""}`);
  if (ok) passed += 1;
  else failures.push(detail ? `${label} :: ${detail}` : label);
  return ok;
};
/** Ends the current step (the next step still runs). `recorded`: a failed check already says why the step stopped. */
class StepAbort extends Error {
  constructor(message, recorded = false) {
    super(message);
    this.recorded = recorded;
  }
}
const need = (ok, label, detail) => { if (!check(ok, label, detail)) throw new StepAbort(label, true); return true; };
process.on("unhandledRejection", (reason) => { check(false, "no unhandled promise rejection", scrub(reason?.stack || reason)); });

/** A failure bound: rejects when `promise` has not settled within `ms`. Never used to wait. */
const bounded = (promise, ms, what) => Promise.race([promise, new Promise((_, reject) => {
  AbortSignal.timeout(ms).addEventListener("abort", () => reject(new StepAbort(`${what}: not done within ${ms / 1000}s`)), { once: true });
})]);

const freePort = () => new Promise((resolve) => {
  const srv = net.createServer();
  srv.listen(0, "127.0.0.1", () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

// Widths are the two the repo's layout audit covers (scripts/responsive-audit.mjs, "390,1440"); phone height and
// scale match the other phone checks (390x844 at 2x, the iPhone 12-15 CSS viewport); 1440x900 is the 16:10 desktop.
const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900, scale: 1, mobile: false },
  { name: "phone", width: 390, height: 844, scale: 2, mobile: true },
];

// ── children: started detached (own process group), ready on a printed line ──
const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i;
const childEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !SECRET_NAME.test(name)));
const droppedEnvCount = Object.keys(process.env).length - Object.keys(childEnv).length;
const logsDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-agy-parity-logs-"));
const children = [];
function start(name, cmd, args, opts, readyLine) {
  const child = spawn(cmd, args, { ...opts, stdio: ["ignore", "pipe", "pipe"], detached: true });
  const logPath = path.join(logsDir, `${name}.txt`);
  const log = fs.createWriteStream(logPath);
  const closed = new Promise((resolve) => child.on("close", resolve));
  const ready = new Promise((resolve, reject) => {
    let buf = "";
    const scan = (chunk) => {
      log.write(chunk);
      buf += chunk;
      const m = buf.match(readyLine);
      if (m) { resolve(m); buf = ""; } else buf = buf.slice(buf.lastIndexOf("\n") + 1);
    };
    child.stdout.on("data", scan);
    child.stderr.on("data", scan);
    child.on("exit", (code, signal) => reject(new Error(`${name} exited (${signal || code}) before it was ready; output: ${logPath}`)));
  });
  ready.catch(() => {});
  const entry = { name, child, closed, ready, logPath };
  children.push(entry);
  return entry;
}

let fixture = null;
let profile = null;
let ws = null;
let devStarted = false;
let tornDown = false;
const distDir = ".next-verify-agy";
const restoreFiles = ["tsconfig.json", "next-env.d.ts"].map((name) => {
  const file = path.join(DASHBOARD, name);
  return { name, file, bytes: fs.existsSync(file) ? fs.readFileSync(file) : null };
});
async function teardown() {
  if (tornDown) return;
  tornDown = true;
  try { ws?.close(); } catch { /* closed */ }
  for (const { name, child, closed } of [...children].reverse()) {
    if (child.exitCode === null && child.signalCode === null) {
      try { process.kill(-child.pid, "SIGTERM"); } catch { try { child.kill("SIGTERM"); } catch { /* gone */ } }
    }
    // "close" fires once every process holding the child's output has exited: the whole group is gone and nothing
    // still writes the dist dir, the profile or the temp database. SIGKILL only if the group outlives the bound.
    try { await bounded(closed, 30_000, `${name} exit`); } catch {
      try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ }
      await closed;
    }
  }
  if (devStarted) {
    for (const { file, bytes } of restoreFiles) { if (bytes) fs.writeFileSync(file, bytes); else fs.rmSync(file, { force: true }); }
    fs.rmSync(path.join(DASHBOARD, distDir), { recursive: true, force: true });
  }
  if (profile) fs.rmSync(profile, { recursive: true, force: true });
  if (fixture?.dir) fs.rmSync(fixture.dir, { recursive: true, force: true });
}
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, async () => { console.error(`stopped by ${signal}`); await teardown(); process.exit(2); });

// ── CDP plumbing ──
let nextId = 0;
const pending = new Map();
const listeners = [];
const send = (method, params = {}) => new Promise((resolve) => {
  const id = ++nextId; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params }));
});
const once = (method) => new Promise((resolve) => {
  const fn = (m) => { if (m.method === method) { listeners.splice(listeners.indexOf(fn), 1); resolve(m.params); } };
  listeners.push(fn);
});
const evalErrors = [];
async function evalJs(expression) {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.error) { evalErrors.push({ step: currentStep, error: r.error.message }); return undefined; }
  if (r.result?.exceptionDetails) {
    const d = r.result.exceptionDetails;
    evalErrors.push({ step: currentStep, error: d.exception?.description?.split("\n")[0] ?? d.text });
    return undefined;
  }
  return r.result?.result?.value;
}
const q = (value) => JSON.stringify(value);

// ── network log ──
let currentStep = "setup";
/** Every request in order: { seq, id, url, method, type, postData, status, remotePort, failed, canceled, finished, loaderId, step }. */
const netLog = [];
const byId = new Map();
const fetchMarks = new Map();
const webSockets = [];
const rewrites = [];
const refused = [];
const pageErrors = [];
const consoleLines = [];
const netWaiters = new Set();
/** requestId -> { key: "METHOD path", loaderId, finished: Promise, resolve } for tracked requests not yet finished. */
const inflight = new Map();
/** The main frame's current document; only its requests are waited on (Chrome does not always finish a torn-down document's). */
let currentLoader = null;
// Long-lived by design, never "finished": the socket.io long-poll, EventSource and WebSocket streams, and any
// response served as text/event-stream.
const tracked = (p) => /^https?:/.test(p.request.url) && !["EventSource", "WebSocket"].includes(p.type) && !/\/socket\.io\//.test(p.request.url);
const done = (id) => {
  const entry = inflight.get(id);
  if (!entry) return;
  inflight.delete(id);
  entry.resolve();
  if (TRACE) console.log(`  - ${entry.key} (${inflight.size} in flight)`);
};
const portOf = (url) => { try { const u = new URL(url); return Number(u.port || (u.protocol === "https:" || u.protocol === "wss:" ? 443 : 80)); } catch { return null; } };
const pathOf = (e) => { try { return new URL(e.url).pathname; } catch { return ""; } };
const bodyOf = (e) => { try { return JSON.parse(e.postData); } catch { return null; } };
const fmt = (e) => `${e.method} ${e.url} -> ${e.status ?? e.failed ?? "unfinished"}`;
function notify(e) {
  Promise.resolve(e.postDataPending).then(() => {
    for (const w of [...netWaiters]) if (w.test(e)) { netWaiters.delete(w); w.resolve(e); }
  });
}
const stamp = (e, mark) => { if (mark === "rewritten") e.rewritten = true; else e.refused = true; };
listeners.push((m) => {
  const p = m.params;
  switch (m.method) {
    case "Network.requestWillBeSent": {
      const prev = byId.get(p.requestId);
      if (prev && p.redirectResponse) { prev.status = p.redirectResponse.status; prev.finished = true; }
      const e = {
        seq: netLog.length + 1, id: p.requestId, url: p.request.url, method: p.request.method, type: p.type ?? null,
        postData: p.request.postData ?? null, status: null, remotePort: null, failed: null, canceled: false, finished: false,
        loaderId: p.loaderId, step: currentStep,
      };
      if (p.request.hasPostData && e.postData === null) {
        e.postDataPending = send("Network.getRequestPostData", { requestId: p.requestId }).then((r) => { if (r.result?.postData) e.postData = r.result.postData; });
      }
      if (fetchMarks.has(p.requestId)) stamp(e, fetchMarks.get(p.requestId));
      netLog.push(e);
      byId.set(p.requestId, e);
      if (tracked(p) && !inflight.has(p.requestId)) {
        // Keyed without the query: the pollers add a cache-buster (_cb=<time>) to every repeat.
        const entry = { key: `${p.request.method} ${p.request.url.split("?")[0]}`, loaderId: p.loaderId };
        entry.finished = new Promise((r) => (entry.resolve = r));
        inflight.set(p.requestId, entry);
        if (TRACE) console.log(`  + ${entry.key}`);
      }
      break;
    }
    case "Page.frameNavigated":
      if (!p.frame.parentId) currentLoader = p.frame.loaderId;
      break;
    case "Network.responseReceived": {
      const e = byId.get(p.requestId);
      if (e) { e.status = p.response.status; e.remotePort = p.response.remotePort ?? null; e.mimeType = p.response.mimeType; }
      if (p.response.mimeType === "text/event-stream") { done(p.requestId); if (e) { e.finished = true; notify(e); } }
      break;
    }
    case "Network.loadingFinished": {
      const e = byId.get(p.requestId);
      if (e) { e.finished = true; notify(e); }
      done(p.requestId);
      break;
    }
    case "Network.loadingFailed": {
      const e = byId.get(p.requestId);
      if (e) { e.failed = p.errorText; e.canceled = !!p.canceled; e.finished = true; notify(e); }
      done(p.requestId);
      break;
    }
    case "Network.webSocketCreated":
      webSockets.push({ step: currentStep, url: p.url });
      break;
    case "Fetch.requestPaused": {
      // :4000 goes to the check API; :54322 and :3000 are refused outright.
      const url = new URL(p.request.url);
      const mark = portOf(p.request.url) === 4000 ? "rewritten" : "refused";
      if (p.networkId) { fetchMarks.set(p.networkId, mark); const e = byId.get(p.networkId); if (e) stamp(e, mark); }
      if (mark === "rewritten") {
        rewrites.push({ step: currentStep, method: p.request.method, path: url.pathname });
        send("Fetch.continueRequest", { requestId: p.requestId, url: `${fixture.api}${url.pathname}${url.search}` });
      } else {
        refused.push({ step: currentStep, method: p.request.method, url: p.request.url });
        send("Fetch.failRequest", { requestId: p.requestId, errorReason: "BlockedByClient" });
      }
      break;
    }
    case "Runtime.consoleAPICalled":
      consoleLines.push(`[${currentStep}] console.${p.type}: ${p.args.map((a) => a.value ?? a.description ?? "").join(" ")}`);
      break;
    case "Runtime.exceptionThrown": {
      const d = p.exceptionDetails;
      const text = d?.exception?.description?.split("\n")[0] ?? d?.text ?? "exception";
      pageErrors.push({ step: currentStep, text });
      consoleLines.push(`[${currentStep}] uncaught: ${text}`);
      break;
    }
    case "Log.entryAdded":
      consoleLines.push(`[${currentStep}] log.${p.entry.level} (${p.entry.source}): ${p.entry.text}${p.entry.url ? ` <${p.entry.url}>` : ""}`);
      break;
    default:
  }
});
const mark = () => netLog.length;
/** Resolves with the first finished request after `since` that passes `test`; the bound fails the step. */
function waitForRequest(test, what, since, ms = LIMIT) {
  let waiter = null;
  const hit = new Promise((resolve) => {
    const found = netLog.find((e) => e.seq > since && e.finished && test(e));
    if (found) { resolve(found); return; }
    waiter = { test: (e) => e.seq > since && test(e), resolve };
    netWaiters.add(waiter);
  });
  return bounded(hit, ms, `waiting for ${what}`).finally(() => { if (waiter) netWaiters.delete(waiter); });
}
const waitFor = (method, p, what, since, test = () => true) => waitForRequest((e) => e.method === method && pathOf(e) === p && test(e), what, since);
/** Every key of `expected` deep-equals the same key of `actual`. */
const carries = (actual, expected) => !!actual && Object.entries(expected).every(([k, v]) => isDeepStrictEqual(actual[k], v));

// In-page probes, installed before any page script on every load.
const PAGE_HELPERS = String.raw`
// Each stylesheet link or style element added or removed, and each stylesheet load, since this document started: a
// swap that begins and ends while a still is taken changes the count even when the new link has the old href.
window.__qaSheetEvents = 0;
new MutationObserver((records) => {
  for (const r of records) for (const n of [...r.addedNodes, ...r.removedNodes]) {
    if (n.nodeName === "STYLE" || (n.nodeName === "LINK" && /stylesheet/i.test(n.rel || ""))) window.__qaSheetEvents += 1;
  }
}).observe(document, { subtree: true, childList: true });
document.addEventListener("load", (e) => { if (e.target && e.target.nodeName === "LINK") window.__qaSheetEvents += 1; }, true);
// Each animation that ends begun since this document started: a CSS transition (transitionrun), a CSS animation of
// finite length (animationstart) or a Web Animation of finite length (Element.animate). One that begins and ends while
// a still is taken is gone before the recount just after it, but it moves this count.
window.__qaEndingStarts = 0;
{
  const ends = (a) => Boolean(a && a.effect) && Number.isFinite(a.effect.getComputedTiming().endTime);
  document.addEventListener("transitionrun", () => { window.__qaEndingStarts += 1; }, true);
  document.addEventListener("animationstart", (e) => {
    const found = e.target && e.target.getAnimations ? e.target.getAnimations({ subtree: true }).find((a) => a.animationName === e.animationName) : null;
    // One already gone when its start is told (its class removed within a frame) can no longer say whether it would
    // have ended, and is counted as one that does: at worst a still is taken again for nothing, never kept wrongly.
    if (!found || ends(found)) window.__qaEndingStarts += 1;
  }, true);
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (...args) {
    const a = animate.apply(this, args);
    if (ends(a)) window.__qaEndingStarts += 1;
    return a;
  };
}
window.__qa = {
  /** The page's stylesheet links (each with whether it has loaded) and whether globals.css applies: its body rule
   *  gives the body the theme's background, which bare HTML does not have. The key changes with the document, the
   *  links, the style elements and each stylesheet swap or load. */
  css() {
    const links = [...document.querySelectorAll('link[rel="stylesheet"]')];
    const styles = document.querySelectorAll("style").length;
    const background = document.body ? getComputedStyle(document.body).backgroundColor : "";
    return { key: [performance.timeOrigin, window.__qaSheetEvents, styles, ...links.map((l) => l.href + (l.sheet ? "" : " (loading)"))].join(" "),
      links: links.length, styles, background,
      applied: links.every((l) => l.sheet) && background !== "" && background !== "rgba(0, 0, 0, 0)" };
  },
};
true`;

/** Two animation frames: whatever the page committed before the call is on screen. */
const painted = () => bounded(evalJs("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))"), 30_000, "a painted frame");
/**
 * The page's running animations that end, such as a CSS transition (the status dock fades its colour over 500 ms
 * when an alert arrives) or a fade-in, and the count of endless ones beside them (a spinner, a pulsing dot), which
 * never finish and so are left running.
 */
const MOTION = `(() => { const running = document.getAnimations().filter((a) => a.playState === "running");
  const ending = running.filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime));
  return { ending, endless: running.length - ending.length }; })`;
/**
 * Waits for every running animation that ends to finish, then for a painted frame, and looks again, since a finished
 * one can set off the next. `starts` is the page's count of animations that end begun so far, read at the last look,
 * so the caller can tell whether one began after it. `unsettled` when they did not settle, with `why`: still running
 * after 10 rounds, not finished within the 30 s bound, or not readable. Each of these lets the still be taken again.
 */
async function motionSettled() {
  let waited = 0;
  let endless = 0;
  for (let round = 1; round <= 10; round += 1) {
    let found;
    try {
      found = await bounded(evalJs(`(async () => { const m = ${MOTION}();
        await Promise.all(m.ending.map((a) => a.finished.catch(() => null)));
        return { ending: m.ending.length, endless: m.endless, starts: window.__qaEndingStarts }; })()`), 30_000, "the running animations to finish");
    } catch (err) {
      if (!(err instanceof StepAbort)) throw err;
      return { waited, endless, rounds: round, unsettled: true, why: "the animations that end were not done within 30 s before it" };
    }
    if (!found || !Number.isFinite(found.starts)) return { waited, endless, rounds: round, unsettled: true, why: "the running animations could not be read before it" };
    await painted();
    endless = found.endless;
    if (!found.ending) return { waited, endless, rounds: round, unsettled: false, starts: found.starts };
    waited += found.ending;
  }
  return { waited, endless, rounds: 10, unsettled: true, why: "animations that end were still running after 10 rounds before it" };
}
/** True once the page expression holds, checked once per animation frame; false when it has not held by the deadline. */
async function until(expression, ms = LIMIT) {
  const value = await bounded(evalJs(`new Promise((resolve) => {
    const deadline = performance.now() + ${ms};
    const holds = () => { try { return Boolean(${expression}); } catch { return false; } };
    const tick = () => { if (holds()) return resolve(true); if (performance.now() > deadline) return resolve(false); requestAnimationFrame(tick); };
    tick();
  })`), ms + 15_000, "a page condition");
  return value === true;
}
/** True once the page's stylesheets have loaded and apply (window.__qa.css()), checked once per frame. */
const stylesApplied = (ms = 30_000) => until("window.__qa && window.__qa.css().applied", ms);
/**
 * Before a layout read (a size, a line count, where an element sits): next dev can serve bare HTML for a moment after
 * an on-demand compile, and a read taken then measures the unstyled page. So each read first waits for the stylesheet
 * to apply, as every still does, and its step fails if it never does.
 */
const needStyled = async (label) => need(await stylesApplied(), label);

/**
 * Wait for every request the page has in flight after a painted frame, then look again (a response may start the
 * next request). Each "METHOD path" is waited on once per call: the dashboard's pollers repeat the same requests
 * forever, and their first answer is what the step needs.
 */
async function settle() {
  const waited = new Set();
  for (;;) {
    await painted();
    const wave = [...inflight.values()].filter((e) => e.loaderId === currentLoader && !waited.has(e.key));
    if (!wave.length) return;
    for (const e of wave) waited.add(e.key);
    if (TRACE) console.log(`  waiting on ${wave.map((e) => e.key).join(" | ")}`);
    await Promise.all(wave.map((e) => e.finished));
  }
}
async function navigate(url, ms = LIMIT) {
  inflight.clear();
  const loaded = once("Page.loadEventFired");
  const r = await send("Page.navigate", { url });
  if (r.error || r.result?.errorText) throw new StepAbort(`navigate ${url}: ${r.error?.message || r.result.errorText}`);
  await bounded(loaded, ms, `the load event of ${url}`);
  await bounded(settle(), ms, `settling ${url}`);
}
async function reload(ms = LIMIT) {
  inflight.clear();
  const loaded = once("Page.loadEventFired");
  await send("Page.reload", { ignoreCache: false });
  await bounded(loaded, ms, "the load event after a reload");
  await bounded(settle(), ms, "settling after a reload");
}

// ── page actions ──
/**
 * A select changed the way a person does: the native value setter, then a bubbling change event. `ok` means the
 * option existed and the event went out; what the page did with it is checked by the caller (a controlled select
 * whose state changes only after a save shows its old value again until then).
 */
const setSelect = async (expr, value) => {
  const r = await evalJs(`(() => {
    const el = ${expr};
    if (!el) return { ok: false, why: "select not found" };
    if (el.disabled) return { ok: false, why: "select is disabled" };
    if (![...el.options].some((o) => o.value === ${q(value)})) return { ok: false, why: "no such option", options: [...el.options].map((o) => o.value) };
    el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(el, ${q(value)});
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true, after: el.value };
  })()`);
  if (!r?.ok) console.log(`  select change to ${value} not made: ${JSON.stringify(r)}`);
  return r;
};
const options = (expr) => evalJs(`(() => { const el = ${expr}; if (!el) return null;
  return [...el.options].map((o) => ({ value: o.value, text: o.textContent.trim(), disabled: o.disabled, group: o.parentElement && o.parentElement.tagName === "OPTGROUP" ? o.parentElement.label : null })); })()`);
const selectState = (expr) => evalJs(`(() => { const el = ${expr}; return el ? { value: el.value, disabled: el.disabled, options: el.options.length } : null; })()`);
const click = (expr) => evalJs(`(() => { const el = ${expr}; if (!el) return "missing"; if (el.disabled) return "disabled";
  el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }); el.click(); return "clicked"; })()`);
/** A press where the element already is (no scrolling first). */
const clickInPlace = (expr) => evalJs(`(() => { const el = ${expr}; if (!el) return "missing"; if (el.disabled) return "disabled"; el.click(); return "clicked"; })()`);
/** An element's rect in CSS pixels, with the window size. */
const rectOf = (expr) => evalJs(`(() => { const el = ${expr}; if (!el) return null; const r = el.getBoundingClientRect();
  const k = (n) => Math.round(n * 10) / 10; return { left: k(r.left), top: k(r.top), right: k(r.right), bottom: k(r.bottom), width: k(r.width), height: k(r.height), vw: innerWidth, vh: innerHeight }; })()`);
/**
 * How a row's contents sit in it: its width, every drawn element that sticks out past its left or right edge (by
 * how many CSS px; 1px of rounding allowed), and, for `nameExpr` (evaluated with `row` in scope), the name's drawn
 * width and whether its whole text fits (scrollWidth within clientWidth).
 */
const rowFit = (rowExpr, nameExpr = "null") => evalJs(`(() => { const row = ${rowExpr}; if (!row) return null;
  const r = row.getBoundingClientRect(); const k = (n) => Math.round(n * 10) / 10; const outside = [];
  for (const el of row.querySelectorAll("*")) {
    const b = el.getBoundingClientRect();
    if (!(b.width > 0 && b.height > 0)) continue;
    const over = Math.max(r.left - b.left, b.right - r.right);
    if (over > 1) outside.push({ tag: el.tagName.toLowerCase(), what: el.getAttribute("aria-label") || el.textContent.replace(/\\s+/g, " ").trim(), over: k(over) });
  }
  const name = ${nameExpr};
  return { row: k(r.width), vw: innerWidth, outside,
    name: name ? { text: name.textContent.trim(), width: k(name.getBoundingClientRect().width), fits: name.scrollWidth <= name.clientWidth + 1 } : null }; })()`);
/** A typed value: the native input value setter, then a bubbling input event (what React's onChange reads). */
const typeInto = (expr, value) => evalJs(`(() => { const el = ${expr}; if (!el) return false;
  el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }); el.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, ${q(value)});
  el.dispatchEvent(new Event("input", { bubbles: true }));
  return el.value === ${q(value)}; })()`);
const pressEnter = (expr) => evalJs(`(() => { const el = ${expr}; if (!el) return false;
  el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true })); return true; })()`);
const text = (expr) => evalJs(`(() => { const el = ${expr}; return el ? el.textContent.replace(/\\s+/g, " ").trim() : null; })()`);
const attr = (expr, name) => evalJs(`(() => { const el = ${expr}; return el ? el.getAttribute(${q(name)}) : null; })()`);

// ── Node-side calls to the check API and the stand-in Praxis ──
async function call(base, method, p, body) {
  const r = await fetch(`${base}${p}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const raw = await r.text();
  let json = null;
  try { json = JSON.parse(raw); } catch { /* not JSON */ }
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${raw}`);
  return json;
}
const apiCall = (method, p, body) => call(fixture.api, method, p, body);
const fakeSeq = async () => (await call(fixture.praxis, "GET", "/__seq")).seq;
const fakeEntries = async (since) => (await call(fixture.praxis, "GET", `/__log?since=${since}`)).entries;

// ── stills ──
const report = { task: "f7c2a738", check: "Antigravity offered wherever Claude Code and Codex are", startedAt: new Date().toISOString(), steps: [], stills: [] };
const styleLog = { retaken: [], reloaded: [], untaken: [] };
let currentVp = null;
/** The page's sticky or fixed header, if it has one; a still keeps its subject out from under it. */
const STICKY_HEADER = `([...document.querySelectorAll("header")].find((h) => ["sticky", "fixed"].includes(getComputedStyle(h).position)))`;
/**
 * Page-side function: whether the sticky header paints over the top edge of `node`. The topmost element at the
 * middle of that edge (at the window's top when the edge is above it) belongs to the header and not to `node`.
 */
const COVERED_BY_HEADER = `((node) => { const h = ${STICKY_HEADER}; if (!h || !node) return false; const r = node.getBoundingClientRect();
  const x = Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1); const y = Math.max(r.top, 0) + 2;
  if (y >= innerHeight) return false; const hit = document.elementFromPoint(x, y); return !!hit && h.contains(hit) && !node.contains(hit); })`;
/**
 * Page-side function: the fixed or sticky elements (the page header, the docks, a toast) that paint over any part of
 * `node`, found by hit-testing a 9 by 5 grid of points across the part of its rect inside the window, 2 px in from
 * its edges. A point counts when the topmost element there lies outside `node`, inside a fixed or sticky element that
 * does not hold `node`. A point outside `node`'s rounded corners (its computed border radii, scaled down as CSS does
 * when two radii overlap) is not on `node` at all: whatever shows there paints beside it, not over it, so the point is
 * listed in `outside` with what is on top there and not counted. Answers `over`, one line per element with the number
 * of points it covers, and `outside`.
 */
const OVERLAYS_OVER = `((node) => { if (!node) return { over: [], outside: [] }; const r = node.getBoundingClientRect();
  const left = Math.max(r.left, 0) + 2, right = Math.min(r.right, innerWidth) - 2, top = Math.max(r.top, 0) + 2, bottom = Math.min(r.bottom, innerHeight) - 2;
  if (right <= left || bottom <= top) return { over: [], outside: [] };
  const cs = getComputedStyle(node);
  const len = (v, size) => (v.endsWith("%") ? (parseFloat(v) / 100) * size : parseFloat(v) || 0);
  const radius = (v) => { const [h, w = h] = v.trim().split(/\\s+/); return [len(h, r.width), len(w, r.height)]; };
  const R = { tl: radius(cs.borderTopLeftRadius), tr: radius(cs.borderTopRightRadius), br: radius(cs.borderBottomRightRadius), bl: radius(cs.borderBottomLeftRadius) };
  const fit = (side, a, b) => (a + b > side ? side / (a + b) : 1);
  const f = Math.min(fit(r.width, R.tl[0], R.tr[0]), fit(r.width, R.bl[0], R.br[0]), fit(r.height, R.tl[1], R.bl[1]), fit(r.height, R.tr[1], R.br[1]));
  const corners = [["tl", r.left, r.top, 1, 1], ["tr", r.right, r.top, -1, 1], ["br", r.right, r.bottom, -1, -1], ["bl", r.left, r.bottom, 1, -1]];
  const onShape = (x, y) => corners.every(([k, ex, ey, sx, sy]) => {
    const rx = R[k][0] * f, ry = R[k][1] * f; if (rx <= 0 || ry <= 0) return true;
    const cx = ex + sx * rx, cy = ey + sy * ry;
    if ((x - cx) * sx >= 0 || (y - cy) * sy >= 0) return true;
    return ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1; });
  const nameOf = (el) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (el.getAttribute("aria-label") ? "[" + el.getAttribute("aria-label") + "]" : "")
    + ", text starting " + JSON.stringify((el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 40));
  const found = new Map(); const outside = [];
  for (let i = 0; i < 9; i += 1) for (let j = 0; j < 5; j += 1) {
    const x = left + ((right - left) * i) / 8, y = top + ((bottom - top) * j) / 4;
    const hit = document.elementFromPoint(x, y);
    if (!onShape(x, y)) { outside.push("(" + x.toFixed(1) + ", " + y.toFixed(1) + ") beyond a rounded corner, " + (hit ? hit.tagName.toLowerCase() : "nothing") + " on top there"); continue; }
    if (!hit || node.contains(hit)) continue;
    let el = hit;
    while (el && el !== document.documentElement && !["fixed", "sticky"].includes(getComputedStyle(el).position)) el = el.parentElement;
    if (!el || el === document.documentElement || el.contains(node)) continue;
    const name = nameOf(el);
    found.set(name, (found.get(name) || 0) + 1);
  }
  return { over: [...found].map(([name, points]) => name + " over " + points + " of 45 points"), outside }; })`;
/**
 * The control for OVERLAYS_OVER, run on a still's subject where it lies: a fixed, transparent probe planted over the
 * subject's left half and 1 px more must be named, over the grid's left 5 columns (the probe ends 1 px past the middle
 * column) less the grid corners on that side that OVERLAYS_OVER finds beyond a rounded corner, and over nothing more;
 * with the probe gone nothing is named. Every grid corner is 2 px in from both edges, so it lies beyond a circular
 * corner of radius r exactly when (r - 2) * sqrt(2) > r, that is r > 6.83 px; the check expects those corners, and
 * only those, in `outside`, both times.
 */
async function overlayControl(vp, stepId, targetExpr, name) {
  await needStyled(`${vp.name} ${stepId}: the stylesheet applies when ${name} is checked for overlays`);
  const res = await evalJs(`(() => { const el = ${targetExpr}; if (!el) return null; const overlays = ${OVERLAYS_OVER};
    const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    const radii = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius];
    const probe = document.createElement("div"); probe.id = "check-overlay-probe";
    Object.assign(probe.style, { position: "fixed", left: r.left + "px", top: r.top + "px", width: r.width / 2 + 1 + "px", height: r.height + "px", zIndex: "2147483647", background: "transparent" });
    document.body.appendChild(probe); const planted = overlays(el); probe.remove(); const without = overlays(el);
    return { rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, vw: innerWidth, vh: innerHeight }, radii, planted, without }; })()`);
  const label = `${vp.name} ${stepId}: the overlay check names a fixed probe planted over the left half of ${name}, and ignores only the points beyond its rounded corners`;
  if (!res) return check(false, label, "the subject is not on the page");
  const px = res.radii.map((v) => (/^[\d.]+px$/.test(v) ? parseFloat(v) : NaN));
  const whole = res.rect.left >= 0 && res.rect.top >= 0 && res.rect.right <= res.rect.vw && res.rect.bottom <= res.rect.vh;
  const beyond = px.map((radius) => (radius - 2) * Math.SQRT2 > radius); // top-left, top-right, bottom-right, bottom-left
  const expectedOver = 25 - (beyond[0] ? 1 : 0) - (beyond[3] ? 1 : 0);
  const expectedOutside = beyond.filter(Boolean).length;
  const probeLine = res.planted.over.find((line) => line.startsWith("div#check-overlay-probe,"));
  const ok = whole && px.every((radius) => !Number.isNaN(radius))
    && res.planted.over.length === 1 && probeLine?.endsWith(` over ${expectedOver} of 45 points`) && res.planted.outside.length === expectedOutside
    && res.without.over.length === 0 && res.without.outside.length === expectedOutside;
  const detail = `radii ${res.radii.join(" ")}; expected the probe over ${expectedOver} of 45 points and ${expectedOutside} points beyond the corners; `
    + `with the probe: ${res.planted.over.join("; ") || "nothing named"}, ${res.planted.outside.length} beyond the corners (${res.planted.outside.join("; ")}); `
    + `without it: ${res.without.over.join("; ") || "nothing named"}, ${res.without.outside.length} beyond the corners${whole ? "" : `; the subject is not wholly inside the window: ${JSON.stringify(res.rect)}`}`;
  check(ok, label, detail);
  return { ...res, expectedOver, expectedOutside, ok };
}
/**
 * A still of the real window with `targetExpr` scrolled into view. The stylesheet must apply before and stay the
 * same while it is taken, and nothing that ends may be moving (motionSettled before it, MOTION just after it) or begin
 * in between (window.__qaEndingStarts): three tries; then, when the step passes `restore` to rebuild the state, a
 * reload and settle, `restore` once the stylesheet applies, and three more tries. Without `restore` the page is not
 * reloaded, since a reload can lose what the still is for (Praxis's reply to a dispatch is held only in the page),
 * and the still fails after its three tries. A still not taken, for any reason, is named in styleLog.untaken.
 * The subject's rect must lie inside the window. A subject whose top edge sits under the sticky page header after
 * centring is moved down to just below it, and the still fails if the header still covers it, or if any fixed or
 * sticky element paints over any part of it (OVERLAYS_OVER). `opts.top` names an
 * element above the subject the still must show too (`opts.topLabel` says what it is, such as the header of the
 * subject's row); it is placed just below the sticky header when centring leaves it covered or above the window.
 */
async function still(vp, stepId, name, targetExpr, restore = null, opts = {}) {
  const file = `${stepId}-${vp.name}-${name}.png`;
  let taken = null;
  try {
    taken = await stillTries(vp, stepId, name, file, targetExpr, restore, opts);
    return taken;
  } finally {
    // Also when a bound runs out or a check stops the step part-way through the tries.
    if (!taken) styleLog.untaken.push(file);
  }
}
async function stillTries(vp, stepId, name, file, targetExpr, restore, opts) {
  const topExpr = opts.top ? `(${opts.top})` : "null";
  const rounds = restore ? 2 : 1;
  for (let round = 1; round <= rounds; round += 1) {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const ready = await stylesApplied();
      const before = await evalJs("window.__qa ? window.__qa.css() : null");
      const present = await evalJs(`(() => { const el = ${targetExpr}; if (!el) return false;
        el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
        const first = ${topExpr} ?? el; const h = ${STICKY_HEADER};
        if (${COVERED_BY_HEADER}(first) || first.getBoundingClientRect().top < 0) {
          window.scrollBy({ top: first.getBoundingClientRect().top - (h ? Math.max(0, h.getBoundingClientRect().bottom) : 0) - 12, behavior: "instant" });
        }
        return true; })()`);
      if (!present) { check(false, `${vp.name} ${stepId}: the subject of ${file} is on the page`); return null; }
      await painted();
      const motion = await motionSettled();
      const box = await evalJs(`(() => { const el = ${targetExpr}; if (!el) return null; const r = el.getBoundingClientRect();
        const first = ${topExpr}; const h = ${STICKY_HEADER}; const covered = ${COVERED_BY_HEADER}; const overlays = ${OVERLAYS_OVER};
        const own = overlays(el); const shown = first ? overlays(first) : { over: [], outside: [] };
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, vw: innerWidth, vh: innerHeight,
          headerBottom: h ? Math.max(0, h.getBoundingClientRect().bottom) : 0, covered: covered(el),
          shownTop: first ? first.getBoundingClientRect().top : null, shownCovered: first ? covered(first) : false,
          overlays: [...own.over, ...shown.over], outside: [...own.outside, ...shown.outside] }; })()`);
      const shot = await send("Page.captureScreenshot", { format: "png" });
      const after = await evalJs("window.__qa ? window.__qa.css() : null");
      // Anything that ends and is moving just after the capture may have been caught part-way, and so may one begun
      // since motionSettled's last look (one that began and ended during the capture is gone from the recount but has
      // moved the count of starts), so the still is taken again.
      const afterMotion = await evalJs(`({ moving: ${MOTION}().ending.length, starts: window.__qaEndingStarts })`);
      const movingAfter = Number.isFinite(afterMotion?.moving) ? afterMotion.moving : null;
      const begunSince = !motion.unsettled && Number.isFinite(afterMotion?.starts) ? afterMotion.starts - motion.starts : null;
      const styled = Boolean(ready && before?.applied && after?.applied && before.key === after.key && box && shot.result?.data);
      const motionless = !motion.unsettled && movingAfter === 0 && begunSince === 0;
      if (styled && motionless) {
        fs.writeFileSync(path.join(OUT, file), Buffer.from(shot.result.data, "base64"));
        if (attempt > 1 || round > 1) styleLog.retaken.push(`${file} (round ${round}, try ${attempt})`);
        check(true, `${vp.name} ${stepId}: nothing that ends (a transition, a fade) was moving when ${file} was taken`,
          `${motion.waited} waited on to finish over ${motion.rounds} round(s); none begun from the last look to just after the capture, none running then; ${motion.endless} endless left running`);
        const inside = box.width > 0 && box.height > 0 && box.left >= -1 && box.top >= -1 && box.right <= box.vw + 1 && box.bottom <= box.vh + 1;
        check(inside, `${vp.name} ${stepId}: ${name} lies inside the ${box.vw}x${box.vh} window in ${file}`,
          `rect left ${box.left.toFixed(1)} top ${box.top.toFixed(1)} right ${box.right.toFixed(1)} bottom ${box.bottom.toFixed(1)}`);
        const shownOk = !opts.top || (box.shownTop != null && box.shownTop >= -1 && !box.shownCovered);
        const uncovered = !box.covered && shownOk;
        check(uncovered, `${vp.name} ${stepId}: the sticky page header leaves ${name}${opts.top ? ` and ${opts.topLabel}` : ""} uncovered in ${file}`,
          `header bottom ${box.headerBottom.toFixed(1)}, subject top ${box.top.toFixed(1)}${opts.top ? `, ${opts.topLabel} top ${box.shownTop == null ? "missing" : box.shownTop.toFixed(1)}` : ""}`);
        const clear = Array.isArray(box.overlays) && box.overlays.length === 0;
        const beyondCorners = Array.isArray(box.outside) && box.outside.length ? `; ${box.outside.length} grid points beyond its rounded corners, not counted: ${box.outside.join("; ")}` : "";
        check(clear, `${vp.name} ${stepId}: no fixed or sticky element (page header, docks) paints over ${name}${opts.top ? ` or ${opts.topLabel}` : ""} in ${file}`,
          Array.isArray(box.overlays) ? `${box.overlays.join("; ") || "every point on it clear"}${beyondCorners}` : "not measured");
        report.stills.push({ file, step: stepId, viewport: vp.name, subject: name, rect: box, inside, uncovered, clear,
          motion: { waited: motion.waited, rounds: motion.rounds, endless: motion.endless, begunSinceLastLook: begunSince, runningAfter: movingAfter } });
        return file;
      }
      const why = [];
      if (!styled) why.push("the stylesheet was not applied or changed while the still was taken");
      if (motion.unsettled) why.push(motion.why);
      else if (movingAfter == null || begunSince == null) why.push("the animations just after it could not be read");
      else {
        if (movingAfter > 0) why.push(`${movingAfter} animation(s) that end were moving just after it`);
        if (begunSince > 0) why.push(`${begunSince} animation(s) that end began after the last look`);
      }
      console.log(`  ${file}: ${why.join("; ")} (round ${round}, try ${attempt}); taking it again`);
    }
    if (round < rounds) {
      styleLog.reloaded.push(file);
      console.log(`  ${file}: reloading and settling, then rebuilding the state, before the next tries`);
      await reload();
      // A reload can serve bare HTML for a moment, and rebuilding the state presses and scrolls by where things sit.
      await needStyled(`${vp.name} ${stepId}: the stylesheet applies before the state for ${file} is rebuilt after the reload`);
      await restore();
    }
  }
  check(false, `${vp.name} ${stepId}: ${file} was taken with the stylesheet applied and nothing that ends moving`,
    restore ? "6 tries, with a reload and the state rebuilt after the third" : "3 tries; not reloaded, since nothing rebuilds its state");
  return null;
}

// ── steps ──
async function step(vp, id, title, fn) {
  currentStep = `${id}-${vp.name}`;
  const since = mark();
  const out = { step: id, viewport: vp.name, title, ok: true };
  report.steps.push(out);
  console.log(`STEP ${currentStep}: ${title}`);
  const failedBefore = failures.length;
  try {
    await fn(out);
  } catch (err) {
    out.ok = false;
    out.stoppedBy = scrub(err?.message || err);
    if (err instanceof StepAbort) {
      console.log(`  step stopped: ${out.stoppedBy}`);
      // A failure bound (a wait not done in time) or a failed navigation has no check of its own. The checks the step
      // did not reach count as this one failure, so a stopped step cannot leave the run passing.
      if (!err.recorded) check(false, `${vp.name} ${id}: the step ran to its end`, out.stoppedBy);
    } else check(false, `${vp.name} ${id}: the step ran to its end`, scrub(err?.stack || err));
  }
  if (failures.length > failedBefore) out.ok = false;
  // Grouped by method, path and outcome (the pollers repeat the same request with a new cache-buster each time).
  const failed = netLog.filter((e) => e.seq > since && /\/api\//.test(pathOf(e)) && ((e.status !== null && e.status >= 400) || (e.failed && !e.canceled)));
  const groups = new Map();
  for (const e of failed) {
    const key = `${e.method} ${pathOf(e)} -> ${e.status ?? e.failed}`;
    groups.set(key, (groups.get(key) || 0) + 1);
  }
  out.failedApiRequests = [...groups].map(([key, n]) => (n > 1 ? `${key} (x${n})` : key));
  console.log(`  failed /api requests during ${currentStep}: ${out.failedApiRequests.length ? out.failedApiRequests.join(" | ") : "none"}`);
}

// ── page finders (expressions) ──
const TITLED = (title) => `([...document.querySelectorAll("section .text-base.font-semibold")].find((d) => d.textContent.trim() === ${q(title)})?.closest("section"))`;
const AGENT = TITLED("Praxis Agent Backend");
const AGENT_PRIMARY = `(${AGENT}?.querySelectorAll("select")[0])`;
const AGENT_FALLBACK = `(${AGENT}?.querySelectorAll("select")[1])`;
const AGY_SECTION = TITLED("Antigravity Default Model");
const CLAUDE_SECTION = TITLED("Claude Code Default Model");
const CODEX_SECTION = TITLED("Codex Default Model");
const AGY_DEFAULT = `(${AGY_SECTION}?.querySelector("select"))`;
const CLAUDE_DEFAULT = `(${CLAUDE_SECTION}?.querySelector("select"))`;
const CODEX_DEFAULT = `(${CODEX_SECTION}?.querySelector("select"))`;
const ROLES_CARD = `([...document.querySelectorAll("h3")].find((h) => h.textContent.trim() === "Call-site Roles")?.closest("div.rounded-lg"))`;
const ROLE_MODEL = (role) => `document.querySelector(${q(`select[aria-label="${role} model"]`)})`;
const ROLE_LEVEL = (role) => `document.querySelector(${q(`select[aria-label="${role} thinking level"]`)})`;
const ROLE_ROW = (role) => `(${ROLE_MODEL(role)}?.closest("div.rounded.border"))`;
const LADDER = `document.querySelector('section[aria-label="Model ladder settings"]')`;
const LADDER_GROUP = (n) => `document.querySelector(${q(`[role="group"][aria-label="Position ${n} · complexity ${n}"]`)})`;
const LADDER_FIRST = (n) => `document.querySelector(${q(`select[aria-label="Position ${n} · complexity ${n}: first choice"]`)})`;
const LADDER_FALLBACK = (n) => `document.querySelector(${q(`select[aria-label="Position ${n} · complexity ${n}: fallback"]`)})`;
const SAVE_LADDER = `([...(${LADDER}?.querySelectorAll("button") ?? [])].find((b) => b.textContent.trim() === "Save ladder"))`;
const COUNCIL = `([...document.querySelectorAll("section")].find((s) => s.querySelector("h2")?.textContent.trim() === "Council Models"))`;
const BENCH_TITLED = (title) => `([...document.querySelectorAll("h3")].find((h) => h.textContent.trim() === ${q(title)})?.closest("div.rounded-xl"))`;
const BENCH = BENCH_TITLED("Default Bench");
const PROBLEM_BENCH = BENCH_TITLED("Problem Solver");
const ADD_SEAT = `([...(${BENCH}?.querySelectorAll("select") ?? [])].find((s) => s.options[0] && s.options[0].textContent.trim().startsWith("Add a seat")))`;
const SAVE_IN = (card) => `([...((${card})?.querySelectorAll("button") ?? [])].find((b) => b.textContent.trim() === "Save bench"))`;
const SAVE_BENCH = SAVE_IN(BENCH);
/** A bench card's aggregator block: the div.space-y-2 whose label starts "Aggregator". */
const AGGREGATOR_BLOCK = (card) => `([...((${card})?.querySelectorAll("div.space-y-2") ?? [])].find((d) => (d.firstElementChild?.textContent || "").trim().startsWith("Aggregator")))`;
const AGGREGATOR = (card) => `(${AGGREGATOR_BLOCK(card)}?.querySelector("select"))`;
const NOTES_IN = (scope) => `[...((${scope})?.querySelectorAll("[data-model-catalog]") ?? [])]`;
const AGY_STALE_IN = (scope) => `[...((${scope})?.querySelectorAll('[data-model-catalog="stale"][data-executor="antigravity"]') ?? [])]`;

// ── run ──
async function main() {
  // What was checked: the commit of the checkout the API and next dev load, and each file that differs from it, with
  // the git blob of its bytes when the check started (read-only git: status, hash-object).
  const gitRaw = (...args) => { try { return execFileSync("git", ["-C", NEXUS, ...args], { encoding: "utf8" }); } catch (err) { return `(git ${args[0]} failed: ${err.message.split("\n")[0]})`; } };
  const git = (...args) => gitRaw(...args).trim();
  // Status is read untrimmed and NUL-separated: each entry is "XY path", and a trim would eat the leading space of
  // a " M" entry, shifting its path by one character. With -z a rename lists its new path, then its old one as the
  // next entry, and no path is quoted.
  const status = gitRaw("status", "--porcelain", "-z", "-uall");
  const entries = status.startsWith("(git ") ? null : status.split("\0");
  const uncommitted = entries ? [] : [status];
  // The evidence folder's stills and own files are this run's output, removed at the start and written again: they
  // are left out, since a committed one reads as deleted here and says nothing about the code the run checked.
  const outRel = path.relative(NEXUS, OUT);
  const ownOutput = (file) => path.dirname(file) === outRel && (file.endsWith(".png") || OWN_FILES.has(path.basename(file)));
  for (let i = 0; entries && i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry) continue;
    const xy = entry.slice(0, 2);
    const file = entry.slice(3);
    if (/[RC]/.test(xy)) i += 1;
    if (ownOutput(file)) continue;
    const isFile = fs.existsSync(path.join(NEXUS, file)) && fs.statSync(path.join(NEXUS, file)).isFile();
    uncommitted.push({ status: xy.trim(), file, blob: isFile ? git("hash-object", "--", file) : null });
  }
  report.provenance = { head: git("log", "-1", "--format=%H %s"), uncommitted,
    leftOut: `${outRel}: the stills (*.png) and ${[...OWN_FILES].join(", ")}, which this run writes` };
  console.log(`CHECK_TREE ${report.provenance.head}; uncommitted: ${uncommitted.map((u) => (typeof u === "string" ? u : `${u.status} ${u.file}${u.blob ? ` (blob ${u.blob})` : ""}`)).join(", ") || "none"}`);
  // Stack: the check API first (it owns the temp dir), then next dev, then Chrome.
  const api = start("api", process.execPath, [path.join(here, "antigravity-parity-check-api.cjs")],
    { env: { ...childEnv, ...(process.env.CHECK_SERVER_ROOT ? { CHECK_SERVER_ROOT: path.resolve(process.env.CHECK_SERVER_ROOT) } : {}) } }, /CHECK_READY (\{.*\})\n/);
  fixture = JSON.parse((await bounded(api.ready, 120_000, "the check API start"))[1]);
  console.log(`CHECK_API ${fixture.api} (db/server from ${fixture.serverRoot}); stand-in Praxis ${fixture.praxis}; ${fixture.unmounted.length} router(s) not mounted${fixture.unmounted.length ? `: ${fixture.unmounted.map((u) => `${u.label} (${u.error})`).join("; ")}` : ""}`);
  console.log(`CHECK_ENV children run without ${droppedEnvCount} variable(s) whose names contain KEY, TOKEN, SECRET, PASSWORD or CREDENTIAL; child output in ${logsDir}`);

  const devHome = path.join(fixture.dir, "home");
  fs.mkdirSync(devHome, { recursive: true });
  const devPort = await freePort();
  devStarted = true;
  const dev = start("next-dev", process.execPath, [NEXT_BIN, "dev", "--webpack", "-p", String(devPort)], {
    cwd: DASHBOARD,
    env: {
      ...childEnv, HOME: devHome, NEXT_TELEMETRY_DISABLED: "1", NEXT_DIST_DIR: distDir, NEXUS_API_URL: fixture.api, NEXT_PUBLIC_API_URL: fixture.api,
      NEXUS_DB_PATH: fixture.dbPath, PRAXIS_URL: fixture.praxis, PRAXIS_LLM_CALLS_DB: path.join(fixture.dir, "no-llm-calls.sqlite"),
    },
  }, /\bReady in\b/);
  await bounded(dev.ready, 180_000, "the next dev start");
  const BASE = `http://localhost:${devPort}`;
  console.log(`CHECK_BASE ${BASE} (dashboard ${DASHBOARD}, dist dir ${distDir})`);

  const closedPort = await freePort();
  const apiHost = new URL(fixture.api).host;
  const rules = [`MAP localhost:4000 ${apiHost}`, `MAP 127.0.0.1:4000 ${apiHost}`,
    ...["localhost", "127.0.0.1"].flatMap((h) => [`MAP ${h}:54322 127.0.0.1:${closedPort}`, `MAP ${h}:3000 127.0.0.1:${closedPort}`])].join(", ");
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-agy-parity-chrome-"));
  const chrome = start("chrome", CHROME, [
    `--host-resolver-rules=${rules}`, "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
    "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--hide-scrollbars", "--disable-web-security",
    "--autoplay-policy=user-gesture-required", "about:blank"], { env: childEnv }, /DevTools listening on (ws:\/\/\S+)/);
  const browserWs = new URL((await bounded(chrome.ready, 60_000, "the Chrome start"))[1]);
  const target = await (await fetch(`http://${browserWs.host}/json/new?about:blank`, { method: "PUT" })).json();
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    for (const fn of [...listeners]) fn(m);
  };
  for (const domain of ["Page", "Runtime", "Network", "Log"]) await send(`${domain}.enable`);
  await send("Page.addScriptToEvaluateOnNewDocument", { source: PAGE_HELPERS });
  await send("Fetch.enable", { patterns: ["*://localhost:4000/*", "*://127.0.0.1:4000/*", "*://*:54322/*", "*://*:3000/*"].map((urlPattern) => ({ urlPattern, requestStage: "Request" })) });
  Object.assign(report, { base: BASE, dashboard: DASHBOARD, serverRoot: fixture.serverRoot, registrySource: fixture.registrySource, viewports: VIEWPORTS, droppedSecretNamedVariables: droppedEnvCount, unmountedRouters: fixture.unmounted });

  // What the pickers must offer: agy display names from the registry copy the check API serves.
  const registry = JSON.parse(fs.readFileSync(fixture.registryPath, "utf8"));
  const agyModels = registry.executors?.antigravity?.models || [];
  const AGY_NAMES = new Set(agyModels.flatMap((m) => (m.displayByEffort && Object.keys(m.displayByEffort).length ? Object.values(m.displayByEffort) : [m.label || m.id])));
  const neon = agyModels.find((m) => m.id === "gemini-4-neon");
  const AGY_KEY = "cli:antigravity/gemini-4-neon";
  const SEAT_LABEL = `Antigravity · ${neon?.label || "gemini-4-neon"}`;
  const MEDIUM = "Gemini 4 Neon (Medium)";
  const HIGH = "Gemini 4 Neon (High)";
  const OPUS_HIGH = "Claude Opus 5.5 (High)";
  // "auto" behind an Antigravity first choice runs the newest version of the model the position starts on (Praxis
  // src/routing/ladder-settings.ts automaticLadderFallback and currentStartingModel). Position 4 starts on Opus 5.5,
  // so it is the newest Opus the registry copy's Claude Code list names (Opus 5.5 today), shown by its registry label.
  const opusVersion = (id) => (/^claude-opus-(\d+(?:-\d+)?)$/.exec(id)?.[1].split("-").map(Number)) ?? null;
  const newerVersion = (x, y) => { for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0); return false; };
  const newestOpus = (registry.executors?.["claude-code"]?.models || []).filter((m) => m.listed !== false && opusVersion(m.id))
    .reduce((best, m) => (!best || newerVersion(opusVersion(m.id), opusVersion(best.id)) ? m : best), null);
  const AUTO_BEHIND_AGY_AT_4 = `Automatic · ${newestOpus?.label || newestOpus?.id || "claude-opus-5-5"}`;
  const REFRESH_COMMAND = "curl -X POST http://127.0.0.1:54322/api/models/available/refresh";
  // The stand-in Praxis's best-free seat, and the rest of the dashboard's warning for a bench that aggregates with it.
  const BEST_FREE = fixture.bestFreeSeat;
  const FREE_AGGREGATOR_TAIL = "cannot write the verdict: Praxis takes only a subscription CLI seat as the aggregator, and refuses to save this bench until you pick one above.";
  // Where Default runs an agy model (the chat settings thinking note).
  const DEFAULT_LEVEL_SENTENCE = "Default runs the model at Medium, or the nearest lower level it lists, or else its lowest level.";
  const TASK = fixture.taskId;
  report.expected = { agyDisplayNames: [...AGY_NAMES], ladderKey: AGY_KEY, seatLabel: SEAT_LABEL, bestFreeSeat: BEST_FREE };
  need(!!BEST_FREE?.id && !!BEST_FREE.label, "the stand-in Praxis names its best-free seat", JSON.stringify(BEST_FREE ?? null));
  for (const name of [MEDIUM, HIGH, OPUS_HIGH]) need(AGY_NAMES.has(name), `the registry copy lists the agy display name ${name}`);

  // Warm-up at desktop: compile every route once so first-compile reloads do not land in a step.
  currentStep = "warm-up";
  await send("Emulation.setDeviceMetricsOverride", { width: VIEWPORTS[0].width, height: VIEWPORTS[0].height, deviceScaleFactor: VIEWPORTS[0].scale, mobile: false });
  for (const route of ["/model-control", `/task/${TASK}`, "/inbox", "/", "/ops"]) {
    await navigate(`${BASE}${route}`, COMPILE_LIMIT);
    console.log(`  warmed ${route}`);
  }

  // The values each viewport starts from, read once before any step writes.
  const initial = {
    agent: await apiCall("GET", "/api/model-control/agent-backend"),
    agyDefault: (await apiCall("GET", "/api/model-control/antigravity-default")).model,
    role: (await apiCall("GET", "/api/model-control/roles")).roles.find((r) => r.role === "morning.rank"),
    chat: await apiCall("GET", "/api/model-control/chat-config"),
  };
  need(!!initial.role, "the fresh database has the morning.rank role");
  report.initial = initial;

  for (const vp of VIEWPORTS) {
    currentVp = vp;
    currentStep = `reset-${vp.name}`;
    await apiCall("PUT", "/api/model-control/agent-backend", { backend: initial.agent.backend, fallbacks: initial.agent.fallbacks });
    await apiCall("PUT", "/api/model-control/antigravity-default", { model: initial.agyDefault });
    await apiCall("PUT", `/api/model-control/roles/${encodeURIComponent("morning.rank")}`, { assignment: initial.role.assignment, description: initial.role.description, is_active: true });
    await apiCall("PUT", "/api/model-control/chat-config", {
      backend: initial.chat.backend, thinkingLevel: initial.chat.thinkingLevel,
      claudeModel: initial.chat.claudeModel ?? "", codexModel: initial.chat.codexModel ?? "", antigravityModel: initial.chat.antigravityModel ?? "",
    });
    await apiCall("PATCH", `/api/tasks/${TASK}`, { default_executor: null, default_model: null, dispatch_instructions: null });
    await call(fixture.praxis, "POST", "/__reset");
    await apiCall("POST", "/__check/registry/fresh");
    console.log(`RESET ${vp.name}: agent backend, Antigravity default, morning.rank, chat config, task dispatch defaults, stand-in Praxis state and a fresh registry`);
    await send("Emulation.setDeviceMetricsOverride", { width: vp.width, height: vp.height, deviceScaleFactor: vp.scale, mobile: vp.mobile });
    await send("Emulation.setTouchEmulationEnabled", { enabled: vp.mobile, maxTouchPoints: vp.mobile ? 5 : 1 });
    const L = (s) => `${vp.name} ${s}`;
    const MC = `${BASE}/model-control`;

    await step(vp, "A1", "Praxis Agent Backend: Antigravity as primary, then as fallback", async (out) => {
      await navigate(MC);
      need(await until(`${AGENT_PRIMARY} && !${AGENT_PRIMARY}.disabled && ${AGENT_PRIMARY}.value === ${q(initial.agent.backend)}`), L("A1: the agent backend pickers are ready"), JSON.stringify(await selectState(AGENT_PRIMARY)));
      const primaryOptions = await options(AGENT_PRIMARY);
      check(primaryOptions?.some((o) => o.value === "antigravity"), L("A1: the primary picker offers antigravity"), JSON.stringify(primaryOptions?.map((o) => o.value)));
      let since = mark();
      need((await setSelect(AGENT_PRIMARY, "antigravity"))?.ok, L("A1: the primary picker takes antigravity"));
      const put1 = await waitFor("PUT", "/api/model-control/agent-backend", "PUT agent-backend (antigravity)", since);
      out.primaryPut = { status: put1.status, body: bodyOf(put1) };
      check(put1.status === 200 && isDeepStrictEqual(bodyOf(put1), { backend: "antigravity", fallbacks: [] }), L("A1: an Antigravity primary saves with no fallback"), `${put1.status} ${put1.postData}`);
      check(await until(`(() => { const s = ${AGENT_FALLBACK}; return !!s && s.disabled && s.value === "" && s.options[0].textContent.trim() === "None"; })()`),
        L("A1: the fallback picker shows None and is disabled under an Antigravity primary"), JSON.stringify(await options(AGENT_FALLBACK)));
      await still(vp, "A1", "primary-antigravity", AGENT);
      await reload();
      check(await until(`${AGENT_PRIMARY}?.value === "antigravity" && ${AGENT_FALLBACK}?.disabled === true`), L("A1: after a reload the primary is still antigravity"), JSON.stringify(await selectState(AGENT_PRIMARY)));
      need(await until(`!${AGENT_PRIMARY}.disabled`), L("A1: the primary picker is enabled again"));
      since = mark();
      need((await setSelect(AGENT_PRIMARY, "codex"))?.ok, L("A1: the primary picker takes codex"));
      const put2 = await waitFor("PUT", "/api/model-control/agent-backend", "PUT agent-backend (codex)", since);
      check(put2.status === 200 && isDeepStrictEqual(bodyOf(put2), { backend: "codex", fallbacks: ["claude-code", "gemini"] }), L("A1: a Codex primary saves its default chain"), `${put2.status} ${put2.postData}`);
      need(await until(`(() => { const s = ${AGENT_FALLBACK}; return !!s && !s.disabled && [...s.options].some((o) => o.value === "antigravity"); })()`),
        L("A1: under a Codex primary the fallback picker offers antigravity"), JSON.stringify(await options(AGENT_FALLBACK)));
      since = mark();
      need((await setSelect(AGENT_FALLBACK, "antigravity"))?.ok, L("A1: the fallback picker takes antigravity"));
      const put3 = await waitFor("PUT", "/api/model-control/agent-backend", "PUT agent-backend (fallback antigravity)", since);
      out.fallbackPut = { status: put3.status, body: bodyOf(put3) };
      check(put3.status === 200 && isDeepStrictEqual(bodyOf(put3), { backend: "codex", fallbacks: ["antigravity", "claude-code", "gemini"] }), L("A1: Antigravity saves first in the fallback chain"), `${put3.status} ${put3.postData}`);
      need(await until(`!${AGENT_PRIMARY}.disabled && ${AGENT_FALLBACK}.value === "antigravity"`), L("A1: the pickers show the saved chain"));
      await still(vp, "A1", "fallback-antigravity", AGENT);
      await reload();
      check(await until(`${AGENT_PRIMARY}?.value === "codex" && ${AGENT_FALLBACK}?.value === "antigravity"`), L("A1: after a reload primary codex with fallback antigravity is kept"),
        JSON.stringify({ primary: await selectState(AGENT_PRIMARY), fallback: await selectState(AGENT_FALLBACK) }));
    });

    await step(vp, "A2", "Antigravity Default Model picker", async (out) => {
      await navigate(MC);
      need(await until(`${AGY_DEFAULT} && !${AGY_DEFAULT}.disabled && ${AGY_DEFAULT}.options.length > 1`), L("A2: the Antigravity default picker lists models"));
      const listed = ((await options(AGY_DEFAULT)) || []).filter((o) => o.value !== "");
      out.options = listed.map((o) => o.value);
      const stray = listed.filter((o) => !AGY_NAMES.has(o.value));
      check(stray.length === 0, L("A2: every Antigravity default option is an agy display name"), stray.length ? `not display names: ${stray.map((o) => o.value).join(", ")}` : `${listed.length} options`);
      need(listed.some((o) => o.value === MEDIUM), L(`A2: the picker offers ${MEDIUM}`));
      const since = mark();
      need((await setSelect(AGY_DEFAULT, MEDIUM))?.ok, L(`A2: the picker takes ${MEDIUM}`));
      const put = await waitFor("PUT", "/api/model-control/antigravity-default", "PUT antigravity-default", since);
      check(put.status === 200 && isDeepStrictEqual(bodyOf(put), { model: MEDIUM }), L("A2: the chosen display name is saved"), `${put.status} ${put.postData}`);
      const claude = (await options(CLAUDE_DEFAULT)) || [];
      const codex = (await options(CODEX_DEFAULT)) || [];
      check(claude.some((o) => o.value === "claude-opus-5-5"), L("A2: the Claude Code default picker still offers claude-opus-5-5"), `${claude.length} options`);
      check(codex.some((o) => o.value === "gpt-6.2-sol"), L("A2: the Codex default picker still offers gpt-6.2-sol"), `${codex.length} options`);
      need(await until(`!${AGY_DEFAULT}.disabled && ${AGY_DEFAULT}.value === ${q(MEDIUM)}`), L("A2: the picker shows the saved model"));
      // Each card's icon sits in a flex row beside its text; a long text squeezed it to a dot until it was kept from shrinking.
      const iconCards = ["Praxis Chat Backend", "Praxis Agent Backend", "Claude Code Default Model", "Codex Default Model", "Antigravity Default Model", "Per-Model Thinking Level", "Global Local Only"];
      await needStyled(L("A2: the stylesheet applies when the card icons are measured"));
      const icons = await evalJs(`${JSON.stringify(iconCards)}.map((title) => {
        const head = [...document.querySelectorAll(".text-base.font-semibold")].find((d) => d.textContent.trim() === title);
        const r = head?.closest(".flex.items-center")?.querySelector("svg")?.getBoundingClientRect();
        return { title, width: r ? Math.round(r.width * 10) / 10 : null, height: r ? Math.round(r.height * 10) / 10 : null }; })`);
      out.cardIcons = icons;
      check(Array.isArray(icons) && icons.every((i) => i.width === 22 && i.height === 22), L("A2: every Model Control card icon keeps its 22 px size"), JSON.stringify(icons));
      await still(vp, "A2", "antigravity-default-model", AGY_SECTION);
      await reload();
      check(await until(`${AGY_DEFAULT}?.value === ${q(MEDIUM)}`), L("A2: after a reload the Antigravity default is kept"), JSON.stringify(await selectState(AGY_DEFAULT)));
    });

    await step(vp, "A3", "Call-site Roles: morning.rank on Antigravity with a thinking level", async (out) => {
      await navigate(MC);
      const role = "morning.rank";
      need(await until(`${ROLE_MODEL(role)} && !${ROLE_MODEL(role)}.disabled && [...${ROLE_MODEL(role)}.options].some((o) => o.value === ${q(AGY_KEY)})`), L(`A3: the ${role} picker offers ${AGY_KEY}`),
        JSON.stringify((await options(ROLE_MODEL(role)))?.filter((o) => o.value.startsWith("cli:")).map((o) => o.value)));
      const offered = (await options(ROLE_MODEL(role))).find((o) => o.value === AGY_KEY);
      check(offered.group === "Subscription CLIs", L("A3: the Antigravity model sits in the Subscription CLIs group"), `group ${offered.group}, label ${offered.text}`);
      let since = mark();
      need((await setSelect(ROLE_MODEL(role), AGY_KEY))?.ok, L(`A3: the ${role} picker takes ${AGY_KEY}`));
      const put1 = await waitFor("PUT", `/api/model-control/roles/${role}`, `PUT roles/${role} (model)`, since);
      check(put1.status === 200 && carries(bodyOf(put1), { assignment: AGY_KEY, is_active: true }), L("A3: the role saves the Antigravity model"), `${put1.status} ${put1.postData}`);
      need(await until(`${ROLE_LEVEL(role)} && !${ROLE_LEVEL(role)}.disabled && !${ROLE_MODEL(role)}.disabled && ${ROLE_MODEL(role)}.value === ${q(AGY_KEY)}`), L("A3: a thinking-level picker appears for the Antigravity model"));
      const levels = ((await options(ROLE_LEVEL(role))) || []).map((o) => o.value);
      out.levels = levels;
      check(isDeepStrictEqual([...levels].filter(Boolean).sort(), [...(neon?.efforts || [])].sort()), L("A3: the levels offered are the ones agy lists for gemini-4-neon"), JSON.stringify(levels));
      since = mark();
      need((await setSelect(ROLE_LEVEL(role), "high"))?.ok, L("A3: the level picker takes high"));
      const put2 = await waitFor("PUT", `/api/model-control/roles/${role}`, `PUT roles/${role} (level)`, since);
      check(put2.status === 200 && carries(bodyOf(put2), { assignment: `${AGY_KEY}@high`, is_active: true }), L("A3: the role saves the model with @high"), `${put2.status} ${put2.postData}`);
      const resolvedLine = "CLI lane · antigravity · gemini-4-neon · high thinking";
      check(await until(`(${ROLE_ROW(role)}?.querySelector("[data-role-resolved]")?.textContent || "").includes(${q(resolvedLine)}) && !${ROLE_MODEL(role)}.disabled`),
        L("A3: the role resolves to the Antigravity CLI lane at high"), await text(`${ROLE_ROW(role)}?.querySelector("[data-role-resolved]")`));
      // The picker's saves send only the assignment; the role keeps the description the fresh database gave it.
      const kept = (await apiCall("GET", "/api/model-control/roles")).roles.find((r) => r.role === role);
      check(!!initial.role.description && kept?.description === initial.role.description && (await text(ROLE_ROW(role)) || "").includes(initial.role.description),
        L(`A3: the role keeps its description "${initial.role.description}" through both saves`), JSON.stringify({ saved: kept?.description ?? null, row: await text(ROLE_ROW(role)) }));
      // With both selects showing: nothing sticks out past the row and the role name is drawn whole (on a phone the
      // selects wrap below the name; before ea9fba13 the level select left the name 0px wide there).
      await needStyled(L("A3: the stylesheet applies when the role row is measured"));
      out.roleRow = await rowFit(ROLE_ROW(role), `row.querySelector("[data-role-name] > div")`);
      check(!!out.roleRow && out.roleRow.outside.length === 0, L("A3: the role row's name, resolved line and both selects lie inside the row"), JSON.stringify(out.roleRow));
      check(!!out.roleRow?.name && out.roleRow.name.text === role && out.roleRow.name.width > 0 && out.roleRow.name.fits,
        L(`A3: the role name ${role} is drawn whole next to its selects`), JSON.stringify(out.roleRow?.name));
      // The resolved line carries the lane and the description; it wraps on a phone rather than ending in an ellipsis.
      out.resolvedLine = (await rowFit(ROLE_ROW(role), `row.querySelector("[data-role-resolved]")`))?.name ?? null;
      check(!!out.resolvedLine && out.resolvedLine.fits && out.resolvedLine.text.includes(resolvedLine) && out.resolvedLine.text.includes(initial.role.description),
        L("A3: the resolved line and the description are drawn whole, not cut off"), JSON.stringify(out.resolvedLine));
      await still(vp, "A3", "role-morning-rank", ROLE_ROW(role));
      await reload();
      check(await until(`${ROLE_MODEL(role)}?.value === ${q(AGY_KEY)} && ${ROLE_LEVEL(role)}?.value === "high" && (${ROLE_ROW(role)}?.querySelector("[data-role-resolved]")?.textContent || "").includes(${q(resolvedLine)})`),
        L("A3: after a reload the role reopens on the Antigravity model at high"), JSON.stringify({ model: await selectState(ROLE_MODEL(role)), level: await selectState(ROLE_LEVEL(role)) }));
    });

    await step(vp, "A4", "Model ladder: position 4 first choice on Antigravity", async (out) => {
      await navigate(MC);
      need(await until(`${LADDER_FIRST(4)} && [...${LADDER_FIRST(4)}.options].some((o) => o.value === ${q(AGY_KEY)})`), L(`A4: position 4 offers ${AGY_KEY}`),
        JSON.stringify((await options(LADDER_FIRST(4)))?.map((o) => o.value)));
      const ladderOptions = await options(LADDER_FIRST(4));
      const agyOffered = ladderOptions.filter((o) => o.value.startsWith("cli:antigravity/"));
      out.antigravityOptions = agyOffered.map((o) => `${o.value} (${o.group})`);
      check(agyOffered.length > 0 && agyOffered.every((o) => o.group === "Antigravity"), L("A4: the Antigravity models sit in the Antigravity group"), out.antigravityOptions.join(", "));
      check(ladderOptions.some((o) => o.group === "Claude Code") && ladderOptions.some((o) => o.group === "Codex"), L("A4: Claude Code and Codex groups are still offered"));
      // The stack starts each viewport with no ladder saved, so Praxis marks every position as on its starting assignment.
      const STARTING_MARKED = `[${[1, 2, 3, 4, 5].map((n) => `(${LADDER_GROUP(n)}?.textContent || "").includes("starting assignment") ? ${n} : null`).join(", ")}].filter((n) => n !== null)`;
      out.startingBeforeSave = await evalJs(STARTING_MARKED);
      check(isDeepStrictEqual(out.startingBeforeSave, [1, 2, 3, 4, 5]), L("A4: with no ladder saved, every position says it runs its starting assignment"), JSON.stringify(out.startingBeforeSave));
      need((await setSelect(LADDER_FIRST(4), AGY_KEY))?.ok, L(`A4: position 4 takes ${AGY_KEY}`));
      check(await until(`${LADDER_FALLBACK(4)}?.value === "auto" && ${LADDER_FALLBACK(4)}.options[0]?.textContent.trim() === ${q(AUTO_BEHIND_AGY_AT_4)}`),
        L(`A4: behind the Antigravity first choice the fallback stays Automatic, which runs the newest version of the model the position starts on (${AUTO_BEHIND_AGY_AT_4})`),
        JSON.stringify({ fallback: await selectState(LADDER_FALLBACK(4)), automatic: await text(`${LADDER_FALLBACK(4)}?.options[0]`) }));
      out.automaticFallbackLabel = await text(`${LADDER_FALLBACK(4)}?.options[0]`);
      const since = mark();
      const fakeMark = await fakeSeq();
      need((await click(SAVE_LADDER)) === "clicked", L("A4: Save ladder is pressed"));
      const put = await waitFor("PUT", "/api/praxis/models/ladder-settings", "PUT ladder-settings", since);
      const body = bodyOf(put);
      out.ladderPut = { status: put.status, position4: body?.positions?.["4"] };
      check(put.status === 200 && carries(body?.positions?.["4"], { model: AGY_KEY, fallback: "auto" }) && Object.keys(body?.positions || {}).length === 5,
        L("A4: the save sends every position with position 4 on Antigravity"), `${put.status} ${put.postData}`);
      const relayed = (await fakeEntries(fakeMark)).filter((e) => e.method === "PUT" && e.path === "/api/models/ladder-settings");
      check(relayed.length === 1 && carries(relayed[0].body?.positions?.["4"], { model: AGY_KEY }), L("A4: the relay hands the save to Praxis"), JSON.stringify(relayed.map((e) => e.body?.positions?.["4"])));
      check(await until(`(${LADDER}?.querySelector('[role="status"]')?.textContent || "").trim() === "Ladder saved"`), L("A4: the ladder says it saved"));
      await still(vp, "A4", "ladder-position-4", LADDER_GROUP(4));
      await reload();
      check(await until(`${LADDER_FIRST(4)}?.value === ${q(AGY_KEY)} && (${LADDER_GROUP(4)}?.textContent || "").includes("Thinks at high")`),
        L("A4: after a reload position 4 runs gemini-4-neon and thinks at high"), await text(LADDER_GROUP(4)));
      out.startingAfterSave = await evalJs(STARTING_MARKED);
      check(Array.isArray(out.startingAfterSave) && out.startingAfterSave.length === 0,
        L("A4: after the save no position says starting assignment (a save writes all five)"), JSON.stringify(out.startingAfterSave));
    });

    await step(vp, "A5", "Council Models: an Antigravity seat on the default bench, and Antigravity as an aggregator", async (out) => {
      await navigate(MC);
      need(await until(`${ADD_SEAT} && [...${ADD_SEAT}.options].some((o) => o.value === ${q(AGY_KEY)})`), L(`A5: the add-seat picker offers ${AGY_KEY}`),
        JSON.stringify((await options(ADD_SEAT))?.map((o) => o.value)));
      const seatOptions = await options(ADD_SEAT);
      const seat = seatOptions.find((o) => o.value === AGY_KEY);
      out.seatOption = seat;
      check(seat.group === "Subscription CLI" && seat.text === SEAT_LABEL, L("A5: the seat is offered as a subscription CLI seat"), `${seat.group}: ${seat.text}`);
      const freeSeat = seatOptions.find((o) => o.value === BEST_FREE.id);
      check(freeSeat?.group === "OpenRouter (free)" && freeSeat.text === BEST_FREE.label, L("A5: the best-free seat is still offered as a reference seat"), JSON.stringify(freeSeat ?? null));
      // The aggregator writes the verdict, and Praxis takes only a subscription CLI seat there.
      const aggregatorOptions = (await options(AGGREGATOR(BENCH))) || [];
      out.aggregatorOptions = aggregatorOptions.map((o) => `${o.value} = ${o.text}`);
      check(aggregatorOptions.some((o) => o.value === AGY_KEY && o.text === `${SEAT_LABEL} (subscription)`), L("A5: the aggregator menu offers the Antigravity seat as a subscription seat"), out.aggregatorOptions.join(" | "));
      check(aggregatorOptions.length > 0 && aggregatorOptions.every((o) => o.value.startsWith("cli:") && o.text.endsWith(" (subscription)")),
        L("A5: the aggregator menu offers only subscription CLI seats, not the best-free seat"), out.aggregatorOptions.join(" | "));
      need((await setSelect(ADD_SEAT, AGY_KEY))?.ok, L("A5: the add-seat picker takes the Antigravity seat"));
      const chip = `${BENCH}?.querySelector(${q(`[aria-label="Remove ${SEAT_LABEL}"]`)})`;
      need(await until(`!!${chip} && !${SAVE_BENCH}.disabled`), L("A5: the Antigravity seat joins the bench as a chip"));
      const since = mark();
      const fakeMark = await fakeSeq();
      need((await click(SAVE_BENCH)) === "clicked", L("A5: Save bench is pressed"));
      const post = await waitFor("POST", "/api/praxis/council/benches/council-default", "POST council bench", since);
      out.benchPost = { status: post.status, body: bodyOf(post) };
      check(post.status === 200 && bodyOf(post)?.references?.includes(AGY_KEY), L("A5: the bench saves with the Antigravity seat"), `${post.status} ${post.postData}`);
      const relayed = (await fakeEntries(fakeMark)).filter((e) => e.method === "POST" && e.path === "/api/council/benches/council-default");
      check(relayed.length === 1 && relayed[0].body?.references?.includes(AGY_KEY), L("A5: the relay hands the bench to Praxis"), JSON.stringify(relayed.map((e) => e.body)));
      check(await until(`${SAVE_BENCH}?.disabled === true && !!${chip}`), L("A5: the bench shows no unsaved change after the save"));
      await still(vp, "A5", "bench-antigravity-seat", `(${chip}?.closest("div.space-y-2"))`);
      await reload();
      check(await until(`!!${chip}`), L("A5: after a reload the Antigravity seat is still on the bench"), await text(BENCH));

      // The stand-in's council-problem bench was saved with the best-free aggregator: named, then fixed with Antigravity.
      const warning = `(${PROBLEM_BENCH}?.querySelector("[data-free-aggregator]"))`;
      need(await until(`!!${warning}`), L("A5: the bench saved with the best-free aggregator shows the free-aggregator warning"), await text(PROBLEM_BENCH));
      out.freeAggregatorWarning = await text(warning);
      check(out.freeAggregatorWarning === `${BEST_FREE.label} ${FREE_AGGREGATOR_TAIL}`, L("A5: the warning names the seat, why it cannot write the verdict, and the fix"), out.freeAggregatorWarning);
      const pickedAggregator = (card) => evalJs(`(() => { const s = ${AGGREGATOR(card)}; if (!s) return null; const o = s.options[s.selectedIndex];
        return { value: s.value, text: o ? o.textContent.trim() : null, options: [...s.options].map((x) => x.value) }; })()`);
      out.problemAggregatorBefore = await pickedAggregator(PROBLEM_BENCH);
      check(out.problemAggregatorBefore?.value === BEST_FREE.id && out.problemAggregatorBefore.text === BEST_FREE.label && out.problemAggregatorBefore.options.includes(AGY_KEY),
        L("A5: the saved best-free aggregator shows as its own option beside the subscription seats"), JSON.stringify(out.problemAggregatorBefore));
      await still(vp, "A5", "free-aggregator-warning", AGGREGATOR_BLOCK(PROBLEM_BENCH));
      need((await setSelect(AGGREGATOR(PROBLEM_BENCH), AGY_KEY))?.ok, L("A5: the aggregator menu takes the Antigravity seat"));
      need(await until(`!${warning} && ${AGGREGATOR(PROBLEM_BENCH)}?.value === ${q(AGY_KEY)} && !${SAVE_IN(PROBLEM_BENCH)}?.disabled`),
        L("A5: with the Antigravity seat aggregating the warning is gone and the bench can be saved"), JSON.stringify(await pickedAggregator(PROBLEM_BENCH)));
      const sinceProblem = mark();
      const fakeMarkProblem = await fakeSeq();
      need((await click(SAVE_IN(PROBLEM_BENCH))) === "clicked", L("A5: Save bench is pressed on the Problem Solver bench"));
      const postProblem = await waitFor("POST", "/api/praxis/council/benches/council-problem", "POST council bench (council-problem)", sinceProblem);
      out.problemBenchPost = { status: postProblem.status, body: bodyOf(postProblem) };
      check(postProblem.status === 200 && bodyOf(postProblem)?.aggregator === AGY_KEY, L("A5: the bench saves with the Antigravity seat as its aggregator"), `${postProblem.status} ${postProblem.postData}`);
      const relayedProblem = (await fakeEntries(fakeMarkProblem)).filter((e) => e.method === "POST" && e.path === "/api/council/benches/council-problem");
      check(relayedProblem.length === 1 && relayedProblem[0].body?.aggregator === AGY_KEY, L("A5: the relay hands the Antigravity aggregator to Praxis"), JSON.stringify(relayedProblem.map((e) => e.body)));
      check(await until(`${SAVE_IN(PROBLEM_BENCH)}?.disabled === true && ${AGGREGATOR(PROBLEM_BENCH)}?.value === ${q(AGY_KEY)} && !${warning}`), L("A5: the Problem Solver bench shows no unsaved change after the save"));
      await still(vp, "A5", "aggregator-antigravity", AGGREGATOR_BLOCK(PROBLEM_BENCH));
      await reload();
      check(await until(`${AGGREGATOR(PROBLEM_BENCH)}?.value === ${q(AGY_KEY)} && !${warning}`), L("A5: after a reload the Antigravity seat still aggregates the Problem Solver bench"),
        JSON.stringify(await pickedAggregator(PROBLEM_BENCH)));
    });

    await step(vp, "A6", "Model status and usage: the Antigravity card and the quota gap", async (out) => {
      await navigate(MC);
      const card = `document.querySelector("[data-antigravity-status]")`;
      const row = `document.querySelector('li[data-antigravity-model="gemini-4-neon"]')`;
      need(await until(`!!${card} && !!${row}`), L("A6: model status shows the Antigravity card with the ladder's agy model"), await text(card));
      const rowText = await text(row);
      out.statusRow = rowText;
      // The stand-in's agy quota state: the last `agy usage --json` read failed and no reading is current, so Praxis's
      // evaluateAntigravityQuota (src/usage/provider-meters.ts) admits runs with this note on the model's row
      // (stand-in-fidelity/compare.mjs shows the stand-in serving Praxis's row field for field).
      const quotaNote = "Last quota check unavailable. No current quota meter reported for gemini-4-neon";
      check(rowText.includes(neon?.label || "Gemini 4 Neon") && rowText.includes("position 4") && rowText.includes("quota not fully read")
        && rowText.includes(`${quotaNote}. Runs are still admitted.`) && rowText.includes("run that command in a terminal"),
        L("A6: the agy model row names the model, its position, that its quota was not fully read and what to run"), rowText);
      // A browser may end a line after any hyphen, in a model id ("gemini-4-" then "neon") or in a command
      // ("agy usage --" then "json"). Each place `scope` (the row unless named) draws the given words is measured: the
      // lines its boxes span.
      const linesPerPlace = (words, scope = row) => evalJs(`(() => {
        const words = ${q(words)}, lines = [];
        const walker = document.createTreeWalker(${scope}, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          for (let at = node.data.indexOf(words); at >= 0; at = node.data.indexOf(words, at + 1)) {
            const range = document.createRange();
            range.setStart(node, at);
            range.setEnd(node, at + words.length);
            lines.push(new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size);
          }
        }
        return lines;
      })()`);
      await needStyled(L("A6: the stylesheet applies when the row's lines are counted"));
      // The row names the model by id twice, beside its name and in Praxis's note.
      const idLines = await linesPerPlace("gemini-4-neon");
      out.modelIdLines = idLines;
      check(idLines?.length === 2 && idLines.every((n) => n === 1), L("A6: the agy model's id is drawn on one line in both places the row names it"),
        `lines per place: ${JSON.stringify(idLines)}`);
      // The note names the command to run in a terminal once.
      const commandLines = await linesPerPlace("agy usage --json");
      out.commandLines = commandLines;
      check(commandLines?.length === 1 && commandLines[0] === 1, L("A6: the command the row says to run is drawn on one line"),
        `lines per place: ${JSON.stringify(commandLines)}`);
      await still(vp, "A6", "model-status-antigravity", card);
      const gap = `document.querySelector("[data-quota-gap]")`;
      need(await until(`!!${gap}`), L("A6: the usage panel shows the Antigravity quota note"));
      const gapState = await attr(gap, "data-quota-gap");
      const headline = await text(`${gap}?.querySelector("p")`);
      out.quotaGap = { state: gapState, headline };
      check(gapState === "unavailable" && headline?.startsWith("Antigravity quota unavailable: the last agy usage --json check failed"), L("A6: the quota note says the last agy usage check failed"), `${gapState}: ${headline}`);
      // The note names the command twice (the headline and the step to take) and the time of the last check once. A
      // line may also end at the space before the time's AM or PM ("10:40" then "PM").
      await needStyled(L("A6: the stylesheet applies when the quota note's lines are counted"));
      const noteCommandLines = await linesPerPlace("agy usage --json", gap);
      out.quotaNoteCommandLines = noteCommandLines;
      check(noteCommandLines?.length === 2 && noteCommandLines.every((n) => n === 1), L("A6: the quota note draws the command on one line in both places it names it"),
        `lines per place: ${JSON.stringify(noteCommandLines)}`);
      // The time as the page has it, which linesPerPlace looks for: text() turns every space into a plain one, and a
      // time can be written with a no-break space before its AM or PM.
      const checkedAt = await evalJs(`(() => { const p = ${gap}?.querySelector("p");
        const m = p ? p.textContent.match(/\\(([A-Z][a-z]{2}\\s\\d{1,2},\\s\\d{1,2}:\\d{2}\\s[AP]M)\\)/) : null; return m ? m[1] : null; })()`);
      const timeLines = checkedAt ? await linesPerPlace(checkedAt, gap) : null;
      out.quotaNoteTime = { checkedAt, lines: timeLines };
      check(timeLines?.length === 1 && timeLines[0] === 1, L("A6: the quota note draws the time of the last check on one line"),
        `${checkedAt ?? "no time in the headline"}: lines per place ${JSON.stringify(timeLines)}`);
      await still(vp, "A6", "usage-antigravity-quota", gap);
    });

    await step(vp, "A7", "Stale Antigravity model list: one note per card, none when fresh", async (out) => {
      const cards = { "Antigravity Default Model section": AGY_SECTION, "Call-site Roles card": ROLES_CARD, "Model ladder": LADDER, "Council Models section": COUNCIL };
      const others = { "Claude Code Default Model section": CLAUDE_SECTION, "Codex Default Model section": CODEX_SECTION };
      const ready = `${AGY_DEFAULT}?.options.length > 1 && !!${ROLE_MODEL("morning.rank")} && !!${LADDER_FIRST(4)} && !!${BENCH}`;
      const count = async (scope) => evalJs(`(${NOTES_IN(scope)}).length`);
      const assertNone = async (when) => {
        for (const [label, scope] of Object.entries({ ...cards, ...others })) {
          const n = await count(scope);
          check(n === 0, L(`A7: ${when}, the ${label} shows no model-list note`), `${n} note(s)`);
        }
      };
      await navigate(MC);
      need(await until(ready), L("A7: the pickers have loaded (fresh list)"));
      await painted();
      await assertNone("with a fresh list");
      const stale = await apiCall("POST", "/__check/registry/stale");
      out.staleRegistry = stale;
      await reload();
      need(await until(`${ready} && (${AGY_STALE_IN(AGY_SECTION)}).length > 0`), L("A7: the stale note appears after the stale list is served"));
      for (const [label, scope] of Object.entries(cards)) {
        const read = await evalJs(`(() => { const all = ${NOTES_IN(scope)}; const agy = ${AGY_STALE_IN(scope)};
          return { all: all.length, agy: agy.length, role: agy[0]?.getAttribute("role") ?? null, text: agy[0] ? agy[0].textContent.replace(/\\s+/g, " ").trim() : null }; })()`);
        out[label] = read;
        check(read.all === 1 && read.agy === 1, L(`A7: the ${label} shows exactly one note, the stale Antigravity one`), `${read.agy} stale Antigravity of ${read.all} note(s)`);
        check(read.role === "note" && !!read.text?.includes(fixture.staleReason) && !!read.text?.includes(REFRESH_COMMAND), L(`A7: the ${label} note gives the reason and the refresh command`), read.text);
        // Where the command breaks onto a new line: the text just before each break must end in a space or a slash.
        await needStyled(L(`A7: the stylesheet applies when the ${label} command's lines are read`));
        const wraps = await evalJs(`(() => { const code = (${AGY_STALE_IN(scope)})[0]?.querySelector("code"); if (!code) return null;
          let text = ""; const tops = []; const walk = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
          for (let n = walk.nextNode(); n; n = walk.nextNode()) for (let i = 0; i < n.data.length; i += 1) {
            const range = document.createRange(); range.setStart(n, i); range.setEnd(n, i + 1); const box = range.getClientRects()[0];
            tops.push(box ? Math.round(box.top) : null); text += n.data[i]; }
          const breaks = []; let last = null;
          for (let g = 0; g < text.length; g += 1) { const t = tops[g]; if (t == null) continue;
            if (last != null && t > last + 2) breaks.push({ before: text.slice(Math.max(0, g - 10), g), after: text.slice(g, g + 10) }); last = t; }
          return { text, lines: breaks.length + 1, breaks }; })()`);
        out[`${label} command lines`] = wraps;
        check(!!wraps && wraps.text === REFRESH_COMMAND && wraps.breaks.every((b) => b.before.endsWith(" ") || b.before.endsWith("/")),
          L(`A7: the ${label} refresh command wraps only at a space or after a slash`), JSON.stringify(wraps && { lines: wraps.lines, breaks: wraps.breaks }));
      }
      for (const [label, scope] of Object.entries(others)) check((await count(scope)) === 0, L(`A7: with only the Antigravity list stale, the ${label} shows no note`));
      const firstNote = (scope) => `(${AGY_STALE_IN(scope)})[0]`;
      await still(vp, "A7", "stale-note-antigravity-default", firstNote(AGY_SECTION));
      await still(vp, "A7", "stale-note-roles", firstNote(ROLES_CARD));
      await still(vp, "A7", "stale-note-ladder", firstNote(LADDER));
      await still(vp, "A7", "stale-note-council", firstNote(COUNCIL));
      await apiCall("POST", "/__check/registry/fresh");
      await reload();
      need(await until(ready), L("A7: the pickers have loaded again (fresh list)"));
      await painted();
      await assertNone("after the fresh list is back");
    });

    await step(vp, "B", "Task screen: dispatch bar, run history and QA review on Antigravity", async (out) => {
      const DISPATCH = `([...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Dispatch"))`;
      const BAR = `(${DISPATCH}?.closest("div.rounded-lg"))`;
      const field = (label) => `([...(${BAR}?.querySelectorAll("label") ?? [])].find((l) => l.firstChild && l.firstChild.textContent.trim() === ${q(label)})?.querySelector("select"))`;
      const WORKER = field("Worker");
      const MODEL = field("Model");
      const COLLAPSED = `(${BAR}?.querySelector('button[title="Choose a different worker or model for this dispatch"]'))`;
      // Each Worker option carries its CLI's credential state, which the bar reads from /api/model-control/options
      // after it mounts: the option of a blocked lane has a note after its name. A still of the bar waits until this
      // document's reply is in and every option reads as that reply says.
      const lanesShown = async (since, what) => {
        const reply = await waitFor("GET", "/api/model-control/options", `GET model-control options (${what})`, since);
        const body = await send("Network.getResponseBody", { requestId: reply.id });
        let lanes = null;
        try { lanes = JSON.parse(body.result?.body ?? "").credentials?.executors ?? null; } catch { /* reported below */ }
        const blocked = (lanes || []).filter((l) => l.status === "blocked").map((l) => l.name);
        const shown = Array.isArray(lanes) && await until(`[...(${WORKER}?.options ?? [])].every((o) => { const t = o.textContent.trim();
          return t.startsWith(o.value) && (${q(blocked)}.includes(o.value) ? t.length > o.value.length : t === o.value); })`);
        return { shown, blocked, lanes: Array.isArray(lanes) ? lanes.length : null, options: ((await options(WORKER)) || []).map((o) => o.text) };
      };
      const sinceOpen = mark();
      await navigate(`${BASE}/task/${TASK}`);
      need(await until(`!!${DISPATCH}`), L("B: the dispatch bar is on the task screen"));
      if (await evalJs(`!!${COLLAPSED}`)) need((await click(COLLAPSED)) === "clicked", L("B: the collapsed bar opens"));
      need(await until(`!!${WORKER} && !${WORKER}.disabled`), L("B: the Worker picker shows"));
      const workers = ((await options(WORKER)) || []).map((o) => o.value);
      out.workers = workers;
      check(workers.includes("antigravity") && workers.includes("claude-code") && workers.includes("codex"), L("B: the Worker picker offers antigravity beside claude-code and codex"), workers.join(", "));
      need((await setSelect(WORKER, "antigravity"))?.ok, L("B: the Worker picker takes antigravity"));
      need(await until(`!!${MODEL} && [...${MODEL}.options].some((o) => o.value === ${q(HIGH)})`), L(`B: the Model picker offers ${HIGH} for antigravity`), JSON.stringify((await options(MODEL))?.map((o) => o.value)));
      const models = ((await options(MODEL)) || []).filter((o) => o.value !== "" && !o.disabled).map((o) => o.value);
      const stray = models.filter((m) => !AGY_NAMES.has(m));
      check(stray.length === 0, L("B: every Antigravity model option is an agy display name"), stray.length ? stray.join(", ") : `${models.length} options`);
      let since = mark();
      need((await setSelect(MODEL, HIGH))?.ok, L(`B: the Model picker takes ${HIGH}`));
      const patch = await waitFor("PATCH", `/api/tasks/${TASK}`, "PATCH task dispatch defaults", since, (e) => bodyOf(e)?.default_model === HIGH);
      check(patch.status === 200 && carries(bodyOf(patch), { default_executor: "antigravity", default_model: HIGH }), L("B: the choice is saved as the task's dispatch default"), `${patch.status} ${patch.postData}`);
      const opened = await lanesShown(sinceOpen, "the task screen");
      out.workerLanes = opened;
      need(opened.shown, L("B: the Worker options show each CLI's credential state"), JSON.stringify(opened));
      await still(vp, "B", "dispatch-bar-antigravity", BAR);
      since = mark();
      const fakeMark = await fakeSeq();
      need((await click(DISPATCH)) === "clicked", L("B: Dispatch is pressed"));
      const post = await waitFor("POST", "/api/praxis/dispatch/task", "POST dispatch/task", since);
      out.dispatch = { status: post.status, body: bodyOf(post) };
      check(post.status === 200 && carries(bodyOf(post), { taskId: TASK, executor: "antigravity", model: HIGH, operator: true }), L("B: the dispatch goes out on Antigravity with the agy model and the operator flag"), `${post.status} ${post.postData}`);
      const relayed = (await fakeEntries(fakeMark)).filter((e) => e.method === "POST" && e.path === "/api/dispatch/task");
      out.relayedDispatch = relayed;
      check(relayed.length === 1 && carries(relayed[0].body, { executor: "antigravity", model: HIGH, operator: true }) && relayed[0].operatorProof === "synthetic",
        L("B: the relay passes the proof middleware and hands the dispatch to Praxis with the operator proof"), JSON.stringify(relayed.map((e) => ({ body: e.body, operatorProof: e.operatorProof }))));
      check(await until(`(${BAR}?.textContent || "").includes("Stand-in Praxis (antigravity parity check)")`), L("B: the bar shows Praxis's reply"));
      await still(vp, "B", "dispatch-reply", BAR);
      const ROW = `document.getElementById(${q(`dispatch-${fixture.dispatchIds.antigravity}`)})`;
      need(await until(`!!${ROW}`), L("B: the run history lists the Antigravity run"));
      const head = await evalJs(`(() => { const b = ${ROW}.querySelector('[role="button"]'); return { executor: b.querySelector("span.text-sm.font-semibold")?.textContent.trim(), spans: [...b.querySelectorAll("span")].map((s) => s.textContent.trim()) }; })()`);
      out.runRow = head;
      check(head.executor === "antigravity" && head.spans.includes(HIGH), L("B: the run row names antigravity and the agy model"), JSON.stringify(head));
      const openRow = async () => { if (!(await evalJs(`!!${ROW}?.querySelector("[data-follow-up-unavailable]")`))) await click(`${ROW}?.querySelector('[role="button"]')`); };
      await openRow();
      need(await until(`!!${ROW}?.querySelector("[data-follow-up-unavailable]")`), L("B: the opened Antigravity run says why it offers no follow-up"));
      const noFollowUp = await text(`${ROW}.querySelector("[data-follow-up-unavailable]")`);
      out.noFollowUp = noFollowUp;
      check(/Antigravity/.test(noFollowUp) && /dispatch the task again/.test(noFollowUp), L("B: the note names Antigravity and the step that works"), noFollowUp);
      await still(vp, "B", "run-history-antigravity", `${ROW}?.querySelector("[data-follow-up-unavailable]")`, openRow,
        { top: `${ROW}?.querySelector('[role="button"]')`, topLabel: "the run row's header" });
      const QA = `document.querySelector("section#qa-reviews article")`;
      need(await until(`!!${QA}`), L("B: the QA review panel lists the review"));
      const qa = await evalJs(`(() => { const b = ${QA}.querySelector("button"); return { cli: b.querySelector("span.font-semibold")?.textContent.trim(), spans: [...b.querySelectorAll("span")].map((s) => s.textContent.trim()) }; })()`);
      out.qaRow = qa;
      check(qa.cli === "Antigravity" && qa.spans.includes("reviewer") && qa.spans.includes(OPUS_HIGH), L("B: the QA row names the Antigravity reviewer and its model"), JSON.stringify(qa));
      await still(vp, "B", "qa-review-antigravity", `${QA}?.querySelector("button")`);
      const sinceReload = mark();
      await reload();
      check(await until(`${WORKER}?.value === "antigravity" && ${MODEL}?.value === ${q(HIGH)}`), L("B: after a reload the bar reopens on antigravity with the agy model"),
        JSON.stringify({ worker: await selectState(WORKER), model: await selectState(MODEL) }));
      const reopened = await lanesShown(sinceReload, "after the reload");
      out.workerLanesAfterReload = reopened;
      need(reopened.shown && isDeepStrictEqual(reopened.options, opened.options), L("B: after a reload the Worker options show each CLI's credential state as before"),
        JSON.stringify({ before: opened.options, after: reopened }));
      await still(vp, "B", "dispatch-bar-after-reload", BAR);
    });

    await step(vp, "C", "Inbox morning plan: a slot moved to Antigravity and approved", async (out) => {
      const ROW = `([...document.querySelectorAll("article")].filter((a) => [...a.querySelectorAll("button")].some((b) => /^Approve (plan|slate) \\(/.test(b.textContent.trim())))
        .flatMap((a) => [...a.querySelectorAll("tbody tr")]).find((tr) => tr.textContent.includes(${q(fixture.taskName)})))`;
      const CELL = `(${ROW}?.children[5])`;
      const EXEC = `(${CELL}?.querySelectorAll("select")[0])`;
      const MODEL = `(${CELL}?.querySelectorAll("select")[1])`;
      const APPROVE = `([...(${ROW}?.closest("article")?.querySelectorAll("button") ?? [])].find((b) => /^Approve (plan|slate) \\(/.test(b.textContent.trim())))`;
      await navigate(`${BASE}/inbox`);
      need(await until(`!!${EXEC} && !${EXEC}.disabled`), L("C: the morning plan lists the task's slot"));
      const executors = ((await options(EXEC)) || []).map((o) => o.value);
      check(executors.includes("antigravity"), L("C: the slot's worker picker offers antigravity"), executors.join(", "));
      const choose = async () => {
        need((await setSelect(EXEC, "antigravity"))?.ok, L("C: the slot's worker picker takes antigravity"));
        need(await until(`!!${MODEL} && [...${MODEL}.options].some((o) => o.value === ${q(MEDIUM)})`), L(`C: the slot's model picker offers ${MEDIUM}`), JSON.stringify((await options(MODEL))?.map((o) => o.value)));
        need((await setSelect(MODEL, MEDIUM))?.ok, L(`C: the slot's model picker takes ${MEDIUM}`));
      };
      await choose();
      const models = ((await options(MODEL)) || []).filter((o) => o.value !== "").map((o) => o.value);
      const stray = models.filter((m) => !AGY_NAMES.has(m));
      check(stray.length === 0, L("C: every slot model option is an agy display name"), stray.length ? stray.join(", ") : `${models.length} options`);
      await still(vp, "C", "plan-slot-antigravity", CELL, choose);
      const since = mark();
      const fakeMark = await fakeSeq();
      need((await click(APPROVE)) === "clicked", L("C: Approve is pressed"));
      const post = await waitForRequest((e) => e.method === "POST" && /^\/api\/praxis\/hitl\/[^/]+\/resolve$/.test(pathOf(e)), "POST hitl resolve", since);
      const body = bodyOf(post);
      out.resolve = { status: post.status, body };
      const expected = { scheduleOverrides: { executors: { [TASK]: "antigravity" }, models: { [TASK]: MEDIUM } } };
      check(post.status === 200 && body?.choice === "approve" && isDeepStrictEqual(body?.payload, expected), L("C: the approval carries the Antigravity worker and model for that slot only"), `${post.status} ${post.postData}`);
      const relayed = (await fakeEntries(fakeMark)).filter((e) => e.method === "POST" && /^\/hitl\/[^/]+\/resolve$/.test(e.path));
      check(relayed.length === 1 && isDeepStrictEqual(relayed[0].body?.payload, expected), L("C: the relay hands the approval to Praxis"), JSON.stringify(relayed.map((e) => e.body)));
    });

    await step(vp, "D", "Chat executor and model: settings modal and header control", async (out) => {
      const MODAL = `([...document.querySelectorAll("h2")].find((h) => h.textContent.trim() === "Environment Settings")?.closest("div.relative"))`;
      const IN_MODAL = (label) => `([...(${MODAL}?.querySelectorAll("button") ?? [])].find((b) => b.textContent.trim() === ${q(label)}))`;
      const INPUT = `(${MODAL}?.querySelector('input[list="chat-model-suggestions"]'))`;
      const NOTE = `(${MODAL}?.querySelector('[data-thinking-note="antigravity"]'))`;
      const CLOSE = `([...document.querySelectorAll("h2")].find((h) => h.textContent.trim() === "Environment Settings")?.closest("div.flex.items-center.justify-between")?.querySelector("button"))`;
      const TRIGGER = `document.querySelector('button[aria-label^="Praxis chat model:"]')`;
      const DIALOG = `document.querySelector('[role="dialog"][aria-label="Praxis chat model"]')`;
      const IN_DIALOG = (sel) => `(${DIALOG}?.querySelector(${q(sel)}))`;
      const SWITCH = `([...(${DIALOG}?.querySelectorAll("button") ?? [])].find((b) => b.textContent.trim() === "Switch anyway"))`;
      const openSettings = async () => {
        if (await evalJs(`!!${MODAL}`)) return;
        need((await click(`document.querySelector('button[aria-label="Open navigation menu"]')`)) === "clicked", L("D: the navigation menu opens"));
        const settings = `([...document.querySelectorAll("button")].find((b) => b.querySelector("span.font-medium")?.textContent.trim() === "Settings"))`;
        need(await until(`!!${settings}`), L("D: the menu offers Settings"));
        need((await click(settings)) === "clicked", L("D: Settings is pressed"));
        need(await until(`!!${MODAL} && [...${MODAL}.querySelectorAll("label")].some((l) => l.textContent.trim() === "Chat Executor")`), L("D: the settings modal shows the chat section"));
      };
      const putChat = (since, expected, what) => waitFor("PUT", "/api/model-control/chat-config", what, since, (e) => carries(bodyOf(e), expected));
      await navigate(`${BASE}/`);
      const config = await apiCall("GET", "/api/model-control/chat-config");
      need(config.backend !== "antigravity", L("D: the chat starts on another executor, so the switch can be shown"), config.backend);
      await openSettings();
      const agyButton = IN_MODAL("Antigravity session (signed-in account)");
      need(await until(`!!${agyButton} && !${agyButton}.disabled`), L("D: the modal offers the Antigravity chat executor"));
      need((await click(agyButton)) === "clicked", L("D: the Antigravity executor is pressed"));
      need(await until(`!!${IN_MODAL("Switch anyway")}`), L("D: the switch asks for confirmation"));
      let since = mark();
      need((await click(IN_MODAL("Switch anyway"))) === "clicked", L("D: Switch anyway is pressed"));
      const put1 = await putChat(since, { backend: "antigravity" }, "PUT chat-config (antigravity)");
      check(put1.status === 200, L("D: the chat executor saves as antigravity"), `${put1.status} ${put1.postData}`);
      need(await until(`!!${NOTE} && !!${INPUT} && !${INPUT}.disabled`), L("D: the Antigravity model field and thinking note show"));
      const suggestions = (await evalJs(`[...document.querySelectorAll("#chat-model-suggestions option")].map((o) => o.value)`)) || [];
      out.suggestions = suggestions;
      const stray = suggestions.filter((s) => !AGY_NAMES.has(s));
      check(suggestions.includes(MEDIUM) && stray.length === 0, L("D: the model suggestions are agy display names"), stray.length ? `not display names: ${stray.join(", ")}` : `${suggestions.length} suggestions`);
      need(await typeInto(INPUT, MEDIUM), L(`D: ${MEDIUM} is typed`));
      await painted();
      since = mark();
      need(await pressEnter(INPUT), L("D: Enter commits the model"));
      const put2 = await putChat(since, { antigravityModel: MEDIUM }, "PUT chat-config (model)");
      check(put2.status === 200, L("D: the chat model saves as the agy display name"), `${put2.status} ${put2.postData}`);
      need(await until(`!${INPUT}.disabled && ${INPUT}.value === ${q(MEDIUM)}`), L("D: the field shows the saved model"));
      out.thinkingNote = await text(NOTE);
      check(/agy lists each level as its own model/.test(out.thinkingNote || "") && (out.thinkingNote || "").includes(DEFAULT_LEVEL_SENTENCE),
        L("D: the thinking note explains agy levels and where Default runs an agy model"), out.thinkingNote);
      await still(vp, "D", "settings-chat-model", `(${INPUT}?.closest("div"))`, openSettings);
      await still(vp, "D", "settings-thinking-note", NOTE, openSettings);
      need((await click(CLOSE)) === "clicked", L("D: the settings modal closes"));
      need(await until(`!${MODAL}`), L("D: the settings modal is gone"));
      const openDialog = async () => { if (!(await evalJs(`!!${DIALOG}`))) need((await click(TRIGGER)) === "clicked", L("D: the header chat control opens")); need(await until(`!!${DIALOG}`), L("D: the header chat dialog shows")); };
      await openDialog();
      for (const backend of ["claude-code", "antigravity"]) {
        const button = IN_DIALOG(`[data-backend="${backend}"]`);
        need(await until(`!!${button} && !${button}.disabled`), L(`D: the header dialog offers ${backend}`));
        need((await click(button)) === "clicked", L(`D: ${backend} is pressed in the header dialog`));
        need(await until(`!!${SWITCH}`), L(`D: the header dialog asks to confirm ${backend}`));
        since = mark();
        need((await click(SWITCH)) === "clicked", L("D: Switch anyway is pressed in the header dialog"));
        const put = await putChat(since, { backend }, `PUT chat-config (${backend}, header)`);
        check(put.status === 200, L(`D: the header control saves the ${backend} executor`), `${put.status} ${put.postData}`);
        check(await until(`${IN_DIALOG(`[data-backend="${backend}"]`)}?.getAttribute("aria-pressed") === "true"`), L(`D: the header dialog marks ${backend} as the executor`));
      }
      const modelButton = IN_DIALOG(`[data-model="${OPUS_HIGH}"]`);
      need(await until(`!!${modelButton} && !${modelButton}.disabled`), L(`D: the header dialog offers ${OPUS_HIGH} for Antigravity`));
      out.headerModels = await evalJs(`[...(${DIALOG}?.querySelectorAll("[data-model]") ?? [])].map((b) => b.getAttribute("data-model"))`);
      // agy names end in their level, so a cut name hides what tells the buttons apart (no hover title on a phone):
      // every button must show its whole name, none cut sideways or clipped below.
      await needStyled(L("D: the stylesheet applies when the header dialog's model buttons are measured"));
      const cutNames = await evalJs(`[...(${DIALOG}?.querySelectorAll("[data-model]") ?? [])]
        .filter((b) => b.scrollWidth > b.clientWidth + 1 || b.scrollHeight > b.clientHeight + 1)
        .map((b) => ({ model: b.getAttribute("data-model"), text: b.textContent.trim(), scroll: [b.scrollWidth, b.scrollHeight], client: [b.clientWidth, b.clientHeight] }))`);
      check(out.headerModels.length > 1 && cutNames?.length === 0,
        L(`D: all ${out.headerModels.length} Antigravity model buttons in the header dialog show their whole names`), JSON.stringify(cutNames));
      since = mark();
      need((await click(modelButton)) === "clicked", L(`D: ${OPUS_HIGH} is pressed in the header dialog`));
      const put3 = await putChat(since, { antigravityModel: OPUS_HIGH }, "PUT chat-config (model, header)");
      check(put3.status === 200, L("D: the header control saves the agy model"), `${put3.status} ${put3.postData}`);
      check(await until(`${modelButton}?.getAttribute("aria-pressed") === "true"`), L("D: the header dialog marks the model as active"));
      // Where the dialog opened from the trigger's place mid-window (a press after scrolling it to the centre).
      await needStyled(L("D: the stylesheet applies when the header dialog's place is measured"));
      out.headerDialogOpenedMidWindow = await rectOf(DIALOG);
      const mid = out.headerDialogOpenedMidWindow;
      check(!!mid && mid.width > 0 && mid.left >= -1 && mid.top >= -1 && mid.right <= mid.vw + 1 && mid.bottom <= mid.vh + 1,
        L("D: the header dialog opened mid-window lies inside the window"), JSON.stringify(mid));
      // The still opens it again from the best place a person can press it: the trigger just under the sticky page header.
      const openDialogBelowHeader = async () => {
        if (await evalJs(`!!${DIALOG}`)) {
          need((await clickInPlace(TRIGGER)) === "clicked", L("D: the header dialog closes"));
          need(await until(`!${DIALOG}`), L("D: the header dialog is closed"));
        }
        await needStyled(L("D: the stylesheet applies when the header chat control is placed under the page header"));
        out.headerDialogTrigger = await evalJs(`(() => { const t = ${TRIGGER}; if (!t) return null; const h = ${STICKY_HEADER};
          const below = h ? Math.max(0, h.getBoundingClientRect().bottom) : 0;
          window.scrollBy({ top: t.getBoundingClientRect().top - below - 12, behavior: "instant" });
          return { headerBottom: Math.round(below), triggerTop: Math.round(t.getBoundingClientRect().top), triggerRight: Math.round(t.getBoundingClientRect().right) }; })()`);
        await painted();
        need((await clickInPlace(TRIGGER)) === "clicked", L("D: the header chat control opens from just under the page header"));
        need(await until(`!!${DIALOG}`), L("D: the header chat dialog shows"));
      };
      await openDialogBelowHeader();
      await needStyled(L("D: the stylesheet applies when the header dialog's place under the page header is measured"));
      out.headerDialogOpenedBelowHeader = await rectOf(DIALOG);
      console.log(`  ${vp.name} D: header dialog opened with the trigger under the page header (${JSON.stringify(out.headerDialogTrigger)}): ${JSON.stringify(out.headerDialogOpenedBelowHeader)}`);
      await still(vp, "D", "header-chat-model", DIALOG, openDialogBelowHeader);
      // The rounded dialog, where the still found it: the overlay check counts a planted probe and skips only the
      // points beyond the dialog's corners (the phone's chat dock shows through beyond its bottom-right corner).
      out.overlayControl = await overlayControl(vp, "D", DIALOG, "the header chat dialog");
      await reload();
      check(await until(`(${TRIGGER}?.getAttribute("aria-label") || "").includes(${q(OPUS_HIGH)})`), L("D: after a reload the header names the agy model"), await attr(TRIGGER, "aria-label"));
      await openSettings();
      check(await until(`${INPUT}?.value === ${q(OPUS_HIGH)} && !!${NOTE}`), L("D: after a reload the settings modal shows Antigravity and the agy model"), JSON.stringify(await evalJs(`${INPUT}?.value`)));
      const saved = await apiCall("GET", "/api/model-control/chat-config");
      out.savedChat = { backend: saved.backend, antigravityModel: saved.antigravityModel };
      check(saved.backend === "antigravity" && saved.antigravityModel === OPUS_HIGH, L("D: the API holds the chat executor and model"), JSON.stringify(out.savedChat));
      await click(CLOSE);
    });

    await step(vp, "E", "Ops: the Antigravity run's model line and the arbiter pin (A5)", async (out) => {
      const LINE = `([...document.querySelectorAll("[data-run-model]")].find((s) => s.previousElementSibling?.textContent.trim() === "antigravity"))`;
      await navigate(`${BASE}/ops`);
      need(await until(`!!${LINE}`), L("E: ops lists the Antigravity run"));
      const line = await text(LINE);
      out.modelLine = line;
      check(line === HIGH, L("E: the Antigravity run's model line reads the agy display name"), line);
      // Every chip, the model line, the title and the time sit inside the row (before ea9fba13 the model line pushed
      // the status chip off the row on a phone).
      const RUN_ROW = `(${LINE}?.closest("[data-ops-run-row]"))`;
      await needStyled(L("E: the stylesheet applies when the Antigravity run row is measured"));
      out.runRow = await rowFit(RUN_ROW);
      check(!!out.runRow && out.runRow.outside.length === 0, L("E: the Antigravity run row's chips, model line, title and time lie inside the row"), JSON.stringify(out.runRow));
      await still(vp, "E", "ops-antigravity-run", RUN_ROW);
      const PIN = `document.querySelector('.dispatch-map [data-provider="antigravity"] .dispatch-arbiter')`;
      need(await until(`!!${PIN}`), L("A5/E: the dispatch map offers an Antigravity arbiter pin"));
      const label = await attr(PIN, "aria-label");
      check(label === "Pin Antigravity as council arbiter", L("A5/E: the pin is labelled for Antigravity"), label);
      const since = mark();
      const fakeMark = await fakeSeq();
      need((await click(PIN)) === "clicked", L("A5/E: the Antigravity arbiter pin is pressed"));
      const post = await waitFor("POST", "/api/praxis/council/arbiter", "POST council arbiter", since);
      out.arbiter = { status: post.status, body: bodyOf(post) };
      check(post.status === 200 && isDeepStrictEqual(bodyOf(post), { preference: "cli:antigravity" }), L("A5/E: pinning saves cli:antigravity as the arbiter"), `${post.status} ${post.postData}`);
      const relayed = (await fakeEntries(fakeMark)).filter((e) => e.method === "POST" && e.path === "/api/council/arbiter");
      check(relayed.length === 1 && relayed[0].body?.preference === "cli:antigravity", L("A5/E: the relay hands the pin to Praxis"), JSON.stringify(relayed.map((e) => e.body)));
      check(await until(`${PIN}?.getAttribute("aria-label") === "Release Antigravity arbiter pin"`), L("A5/E: the pin now offers to release Antigravity"), await attr(PIN, "aria-label"));
      await still(vp, "E", "arbiter-pin-antigravity", `document.querySelector('.dispatch-map [data-provider="antigravity"]')`);
    });
  }

  // ── isolation ──
  currentStep = "isolation";
  const liveResponses = netLog.filter((e) => LIVE_PORTS.has(e.remotePort));
  check(liveResponses.length === 0, "no request reached a live service port (:4000, :54322, :3000)", liveResponses.length ? liveResponses.map(fmt).join(" | ") : `${netLog.length} requests recorded`);
  const aimed = netLog.filter((e) => LIVE_PORTS.has(portOf(e.url)));
  const loose = aimed.filter((e) => !e.rewritten && !e.refused && e.status !== null);
  check(loose.length === 0, "every request aimed at :4000, :54322 or :3000 was rewritten to the check API or refused", loose.length ? loose.map(fmt).join(" | ") : `${aimed.length} aimed, all rewritten or refused`);
  const byPath = (list, key) => Object.entries(list.reduce((acc, r) => ({ ...acc, [key(r)]: (acc[key(r)] || 0) + 1 }), {})).map(([k, n]) => `${k} x${n}`);
  console.log(`  :4000 requests rewritten to the check API: ${rewrites.length}${rewrites.length ? ` (${byPath(rewrites, (r) => `${r.method} ${r.path}`).join(", ")})` : ""}`);
  console.log(`  :54322 and :3000 requests refused by the check: ${refused.length}${refused.length ? ` (${byPath(refused, (r) => `${r.method} ${r.url.split("?")[0]}`).join(", ")})` : ""}`);
  console.log(`  WebSockets opened: ${webSockets.length}${webSockets.length ? ` (${byPath(webSockets, (w) => w.url.split("?")[0]).join(", ")})` : ""}`);
  const outbound = await apiCall("GET", "/__check/outbound");
  check(outbound.blocked.length === 0, "the check API made no outbound call outside the stack", outbound.blocked.length ? outbound.blocked.map((b) => `${b.via} ${b.target}`).join(" | ") : "none blocked");
  check(!outbound.childProcesses.some((c) => c.refused), "the check API started none of the CLIs (claude, codex, agy, gemini, lms) and no osascript dialog", JSON.stringify(outbound.childProcesses));
  console.log(`  child processes the check API started: ${outbound.childProcesses.length ? byPath(outbound.childProcesses, (c) => `${c.via} ${c.command}`).join(", ") : "none"}`);
  const unknown = (await apiCall("GET", "/__check/unknown")).paths;
  console.log(`  API paths the check API does not serve (answered 404): ${unknown.length ? unknown.map((u) => `${u.key} x${u.count}`).join(", ") : "none"}`);
  check(styleLog.untaken.length === 0, "every still was taken with the stylesheet applied and nothing that ends moving", styleLog.untaken.join(", ") || `${report.stills.length} stills`);
  Object.assign(report, {
    isolation: {
      liveResponses: liveResponses.map(fmt), aimedAtLivePorts: aimed.length, rewrittenTo4000CheckApi: byPath(rewrites, (r) => `${r.method} ${r.path}`),
      refused: refused.map((r) => `${r.step} ${r.method} ${r.url}`), webSockets: webSockets.map((w) => `${w.step} ${w.url}`),
      checkApiOutbound: outbound, checkApiUnservedPaths: unknown,
    },
    styleLog, pageErrors, evalErrors,
  });
}

let crashed = null;
try {
  await main();
} catch (err) {
  crashed = err;
  check(false, "the check ran to its end", scrub(err?.stack || err));
} finally {
  currentStep = "teardown";
  try {
    await teardown();
    if (devStarted) {
      const tsconfig = restoreFiles.find((f) => f.name === "tsconfig.json");
      check(Buffer.compare(fs.readFileSync(tsconfig.file), tsconfig.bytes) === 0, "teardown: dashboard/tsconfig.json has its exact bytes back");
      check(!fs.existsSync(path.join(DASHBOARD, distDir)), `teardown: ${distDir} is removed`);
    }
    check(!fixture?.dir || !fs.existsSync(fixture.dir), "teardown: the temp database and registry copy are removed");
  } catch (err) {
    check(false, "teardown finished", scrub(err?.stack || err));
  }
  report.finishedAt = new Date().toISOString();
  report.checks = { passed, failed: failures.length };
  report.failures = failures;
  report.requestCount = netLog.length;
  fs.writeFileSync(path.join(OUT, "requests.txt"), netLog.map((e) =>
    `${e.seq}\t${e.step}\t${e.method}\t${e.url}\t${e.status ?? (e.failed ? `failed: ${e.failed}${e.canceled ? " (canceled)" : ""}` : "unfinished")}\t${e.remotePort ?? "-"}${e.rewritten ? "\trewritten to the check API" : ""}${e.refused ? "\trefused" : ""}`).join("\n") + "\n");
  fs.writeFileSync(path.join(OUT, "browser-console.txt"), consoleLines.map(scrub).join("\n") + "\n");
  fs.writeFileSync(path.join(OUT, "report.json"), scrub(JSON.stringify(report, null, 2)) + "\n");
  if (!failures.length && !crashed) fs.rmSync(logsDir, { recursive: true, force: true });
  else console.log(`CHECK_LOGS child output kept in ${logsDir}`);
  console.log(`CHECK_REPORT ${path.join(OUT, "report.json")} (${report.stills.length} stills, ${netLog.length} requests, ${passed} passed and ${failures.length} failed check(s))`);
  console.log(failures.length ? "CHECK_RESULT FAIL" : "CHECK_RESULT PASS");
}
process.exit(failures.length ? 1 : 0);
