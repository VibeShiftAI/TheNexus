#!/usr/bin/env node
/**
 * Real-browser check for the weekly token allowance tracker under the Praxis
 * Core orb. Task 3959c675 (2026-12-03) put the tracker there and removed the
 * Now indicator; task 585afa5a (2026-12-03) redrew it as three dials, one each
 * for Claude, Codex and Antigravity, with the words moved to a detail that
 * shows on hover and focus. Task 571aff43 (2026-12-03) made the dials hold
 * their shape with their stylesheet rules absent, capped their size, cut the
 * detail to figures and short labels, and drew them in each provider's brand
 * colour, yellow and red over pace. What a keyboard or screen reader user is
 * given is read from Chrome's computed accessibility tree (the dial's name and
 * description, each meter's name and value), not inferred from the DOM.
 *
 * One foreground process owns the stack and tears it down by process group
 * (the same shape as ops-graphic-browser-check.mjs):
 *   - a stand-in for Praxis, in this process. In the "live" scenario it reads
 *     the real Praxis usage state for each answer (GET only, CHECK_PRAXIS, default
 *     http://127.0.0.1:54322), writes that exact body to the evidence folder
 *     and serves it to the dashboard, so the screenshot and the captured
 *     state are the same reading. The other scenarios serve fixtures built
 *     below. It also answers /presence and an idle dispatch state;
 *   - a throwaway Nexus API (this checkout's server/server.js) on an empty
 *     temporary SQLite database, PRAXIS_URL pointing at the stand-in;
 *   - `next dev --webpack` from CHECK_DASHBOARD (default: this checkout) on an
 *     OS-assigned port, dist dir .next-verify-allowance;
 *   - headless Chrome over CDP. Connections the dashboard makes to the shared
 *     localhost:4000 are mapped to the throwaway API.
 * Nothing here writes to the live board, the live Praxis or nexus.db. The
 * dashboard's own /api/token-usage route reads this machine's CLI session
 * logs (read-only), as it does on the live dashboard.
 *
 * No step waits a fixed time: readiness comes from the children's printed
 * lines and from DOM observers with a failure bound.
 *
 * Scenarios (each at desktop 1440x900 and phone 390x844):
 *   live         the real usage state, relayed and saved beside the shots.
 *   mixed        Claude over pace with a Fable window past 100%, a Codex
 *                reading older than the stale rule, an Antigravity window
 *                with no reset time.
 *   unreported   no Claude family at all, Codex with only a 5-hour window,
 *                Antigravity reporting no meter.
 *   expired      a Codex reading whose reset time has already passed.
 *   unavailable  the stand-in answers usage state with 503.
 *   under, ahead, far   all three providers at or under pace, over pace, and
 *                far over pace or spent: the brand, yellow and red states.
 *                Their tracker crops are set side by side in one frame,
 *                colour-states-<width>.png.
 * In every scenario, after the styled checks, the tracker's rules (every style
 * rule naming an .allowance- class) are deleted from the page's stylesheets
 * and the panel is measured and photographed again: the state a page is in
 * when it is served a stylesheet that does not have them.
 * CHECK_LABEL=after (default) asserts the dials. CHECK_LABEL=before with
 * CHECK_DASHBOARD=<baseline>/dashboard photographs the same scenarios on the
 * tree at the merge before this task (c4722f71), with and without the
 * tracker's rules, and records what the panel said and how tall it was; the
 * after run reads that report (<out>/before/report.json) to prove the panel
 * is no taller than it was.
 *
 *   node scripts/allowance-tracker-browser-check.mjs
 *   CHECK_LABEL=before CHECK_DASHBOARD=<baseline>/dashboard node scripts/allowance-tracker-browser-check.mjs
 *
 * Env: CHECK_LABEL, CHECK_DASHBOARD, CHECK_OUT (evidence/571aff43),
 * CHECK_PRAXIS, CHECK_CHROME.
 * Writes <out>/<label>/*.png, usage-state-*.json and report.json; exits 1 on
 * any failed assertion.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const NEXUS = path.resolve(here, "..", "..");
const DASHBOARD = path.resolve(process.env.CHECK_DASHBOARD || path.join(NEXUS, "dashboard"));
const LABEL = process.env.CHECK_LABEL || "after";
const AFTER = LABEL !== "before";
const OUT_ROOT = path.resolve(process.env.CHECK_OUT || path.join(NEXUS, "evidence/571aff43"));
const OUT = path.join(OUT_ROOT, LABEL);
const REAL_PRAXIS = process.env.CHECK_PRAXIS || "http://127.0.0.1:54322";
const CHROME = [process.env.CHECK_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/usr/bin/google-chrome"]
  .filter(Boolean).find((p) => fs.existsSync(p));
if (!CHROME) { console.error("No Chrome binary found; set CHECK_CHROME."); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
/** What the panel measured on the tree before this task (the before run's report), for the height comparison. */
const BEFORE_REPORT = path.join(OUT_ROOT, "before", "report.json");
const before = AFTER && fs.existsSync(BEFORE_REPORT) ? JSON.parse(fs.readFileSync(BEFORE_REPORT, "utf8")) : null;

// The two widths the repo's layout audit covers (scripts/responsive-audit.mjs).
const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900, scale: 1, mobile: false },
  { name: "phone", width: 390, height: 844, scale: 2, mobile: true },
];

const failures = [];
const check = (ok, label, detail) => {
  console.log(`${ok ? "CHECK_OK  " : "CHECK_FAIL"} ${label}${detail ? ` :: ${detail}` : ""}`);
  if (!ok) failures.push(label);
  return ok;
};

// ── what the tracker must say, worked out here independently of the page ──
const WEEK_MINUTES = 7 * 24 * 60;
const MINUTE = 60_000;
const PROVIDERS = [
  { id: "claude", name: "Claude", lead: "seven_day" },
  { id: "codex", name: "Codex" },
  { id: "antigravity", name: "Antigravity", lead: "gemini-weekly" },
];
const windowKey = (m) => m.windowId ?? String(m.windowMinutes);
const span = (ms) => {
  const d = Math.floor(ms / 86_400_000), h = Math.floor((ms % 86_400_000) / 3_600_000), m = Math.floor((ms % 3_600_000) / MINUTE);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m` : "<1m";
};
/** A percentage to one decimal place: the most the face, the detail and the accessible text may give. */
const round1 = (p) => Math.round(p * 10) / 10;
const percent = (p) => `${round1(p)}%`;
/**
 * The colours, worked out here and not read from the component. A provider's
 * brand colour comes from its mark in public/brand: Claude's is the one fill
 * of claude-color.svg; Antigravity's must be one of the fills of
 * antigravity-color.svg; codex.svg has no colour of its own (currentColor),
 * so Codex's is whatever colour the page gives that mark, read from the page.
 */
const brandFills = (file) => [...fs.readFileSync(path.join(NEXUS, "dashboard/public/brand", file), "utf8").matchAll(/fill="(#[0-9a-fA-F]{6})"/g)].map((m) => m[1].toUpperCase());
const rgb = (hex) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;
const CLAUDE_FILLS = brandFills("claude-color.svg");
const ANTIGRAVITY_FILLS = brandFills("antigravity-color.svg");
const ANTIGRAVITY_BRAND = "#3186FF";
const YELLOW = "#FFE600";
const RED = "#FF1744";
const MUTED = "#94A3B8";
/** The pace colours this task replaced: under, on, over, spent. */
const OLD_PACE_COLOURS = ["#34D399", "#22D3EE", "#FBBF24", "#FB7185"].map(rgb);
/** The boilerplate this task cut. None of it may be said anywhere: on screen, in the hidden detail, in a tooltip or to a screen reader. */
const BOILERPLATE = [/measured from the CLI/i, /session logs/i, /not an allowance/i, /reports a share used/i, /never a token cap/i, /needle and arc/i, /share of the week gone/i, /usage state as of/i, /· weekly allowance/i];
/** The figures one weekly reading should show when the page read it at `asOf`. */
function expectWindow(m, asOf) {
  const windowMs = m.windowMinutes * MINUTE;
  if (m.resetsAt !== null && m.resetsAt <= asOf) return { expired: true };
  const stale = asOf - m.ts > windowMs / 100;
  if (m.resetsAt === null) return { used: `${percent(m.usedPercent)} used`, elapsed: null, left: null, pace: "unknown", stale, tone: "muted" };
  const elapsed = Math.min(100, Math.max(0, (1 - (m.resetsAt - asOf) / windowMs) * 100));
  const points = Math.round(m.usedPercent - elapsed);
  // Over pace is the unrounded comparison, so a fraction of a point ahead already counts; under is a whole point behind.
  const pace = m.usedPercent > elapsed ? "over" : points < 0 ? "under" : "on";
  // Over pace, the overrun as a share of the room there was at the pace line; red once it has taken more than half
  // of it (the needle nearer the end stop than the pace pin). Spent is red. A stale reading carries no warning.
  const overrun = m.usedPercent >= 100 ? 1 : Math.max(0, (m.usedPercent - elapsed) / (100 - elapsed));
  return {
    used: `${percent(m.usedPercent)} used`, elapsed: `${Math.round(elapsed)}% of week`, left: `${span(m.resetsAt - asOf)} left`,
    pace, overrun,
    paceText: points === 0 ? (pace === "over" ? "<1 pt over pace" : "on pace") : `${Math.abs(points)} ${Math.abs(points) === 1 ? "pt" : "pts"} ${points < 0 ? "under" : "over"} pace`,
    stale, tone: stale ? "muted" : m.usedPercent >= 100 ? "red" : m.usedPercent <= elapsed ? "brand" : overrun > 1 / 2 ? "red" : "yellow",
  };
}

// ── scenarios: what the stand-in Praxis reports ──
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
function fixtureState(name) {
  const now = Date.now();
  const weekly = (extra) => ({ ts: now - 20_000, windowMinutes: WEEK_MINUTES, ...extra });
  const family = (rateLimits, extra = {}) => ({ rateLimits, meterStatus: rateLimits.length ? "reported" : "no_meter", meterSource: "fixture", lastObservedAt: rateLimits.length ? Math.max(...rateLimits.map((r) => r.ts)) : null, ...extra });
  if (name === "mixed") {
    return { generatedAt: now, families: {
      // Half the week gone, 80% used: over pace. Fable is past its allowance.
      claude: family([
        weekly({ windowId: "seven_day", windowLabel: "weekly", usedPercent: 80, resetsAt: now + 3.5 * DAY }),
        weekly({ windowId: "seven_day_fable", windowLabel: "fable weekly", usedPercent: 112.4, resetsAt: now + 3.5 * DAY }),
      ]),
      // Read five hours ago: older than one percent of the week (100.8 minutes).
      codex: family([{ ts: now - 5 * HOUR, windowMinutes: WEEK_MINUTES, usedPercent: 16, resetsAt: now + 2 * DAY, planType: "pro" }]),
      antigravity: family([
        weekly({ windowId: "3p-weekly", windowLabel: "Claude and GPT models weekly", usedPercent: 0, resetsAt: null }),
        { ts: now - 20_000, windowId: "gemini-5h", windowLabel: "Gemini Models 5h", windowMinutes: 300, usedPercent: 55, resetsAt: now + 2 * HOUR },
        weekly({ windowId: "gemini-weekly", windowLabel: "Gemini Models weekly", usedPercent: 37.91723847389221, resetsAt: now + 6 * DAY + 5 * HOUR }),
      ]),
    } };
  }
  if (name === "unreported") {
    return { generatedAt: now, families: {
      codex: family([{ ts: now - 20_000, windowMinutes: 300, usedPercent: 12, resetsAt: now + 2 * HOUR }]),
      antigravity: family([], { lastObservedAt: now - 20_000, meterNote: "No current provider percentage or used-and-limit figure. No early warning is available." }),
    } };
  }
  if (name === "expired") {
    return { generatedAt: now, families: {
      // Claude at 0% with a reset time: what real zero use looks like, beside a window that is not zero but unknown.
      claude: family([weekly({ windowId: "seven_day", windowLabel: "weekly", usedPercent: 0, resetsAt: now + 6.9 * DAY })]),
      codex: family([{ ts: now - 3 * HOUR, windowMinutes: WEEK_MINUTES, usedPercent: 91, resetsAt: now - 10 * MINUTE }]),
      // A main window with no reported reset time.
      antigravity: family([weekly({ windowId: "gemini-weekly", windowLabel: "Gemini Models weekly", usedPercent: 50, resetsAt: null })]),
    } };
  }
  // The three colour states, every provider in the same one. Half the week gone, so the pace line is at 50% and the
  // turn from yellow to red at 75%.
  const even = { under: [20, 35, 50], ahead: [60, 70, 74], far: [80, 90, 100] }[name];
  if (even) {
    const at = (usedPercent, extra = {}) => family([weekly({ usedPercent, resetsAt: now + 3.5 * DAY, ...extra })]);
    return { generatedAt: now, families: {
      claude: at(even[0], { windowId: "seven_day", windowLabel: "weekly" }),
      codex: at(even[1]),
      antigravity: at(even[2], { windowId: "gemini-weekly", windowLabel: "Gemini Models weekly" }),
    } };
  }
  if (name === "fraction") {
    // Over pace by less than half a point, which rounds to no whole points. Claude half way through the week: yellow.
    // (Codex is at 99.95% so that it stays past the turn while the scenario runs and the week share creeps up.)
    // Codex and Antigravity with 99.6% of the week gone, where the turn to red is at 99.8% used: red and yellow.
    const nearEnd = now + 0.004 * WEEK_MINUTES * MINUTE;
    return { generatedAt: now, families: {
      claude: family([weekly({ windowId: "seven_day", windowLabel: "weekly", usedPercent: 50.4, resetsAt: now + 3.5 * DAY })]),
      codex: family([weekly({ usedPercent: 99.95, resetsAt: nearEnd })]),
      antigravity: family([weekly({ windowId: "gemini-weekly", windowLabel: "Gemini Models weekly", usedPercent: 99.7, resetsAt: nearEnd })]),
    } };
  }
  throw new Error(`no fixture for ${name}`);
}
const COLOUR_STATES = [["under", "At or under pace: brand colour"], ["ahead", "Over pace: yellow"], ["far", "Far over pace, or spent: red"]];
const SCENARIOS = ["live", "mixed", "unreported", "expired", "unavailable", ...COLOUR_STATES.map(([name]) => name), "fraction"];
let scenario = "live";
/**
 * Every usage state answer given for the scenario on screen, with the moment it
 * was sent. The page polls, so it may read more than once before it is
 * measured: the answer it is showing is the last one sent before the read time
 * it states (data-as-of; same machine, same clock). The live scenario reads
 * the real usage state afresh for every answer; a fixture scenario is built
 * once and repeated.
 */
let serves = [];
let fixtureBody = null;
async function usageState() {
  let answer;
  if (scenario === "unavailable") answer = { status: 503, body: JSON.stringify({ error: "fixture: usage state unavailable" }) };
  else if (scenario === "live") {
    const res = await fetch(`${REAL_PRAXIS}/api/usage/state`, { signal: AbortSignal.timeout(15_000) });
    answer = { status: res.status, body: await res.text() };
  } else answer = { status: 200, body: (fixtureBody ??= JSON.stringify(fixtureState(scenario))) };
  serves.push({ ...answer, capturedAt: Date.now() });
  return answer;
}
const praxis = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://fixture");
  const json = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(typeof body === "string" ? body : JSON.stringify(body)); };
  if (req.method !== "GET") return json(405, { error: "the allowance tracker fixture is read-only" });
  if (url.pathname === "/api/usage/state") {
    try { const s = await usageState(); return json(s.status, s.body); }
    catch (err) { return json(502, { error: `could not read the real usage state: ${err.message}` }); }
  }
  if (url.pathname === "/presence") return json(200, { activity: "idle", summary: "Standing by", scheduledTaskCount: 3, completedTasksToday: 5, lastHeartbeatAt: new Date().toISOString() });
  if (url.pathname === "/api/council/sessions") return json(200, { sessions: [] });
  return json(404, { error: "not in the allowance tracker fixture" });
});
await new Promise((resolve) => praxis.listen(0, "127.0.0.1", resolve));
const PRAXIS_URL = `http://127.0.0.1:${praxis.address().port}`;

// ── children: started detached (own process group), ready on a printed line ──
const freePort = () => new Promise((resolve) => {
  const srv = net.createServer();
  srv.listen(0, "127.0.0.1", () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});
const children = [];
function start(name, cmd, args, opts, readyLine) {
  const child = spawn(cmd, args, { ...opts, stdio: ["ignore", "pipe", "pipe"], detached: true });
  const logPath = path.join(os.tmpdir(), `nexus-allowance-${LABEL}-${name}.txt`);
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
  children.push({ name, child, closed });
  return { ready, logPath };
}

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nexus-allowance-")));
const distDir = ".next-verify-allowance";
const restore = ["tsconfig.json", "next-env.d.ts"].map((name) => {
  const file = path.join(DASHBOARD, name);
  return { file, bytes: fs.existsSync(file) ? fs.readFileSync(file) : null };
});
async function teardown() {
  for (const { child, closed } of children.reverse()) {
    if (child.exitCode === null && child.signalCode === null) {
      try { process.kill(-child.pid, "SIGTERM"); } catch { try { child.kill("SIGTERM"); } catch { /* gone */ } }
    }
    await closed;
  }
  children.length = 0;
  await new Promise((resolve) => { praxis.close(resolve); praxis.closeAllConnections?.(); });
  // next dev rewrites these two files for a custom dist dir; put the exact bytes back.
  for (const { file, bytes } of restore) { if (bytes) fs.writeFileSync(file, bytes); else fs.rmSync(file, { force: true }); }
  fs.rmSync(path.join(DASHBOARD, distDir), { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
}
const abort = async (message) => { console.error(message); await teardown(); process.exit(2); };
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => abort(`stopped by ${signal}`));
// A step that throws must not leave the API, next dev and Chrome running: they are detached from this process.
for (const event of ["uncaughtException", "unhandledRejection"]) process.once(event, (err) => abort(`check stopped on an error: ${err?.stack ?? err}`));

const apiPort = await freePort();
const emptyFleetEnv = path.join(tmp, "empty-fleet-env");
fs.writeFileSync(emptyFleetEnv, "");
const api = start("api", process.execPath, ["server/server.js"], {
  cwd: NEXUS,
  env: { ...process.env, PORT: String(apiPort), NEXUS_DB_PATH: path.join(tmp, "nexus.db"), NEXUS_CHAT_FILES_DIR: path.join(tmp, "chat-files"), NEXUS_REVIEW_BLOB_DIR: path.join(tmp, "review-blobs"), PRAXIS_URL, FLEET_ENV_PATH: emptyFleetEnv },
}, /Local Nexus running on/);
try { await api.ready; } catch (err) { await abort(err.message); }
const API = `http://127.0.0.1:${apiPort}`;
console.log(`CHECK_API ${API} (empty temp database; Praxis stand-in ${PRAXIS_URL})`);

const devPort = await freePort();
const dev = start("next-dev", "npx", ["next", "dev", "--webpack", "-p", String(devPort)],
  { cwd: DASHBOARD, env: { ...process.env, NEXT_DIST_DIR: distDir, NEXUS_API_URL: API, NEXT_PUBLIC_API_URL: API } }, /\bReady in\b/);
try { await dev.ready; } catch (err) { await abort(err.message); }
const BASE = `http://localhost:${devPort}`;
console.log(`CHECK_BASE ${BASE} (${LABEL}; dashboard ${DASHBOARD})`);

const profile = path.join(tmp, "chrome-profile");
const chrome = start("chrome", CHROME, [
  `--host-resolver-rules=MAP localhost:4000 127.0.0.1:${apiPort}, MAP 127.0.0.1:4000 127.0.0.1:${apiPort}`, "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
  "--no-first-run", "--disable-gpu", "--hide-scrollbars", "about:blank"], {}, /DevTools listening on (ws:\/\/\S+)/);
let browserWs;
try { browserWs = new URL((await chrome.ready)[1]); } catch (err) { await abort(err.message); }
const target = await (await fetch(`http://${browserWs.host}/json/new?about:blank`, { method: "PUT" })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let nextId = 0;
const pending = new Map();
const listeners = [];
const exceptions = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method === "Runtime.exceptionThrown") exceptions.push(m.params.exceptionDetails?.exception?.description?.split("\n")[0] ?? m.params.exceptionDetails?.text);
  for (const fn of [...listeners]) fn(m);
};
const send = (method, params = {}) => new Promise((res) => { const id = ++nextId; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
const once = (method) => new Promise((resolve) => {
  const fn = (m) => { if (m.method === method) { listeners.splice(listeners.indexOf(fn), 1); resolve(m.params); } };
  listeners.push(fn);
});
const evalJs = async (expression) => {
  const { result } = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (result?.exceptionDetails) throw new Error(`page script failed: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`);
  return result?.result?.value;
};
await send("Page.enable");
await send("Runtime.enable");
// A headless page is not the focused window, and :focus matches only in one: treat this page as focused.
await send("Emulation.setFocusEmulationEnabled", { enabled: true });

/** Two animation frames: whatever the page committed before the call is on screen. */
const painted = () => evalJs("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))");
/** True as soon as `predicate` (a page expression) holds; false after `limitMs` (a failure bound, not a wait). */
const until = (predicate, limitMs = 60_000) => evalJs(`new Promise((resolve) => {
  const holds = () => { try { return Boolean(${predicate}); } catch { return false; } };
  if (holds()) return resolve(true);
  const observer = new MutationObserver(() => { if (holds()) { observer.disconnect(); clearTimeout(limit); resolve(true); } });
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  const limit = setTimeout(() => { observer.disconnect(); resolve(holds()); }, ${limitMs});
})`);
async function navigate(url) {
  const loaded = once("Page.loadEventFired");
  await send("Page.navigate", { url });
  await loaded;
}
const settle = async () => {
  await evalJs("document.fonts.ready.then(() => true)");
  await painted();
  await evalJs("Promise.all(document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished.catch(() => null))).then(() => true)");
  await painted();
};
/** Screenshot of one element, whole: the viewport is made as tall as the page for the capture. */
async function shotOf(vp, selector, name, pad = 8) {
  const pageHeight = await evalJs("document.documentElement.scrollHeight");
  await send("Emulation.setDeviceMetricsOverride", { width: vp.width, height: Math.max(vp.height, pageHeight), deviceScaleFactor: vp.scale, mobile: vp.mobile });
  await evalJs("(scrollTo(0, 0), true)");
  await painted();
  const box = await evalJs(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height, page: document.documentElement.scrollWidth }; })()`);
  let saved = null;
  if (box) {
    const x = Math.max(0, box.x - pad);
    const clip = { x, y: Math.max(0, box.y - pad), width: Math.min(box.width + pad * 2, box.page - x), height: box.height + pad * 2, scale: 1 };
    const { result } = await send("Page.captureScreenshot", { format: "png", clip, captureBeyondViewport: true });
    fs.writeFileSync(path.join(OUT, name), Buffer.from(result.data, "base64"));
    saved = name;
  } else check(false, `screenshot target ${selector} exists`, name);
  await send("Emulation.setDeviceMetricsOverride", { width: vp.width, height: vp.height, deviceScaleFactor: vp.scale, mobile: vp.mobile });
  await painted();
  return saved;
}

/**
 * Everything the assertions need from the Praxis Core panel, read in one pass.
 * Drawn marks are measured where they are painted: a pin's place on the scale
 * comes from its bounding box against the dial's, the fill's share from the
 * stroke the browser computed for it.
 */
const READ_CORE = `(() => {
  const core = document.querySelector('#station-core');
  if (!core) return null;
  const rect = (el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) }; };
  const flat = (el) => (el ? el.innerText.replace(/\\s+/g, ' ').trim() : null);
  const text = (el, sel) => flat(el.querySelector(sel));
  const header = core.querySelector('h3')?.parentElement?.parentElement ?? null;
  const orb = core.querySelector('.praxis-core-presence > button');
  const tracker = core.querySelector('.allowance-tracker');
  const terminal = core.querySelector('.praxis-core-presence')?.nextElementSibling ?? null;
  const leafTexts = [...core.querySelectorAll('*')].filter((el) => el.children.length === 0).map((el) => el.textContent.trim());
  // Where an element's centre stands on the dial's scale: 0 at lower left, 1 at lower right, 270 degrees apart.
  // The dial's SVG is 80 by 68 units with the arcs centred on (40, 40).
  const scaleShare = (svg, el) => {
    const s = svg.getBoundingClientRect(), r = el.getBoundingClientRect();
    const x = ((r.left + r.width / 2 - s.left) / s.width) * 80 - 40, y = ((r.top + r.height / 2 - s.top) / s.height) * 68 - 40;
    const share = (((Math.atan2(y, x) * 180) / Math.PI - 135 + 720) % 360) / 270;
    return share > 7 / 6 ? share - 4 / 3 : share;
  };
  const width = (el) => parseFloat(getComputedStyle(el).strokeWidth);
  // Shown: not hidden by the attribute, laid out, and visible.
  const shown = (el) => !el.hidden && el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible' && Number(getComputedStyle(el).opacity) > 0;
  // Everything that can be said: the text of every element, hidden ones included, and each attribute that is read out or shown as a tooltip.
  const everythingSaid = (root) => {
    const said = [root.textContent];
    for (const el of [root, ...root.querySelectorAll('*')]) {
      for (const name of ['aria-label', 'aria-valuetext', 'aria-description', 'aria-roledescription', 'title', 'alt', 'placeholder']) if (el.hasAttribute(name)) said.push(el.getAttribute(name));
      for (const title of el.querySelectorAll(':scope > title, :scope > desc')) said.push(title.textContent);
    }
    return said.map((x) => x.replace(/\\s+/g, ' ').trim()).filter(Boolean);
  };
  return {
    headerText: header ? header.innerText.replace(/\\s+/g, ' ').trim() : null,
    nowLabel: leafTexts.includes('Now'),
    coreLabel: text(core, '.praxis-core-label'), coreSummary: text(core, '.praxis-core-summary'),
    columnText: text(core, '.praxis-core-presence'),
    orb: orb ? { box: rect(orb), aria: orb.getAttribute('aria-label'), state: orb.dataset.coreState ?? null, canvasAria: orb.querySelector('[role="img"]')?.getAttribute('aria-label') ?? null } : null,
    column: core.querySelector('.praxis-core-presence') ? rect(core.querySelector('.praxis-core-presence')) : null,
    terminal: terminal ? rect(terminal) : null, station: rect(core),
    tiles: [...core.querySelectorAll('.praxis-core-presence > .praxis-core-stats a[href]')].map((a) => a.innerText.replace(/\\s+/g, ' ').trim()),
    tracker: tracker ? {
      box: rect(tracker), state: tracker.dataset.state, asOf: Number(tracker.dataset.asOf) || null, aria: tracker.getAttribute('aria-label'),
      text: tracker.innerText.replace(/\\s+/g, ' ').trim(),
      // Every word in the tracker, the hidden detail and description included.
      allText: tracker.textContent.replace(/\\s+/g, ' ').trim(),
      said: everythingSaid(tracker),
      // The three dials' row, as the page lays it out.
      rowRules: (() => { const row = tracker.querySelector('.allowance-providers'); return row ? { display: getComputedStyle(row).display, columns: getComputedStyle(row).gridTemplateColumns.split(' ').length } : null; })(),
      headText: text(tracker, '.allowance-head'), warning: text(tracker, '.allowance-warning'),
      links: [...tracker.querySelectorAll('a[href]')].map((a) => ({ href: a.getAttribute('href'), text: flat(a), name: a.getAttribute('aria-label') })),
      minFontPx: Math.min(...[...tracker.querySelectorAll('*')].filter((el) => el.children.length === 0 && el.textContent.trim()).map((el) => parseFloat(getComputedStyle(el).fontSize))),
      providers: [...tracker.querySelectorAll('[data-provider]')].map((p) => {
        const svg = p.querySelector('.allowance-gauge > svg');
        const dial = p.querySelector('.allowance-dial');
        const detail = p.querySelector('.allowance-detail');
        return {
          id: p.dataset.provider, meter: p.dataset.meter, name: text(p, '.allowance-provider-name'), box: rect(p),
          logo: (() => { const l = p.querySelector('[data-logo]'); return l ? (l.tagName === 'IMG' ? l.complete && l.naturalWidth > 0 : true) : false; })(),
          text: p.innerText.replace(/\\s+/g, ' ').trim(),
          // What is on screen at rest.
          face: text(p, '.allowance-face'), figure: text(p, '.allowance-figure'), status: text(p, '.allowance-status'), absent: text(p, '.allowance-absent'),
          resetGlyph: !!p.querySelector('.allowance-reset-glyph'), staleGlyph: !!p.querySelector('.allowance-figure svg'), more: text(p, '.allowance-more'),
          // The dial face: the needle (where it points on the scale, and whether it is an outline), its hub, the
          // graduations, and whether the figure's window sits in the scale's opening (inside the dial, under the hub).
          needle: (() => {
            const nd = p.querySelector('.allowance-needle');
            const hand = nd?.querySelector('.allowance-needle-hand');
            if (!nd || !hand) return null;
            return { share: scaleShare(svg, hand), stale: nd.dataset.stale, outline: getComputedStyle(hand).fill === getComputedStyle(p.querySelector('.allowance-hub')).fill, length: hand.getBBox().width, transition: getComputedStyle(nd).transitionDuration };
          })(),
          hubs: p.querySelectorAll('.allowance-hub').length, ticks: p.querySelectorAll('.allowance-tick').length, majorTicks: p.querySelectorAll('.allowance-tick[data-major="true"]').length,
          figureInOpening: (() => {
            const f = p.querySelector('.allowance-readout .allowance-figure'), hub = p.querySelector('.allowance-hub');
            if (!f || !hub || !svg) return null;
            const fr = f.getBoundingClientRect(), hr = hub.getBoundingClientRect(), sr = svg.getBoundingClientRect();
            return fr.top >= hr.bottom && fr.bottom <= sr.bottom + 1 && fr.left >= sr.left && fr.right <= sr.right;
          })(),
          gauge: svg ? rect(svg) : null,
          // The dial's size unrounded, and the cap its holder states for it.
          gaugeSize: svg ? { width: svg.getBoundingClientRect().width, height: svg.getBoundingClientRect().height } : null,
          gaugeMax: parseFloat(p.querySelector('.allowance-gauge')?.style.maxWidth ?? ''),
          // Every drawn shape with the paint the browser computed for it. A shape with no paint of its own is black.
          paint: svg ? [...svg.querySelectorAll('path, line, polygon, circle, rect, ellipse')].map((el) => (el.getAttribute('class') ?? 'mask') + ' ' + getComputedStyle(el).fill + ' / ' + getComputedStyle(el).stroke) : [],
          markColor: (() => { const l = p.querySelector('[data-logo]'); return l ? getComputedStyle(l).color : null; })(),
          figureTone: p.querySelector('.allowance-figure')?.dataset.tone ?? null,
          figureBackground: p.querySelector('.allowance-figure') ? getComputedStyle(p.querySelector('.allowance-figure')).backgroundColor : null,
          noMeterRing: p.querySelectorAll('.allowance-track-none').length, tracks: p.querySelectorAll('.allowance-track').length,
          dial: dial ? { role: dial.getAttribute('role'), name: dial.getAttribute('aria-label'), tabindex: dial.getAttribute('tabindex'), faceHidden: p.querySelector('.allowance-face')?.getAttribute('aria-hidden') ?? null } : null,
          detail: detail ? {
            hidden: detail.hidden, shown: shown(detail), ariaHidden: !!detail.closest('[aria-hidden="true"]'),
            text: flat(detail), title: text(detail, '.allowance-detail-title'), measured: text(detail, '.allowance-measured strong'), measuredLabel: text(detail, '.allowance-measured span'), note: text(detail, '.allowance-note'),
          } : null,
          arcs: svg ? [...svg.querySelectorAll('.allowance-arc')].map((a) => {
            const fill = a.querySelector('.allowance-fill');
            const track = a.querySelector('.allowance-track');
            const pin = a.querySelector('.allowance-pin');
            const flare = a.querySelector('.allowance-over');
            return {
              key: a.dataset.window, ring: a.dataset.ring, pace: a.dataset.pace, stale: a.dataset.stale, expired: a.dataset.expired ?? null, reset: a.dataset.reset ?? null,
              tone: a.dataset.tone ?? null,
              // The colour of each part drawn in the window's colour: the fill, the wider part past the pin, the end-stop block.
              colours: [...a.querySelectorAll('.allowance-fill, .allowance-over, .allowance-pegged')].map((el) => getComputedStyle(el).stroke),
              fillShare: fill ? parseFloat(getComputedStyle(fill).strokeDasharray) / Number(fill.getAttribute('pathLength')) : null,
              fillAlongTrack: fill && track ? fill.getAttribute('d') === track.getAttribute('d') : null,
              pinShare: pin ? scaleShare(svg, pin.querySelector('.allowance-pin-stem')) : null, pinHead: pin ? !!pin.querySelector('.allowance-pin-head') : false,
              flare: flare ? { width: width(flare), fillWidth: fill ? width(fill) : null, length: flare.getTotalLength() } : null,
              pegged: !!a.querySelector('.allowance-pegged'),
              segmented: fill ? getComputedStyle(fill).mask !== 'none' && !!a.querySelector('mask') : false,
              trackDash: track ? getComputedStyle(track).strokeDasharray : null, hollow: !!a.querySelector('.allowance-track-hollow'),
              fillTransition: fill ? getComputedStyle(fill).transitionDuration : null, pinTransition: pin ? getComputedStyle(pin).transitionDuration : null,
            };
          }) : [],
          windows: [...p.querySelectorAll('.allowance-window')].map((w) => ({
            key: w.dataset.window, pace: w.dataset.pace, stale: w.dataset.stale, expired: w.dataset.expired ?? null, text: flat(w),
            label: text(w, '.allowance-label'), labelText: w.querySelector('.allowance-label')?.textContent ?? null, used: text(w, '.allowance-used'), elapsed: text(w, '.allowance-elapsed'), left: text(w, '.allowance-left'), paceText: text(w, '.allowance-pace'), staleText: text(w, '.allowance-stale'),
            reset: text(w, '.allowance-reset'), due: text(w, '.allowance-due'), awaiting: text(w, '.allowance-awaiting'), previousLabel: text(w, '.allowance-previous-label'), previous: text(w, '.allowance-previous'),
            parts: [...w.children].map((el) => el.className),
            meter: w.getAttribute('role') === 'meter' ? { now: w.getAttribute('aria-valuenow'), max: w.getAttribute('aria-valuemax'), valueText: w.getAttribute('aria-valuetext'), label: w.getAttribute('aria-label') } : null,
          })),
        };
      }),
    } : null,
    pageOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth, viewport: innerWidth,
  };
})()`;

/** The detail of one provider's dial as it is right now: whether it is shown, and where. */
const readDetail = (id) => evalJs(`(() => {
  const dial = document.querySelector('#station-core [data-provider="${id}"] .allowance-dial');
  const detail = dial?.querySelector('.allowance-detail');
  if (!detail) return null;
  const r = detail.getBoundingClientRect(), s = document.querySelector('#station-core').getBoundingClientRect(), g = dial.querySelector('.allowance-gauge').getBoundingClientRect();
  return {
    shown: !detail.hidden && detail.getClientRects().length > 0 && getComputedStyle(detail).visibility === 'visible' && Number(getComputedStyle(detail).opacity) > 0, hidden: detail.hidden, focused: document.activeElement === dial,
    insidePanel: r.left >= s.left && r.right <= s.right && r.top >= s.top && r.bottom <= s.bottom && r.left >= 0 && r.right <= innerWidth && r.top >= 0,
    clearOfDial: r.bottom <= g.top || r.left >= g.right || r.right <= g.left || r.top >= g.bottom,
    box: { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
    gaugeCentre: { x: g.left + g.width / 2, y: g.top + g.height / 2 },
    text: detail.innerText.replace(/\\s+/g, ' ').trim(),
  };
})()`);

/**
 * What the page hands assistive technology for each dial, as the DOM states
 * it: the dial's name, the elements its aria-describedby names (in order),
 * and each meter's attributes. Read on either side of the accessibility tree
 * so the two are known to be the same render.
 */
const READ_WORDS = `(() => {
  const tracker = document.querySelector('#station-core .allowance-tracker');
  const flat = (s) => (s ?? '').replace(/\\s+/g, ' ').trim();
  return {
    asOf: Number(tracker?.dataset.asOf) || null,
    providers: [...(tracker?.querySelectorAll('[data-provider]') ?? [])].map((p) => {
      const dial = p.querySelector('.allowance-dial');
      return {
        id: p.dataset.provider, name: dial.getAttribute('aria-label'), focused: document.activeElement === dial,
        describedBy: (dial.getAttribute('aria-describedby') ?? '').split(/\\s+/).filter(Boolean).map((ref) => {
          const found = [...document.querySelectorAll('[id]')].filter((el) => el.id === ref);
          return found.length === 1
            ? { ref, cls: found[0].className, inDial: dial.contains(found[0]), rendered: getComputedStyle(found[0]).display !== 'none', text: flat(found[0].textContent) }
            : { ref, found: found.length };
        }),
        meters: [...p.querySelectorAll('[role="meter"]')].map((w) => ({ key: w.dataset.window, name: w.getAttribute('aria-label'), now: w.getAttribute('aria-valuenow'), valueText: w.getAttribute('aria-valuetext') })),
      };
    }),
  };
})()`;
await send("Accessibility.enable");
/** The tracker's dials and meters as Chrome computed them for assistive technology. */
async function readAx() {
  const { result } = await send("Accessibility.getFullAXTree");
  const flat = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
  const prop = (node, name) => node.properties?.find((p) => p.name === name)?.value?.value ?? null;
  const nodes = (result?.nodes ?? []).filter((node) => !node.ignored);
  return {
    dials: nodes.filter((node) => / weekly allowance$/.test(node.name?.value ?? "")).map((node) => ({ role: node.role?.value ?? null, name: node.name.value, description: flat(node.description?.value), focusable: prop(node, "focusable") === true, focused: prop(node, "focused") === true })),
    meters: nodes.filter((node) => node.role?.value === "meter").map((node) => ({ name: node.name?.value ?? null, value: node.value?.value ?? null, valueText: prop(node, "valuetext") })),
    focused: nodes.filter((node) => prop(node, "focused") === true && node.role?.value !== "RootWebArea").map((node) => ({ role: node.role?.value ?? null, name: node.name?.value ?? null, description: flat(node.description?.value) })),
  };
}
/**
 * One capture of the accessibility tree, bracketed by the DOM's words: the DOM
 * is read once before the tree and once after it. The page re-reads usage
 * state and token usage while it is open, so a render can land in between;
 * when the two DOM reads differ the capture says so (`consistent` false) and
 * keeps both reads. It is never taken again: the caller's check fails and
 * prints what was observed.
 */
async function readSpoken() {
  const domBefore = await evalJs(READ_WORDS);
  const ax = await readAx();
  const dom = await evalJs(READ_WORDS);
  const consistent = JSON.stringify(domBefore) === JSON.stringify(dom);
  return consistent ? { consistent, dom, ax } : { consistent, dom, ax, domBefore };
}
/** What an inconsistent capture saw, for a failing check's detail. */
const spokenSeen = (capture) => (capture.consistent
  ? `DOM read ${capture.dom.asOf} before and after the tree`
  : `the DOM changed while the tree was read: before ${JSON.stringify(capture.domBefore)}, after ${JSON.stringify(capture.dom)}`);
/**
 * Control: what Chrome's accessibility tree reports for a meter at all, read
 * from a one-element page before the dashboard is opened. Chrome 158 (the
 * one on this machine on 2026-12-03) gives the numeric value in single
 * precision and an empty "valuetext", whatever aria-valuetext says; a meter,
 * a progressbar and a slider all came back that way. So for the tracker's meters
 * the tree proves the role, the name and the value to that precision; the
 * value text is compared with the tree only when this control shows Chrome
 * reporting one, and is otherwise proved as the attribute the page set. The
 * dial's description, which carries the same words, is always read from the tree.
 */
const CONTROL = { name: "control meter", now: 37.91723847389221, valueText: "37.91723847389221% used, control" };
await navigate(`data:text/html,${encodeURIComponent(`<div role="meter" aria-label="${CONTROL.name}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${CONTROL.now}" aria-valuetext="${CONTROL.valueText}"></div>`)}`);
const controlMeter = (await readAx()).meters.find((meter) => meter.name === CONTROL.name) ?? null;
const AX_REPORTS_VALUE_TEXT = controlMeter?.valueText === CONTROL.valueText;
const AX_VALUE_IS_EXACT = Number(controlMeter?.value) === CONTROL.now;
if (AFTER) {
  check(!!controlMeter && (AX_VALUE_IS_EXACT || Number(controlMeter.value) === Math.fround(CONTROL.now)), "control: Chrome's accessibility tree exposes a meter with its value, exactly or in single precision", controlMeter ? `value ${controlMeter.value} for aria-valuenow ${CONTROL.now}` : "no meter in the tree");
  console.log(`CHECK_NOTE  control: for aria-valuetext "${CONTROL.valueText}" Chrome's accessibility tree reports value text ${JSON.stringify(controlMeter?.valueText ?? null)}; ${AX_REPORTS_VALUE_TEXT ? "the tracker's meters are compared with the tree's value text" : "the tree carries no value text for any meter, so the tracker's value text is proved as the attribute, and the same words are read from the tree as the dial's description"}`);
}
/** True when the tree's numeric value is the provider's figure, to the precision Chrome keeps (see the control). */
const axValueIs = (value, figure) => Number(value) === (AX_VALUE_IS_EXACT ? figure : Math.fround(figure));

/** A dial's description as its aria-describedby spells it: the named elements' text, in order. */
const describedText = (provider) => provider.describedBy.map((part) => part.text ?? "").join(" ").replace(/\s+/g, " ").trim();

const report = { label: LABEL, accessibilityControl: { set: CONTROL, tree: controlMeter, treeReportsValueText: AX_REPORTS_VALUE_TEXT, treeValueIsExact: AX_VALUE_IS_EXACT }, at: new Date().toISOString(), base: BASE, dashboard: DASHBOARD, praxis: REAL_PRAXIS, scenarios: {} };
// The tracker's settled states (the tree before the redraw has the same attribute).
const TRACKER_SETTLED = `['ready', 'unavailable'].includes(document.querySelector('#station-core .allowance-tracker')?.dataset.state)`;
const TILES_SHOWN = `[...document.querySelectorAll('#station-core .praxis-core-presence a[href]')].some((a) => /Tokens today/i.test(a.innerText))`;

/** A meter of the tracker in the accessibility tree: each is named "<provider> <window> allowance used". */
const isTrackerMeter = (node) => / allowance used$/.test(node.name ?? "");
/** True when three measured dials stand side by side on one line. */
const inOneRow = (gauges) => gauges.length === 3 && gauges.every((g) => Math.abs(g.top - gauges[0].top) <= 1) && gauges[0].right <= gauges[1].left && gauges[1].right <= gauges[2].left;

/**
 * The dials' size with the tracker made `factor` times as wide as its three
 * capped dials need, whatever the page gave it: the width is set on the
 * tracker for the measurement and put back. A dial with a fixed upper size
 * measures its cap here, not a share of the wider row.
 */
const dialsInTrackerOfWidth = (px) => evalJs(`(() => {
  const tracker = document.querySelector('#station-core .allowance-tracker');
  const [width, maxWidth] = [tracker.style.width, tracker.style.maxWidth];
  tracker.style.width = '${px}px';
  tracker.style.maxWidth = 'none';
  const gauges = [...tracker.querySelectorAll('.allowance-gauge > svg')].map((svg) => { const r = svg.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, width: r.width, height: r.height }; });
  const trackerWidth = tracker.getBoundingClientRect().width;
  tracker.style.width = width;
  tracker.style.maxWidth = maxWidth;
  return { trackerWidth, gauges };
})()`);

/**
 * Delete every style rule that names an .allowance- class from the page's
 * stylesheets, inside media and layer blocks too. Returns how many went and
 * how many are left (which must be none). This is the page Robert was served
 * on 2026-12-03: the dashboard's markup with a stylesheet that had no tracker
 * rules in it.
 */
const STRIP_TRACKER_RULES = `(() => {
  const names = (rule) => /\\.allowance-/.test(rule.selectorText ?? '');
  let removed = 0;
  const strip = (holder) => {
    for (let i = holder.cssRules.length - 1; i >= 0; i--) {
      const rule = holder.cssRules[i];
      if (names(rule)) { holder.deleteRule(i); removed++; } else if (rule.cssRules) strip(rule);
    }
  };
  const count = (holder) => [...holder.cssRules].reduce((sum, rule) => sum + (names(rule) ? 1 : 0) + (rule.cssRules ? count(rule) : 0), 0);
  const sheets = [...document.styleSheets];
  for (const sheet of sheets) strip(sheet);
  return { removed, left: sheets.reduce((sum, sheet) => sum + count(sheet), 0), sheets: sheets.length };
})()`;

/**
 * The same scenario with the tracker's stylesheet rules absent. Photographs
 * the panel at rest; in the after run asserts the dials are still small, in
 * one row and painted as they were, and that no detail text is on screen.
 * `styled` is the panel as measured with the rules present. The page is left
 * without the rules: the next scenario loads it afresh.
 */
async function withoutTrackerRules(vp, name, tag, styled, out) {
  const stripped = await evalJs(STRIP_TRACKER_RULES);
  await settle();
  const bare = await evalJs(READ_CORE);
  const shot = await shotOf(vp, "#station-core", `${name}-${vp.name}-unstyled-praxis-core.png`);
  out.unstyled = { stripped, shot, station: bare?.station ?? null, tracker: bare?.tracker ? { box: bare.tracker.box, text: bare.tracker.text, providers: bare.tracker.providers.map((p) => ({ id: p.id, gauge: p.gauge, gaugeSize: p.gaugeSize, text: p.text, face: p.face, paint: p.paint, detail: p.detail })) } : null };
  if (!AFTER) {
    console.log(`CHECK_NOTE  ${tag}: at c4722f71 with the tracker's ${stripped.removed} rules removed the panel is ${bare?.station.height}px tall, the dials are ${bare?.tracker?.providers.map((p) => `${p.gauge?.width}x${p.gauge?.height}px`).join(", ")} and the tracker shows "${bare?.tracker?.text}"`);
    return;
  }
  const t = bare?.tracker;
  if (!check(stripped.removed > 0 && stripped.left === 0 && !!t, `${tag}, tracker rules absent: every style rule naming an .allowance- class is gone from the page`, `${stripped.removed} removed from ${stripped.sheets} stylesheets, ${stripped.left} left`)) return;
  const was = styled.tracker.providers;
  // Compact: no dial wider or taller than its cap, and none larger than it was with the rules present.
  check(t.providers.every((p, i) => p.gaugeSize && Number.isFinite(p.gaugeMax) && p.gaugeSize.width <= p.gaugeMax && p.gaugeSize.height <= (p.gaugeMax * 68) / 80 && p.gaugeSize.width <= was[i].gaugeSize.width && p.gaugeSize.height <= was[i].gaugeSize.height),
    `${tag}, tracker rules absent: each dial is no larger than its cap and no larger than with the rules present`, t.providers.map((p, i) => `${p.id} ${p.gaugeSize?.width}x${p.gaugeSize?.height}px (cap ${p.gaugeMax}px wide, styled ${was[i].gaugeSize.width}x${was[i].gaugeSize.height}px)`).join("; "));
  check(inOneRow(t.providers.map((p) => p.gauge)), `${tag}, tracker rules absent: the three dials stand in one row`, t.providers.map((p) => `${p.id} at ${p.gauge.left},${p.gauge.top}`).join("; "));
  // Paint: nothing falls back to the default black fill, and every shape is painted exactly as it was.
  const black = t.providers.flatMap((p) => p.paint.filter((line) => line.includes("rgb(0, 0, 0)")).map((line) => `${p.id}: ${line}`));
  check(t.providers.every((p) => p.paint.length > 0) && black.length === 0, `${tag}, tracker rules absent: no shape of any dial is filled or stroked in the default black`, black.join("; ") || `${t.providers.reduce((sum, p) => sum + p.paint.length, 0)} shapes`);
  check(t.providers.every((p, i) => JSON.stringify(p.paint) === JSON.stringify(was[i].paint) && p.figureBackground === was[i].figureBackground), `${tag}, tracker rules absent: every stroke and fill, and the figure's window, is the colour it was with the rules present`, t.providers.map((p) => `${p.id} ${[...new Set(p.arcs.flatMap((a) => a.colours))].join(" ") || "no arc colour"}`).join("; "));
  // No detail text at rest: each detail is hidden and not laid out, and what a provider shows is its face and nothing more.
  check(t.providers.every((p) => p.detail && p.detail.hidden && !p.detail.shown && p.text === p.face), `${tag}, tracker rules absent: no detail text is on screen at rest`, t.providers.map((p) => `${p.id} shows "${p.text}"`).join("; "));
  // And it is still there to be asked for: focus opens it, in the flow of the page.
  await evalJs(`(document.querySelector('#station-core [data-provider="claude"] .allowance-dial').focus(), true)`);
  await settle();
  const asked = await readDetail("claude");
  out.unstyled.detailShot = await shotOf(vp, "#station-core", `${name}-${vp.name}-unstyled-detail-claude.png`);
  await evalJs(`(document.activeElement?.blur(), true)`);
  await settle();
  const put = await readDetail("claude");
  check(asked.focused && asked.shown && !put.shown, `${tag}, tracker rules absent: Claude's detail opens on focus and closes when focus leaves`, `shown ${asked.shown}, then ${put.shown}`);
}

/** Device pixels per CSS pixel for the tracker crops in the colour-state scenarios, so the dials are legible in the frame: the phone viewport's own scale plus one. */
const CROP_SCALE = VIEWPORTS[1].scale + 1;
/** The three colour-state scenarios' tracker crops, side by side under their captions, as one picture. */
async function colourStatesFrame(vp) {
  const cells = COLOUR_STATES.map(([name, caption]) => ({ caption, file: path.join(OUT, `${name}-${vp.name}-tracker.png`) }));
  if (!check(cells.every((cell) => fs.existsSync(cell.file)), `${vp.name}: the tracker was photographed in each colour state`, cells.filter((cell) => !fs.existsSync(cell.file)).map((cell) => path.basename(cell.file)).join(", "))) return null;
  const page = path.join(tmp, `colour-states-${vp.name}.html`);
  // Each crop is shown at the size it was on the page (its pixel width over the scale it was taken at, read from the
  // PNG header), and the frame is captured at that same scale, so no crop is resampled.
  const figure = (cell) => { const png = fs.readFileSync(cell.file); return `<figure style="margin:0"><figcaption style="margin-bottom:8px">${cell.caption}</figcaption><img src="data:image/png;base64,${png.toString("base64")}" style="display:block;width:${png.readUInt32BE(16) / CROP_SCALE}px"></figure>`; };
  fs.writeFileSync(page, `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#020617"><div id="frame" style="display:inline-flex;gap:24px;padding:16px;background:#020617;color:#e2e8f0;font:600 13px system-ui,sans-serif">${cells.map(figure).join("")}</div></body>`);
  const frameView = { width: VIEWPORTS[0].width, height: VIEWPORTS[0].height, scale: CROP_SCALE, mobile: false };
  await send("Emulation.setDeviceMetricsOverride", { width: frameView.width, height: frameView.height, deviceScaleFactor: frameView.scale, mobile: false });
  await navigate(`file://${page}`);
  await evalJs(`Promise.all([...document.images].map((img) => img.decode())).then(() => true)`);
  const shot = await shotOf(frameView, "#frame", `colour-states-${vp.name}.png`, 0);
  await send("Emulation.setDeviceMetricsOverride", { width: vp.width, height: vp.height, deviceScaleFactor: vp.scale, mobile: vp.mobile });
  return shot;
}

for (const vp of VIEWPORTS) {
  await send("Emulation.setDeviceMetricsOverride", { width: vp.width, height: vp.height, deviceScaleFactor: vp.scale, mobile: vp.mobile });
  await send("Emulation.setTouchEmulationEnabled", { enabled: vp.mobile });
  for (const name of SCENARIOS) {
    scenario = name;
    serves = [];
    fixtureBody = null;
    const tag = `${vp.name} ${name}`;
    await navigate(`${BASE}/`);
    // The core has presence, the measured token figures are in (the first
    // token-usage scan of a fresh server can take a while), and the tracker
    // has read the scenario's usage state.
    const connected = await until(`document.querySelector('#station-core [role="img"]') && !/Offline/.test(document.querySelector('#station-core [role="img"]').getAttribute('aria-label'))`);
    const tokens = await until(TILES_SHOWN, 240_000);
    const ready = await until(TRACKER_SETTLED);
    await settle();
    const core = await evalJs(READ_CORE);
    // The accessibility tree, captured once straight after the panel was measured. Whether it is from the same
    // reading of usage state as the panel is checked below, and a capture that is not fails there.
    const spoken = AFTER && core?.tracker ? await readSpoken() : null;
    const tokenUsage = await evalJs(`fetch('/api/token-usage', { cache: 'no-store' }).then((r) => r.json()).then((u) => ({ today: u.today, antigravity: u.antigravity, computedAt: u.computedAt })).catch((e) => ({ error: String(e) }))`);
    // The answer on screen: the last one sent before the tracker's stated read time.
    const shownAt = core?.tracker?.asOf ?? null;
    const served = (shownAt === null ? serves : serves.filter((a) => a.capturedAt <= shownAt)).at(-1) ?? null;
    const state = served?.status === 200 ? JSON.parse(served.body) : null;
    const stateFile = `usage-state-${name}-${vp.name}.json`;
    if (served) fs.writeFileSync(path.join(OUT, stateFile), served.status === 200 ? `${JSON.stringify(state, null, 2)}\n` : `${served.body}\n`);
    const out = (report.scenarios[tag] = { usageStateFile: served ? stateFile : null, usageStateStatus: served?.status ?? null, usageStateCapturedAt: served?.capturedAt ? new Date(served.capturedAt).toISOString() : null, usageStateAnswersSent: serves.length, tokenUsage, core });
    check(connected && tokens && ready && !!core, `${tag}: the Praxis Core panel is on screen with the scenario`, core ? `tracker ${core.tracker?.state ?? "absent"}` : "no panel");
    if (!core) continue;
    out.shot = await shotOf(vp, "#station-core", `${name}-${vp.name}-praxis-core.png`);

    if (!AFTER) {
      console.log(`CHECK_NOTE  ${tag}: at c4722f71 the panel is ${core.station.height}px tall (core column ${core.column?.height}px, tracker ${core.tracker?.box.height}px) and the tracker reads "${core.tracker?.text}"`);
      if (core.tracker) await withoutTrackerRules(vp, name, tag, core, out);
      continue;
    }

    // The Now indicator stays gone from both places (task 3959c675).
    check(!core.nowLabel && !/\bNow\b/.test(core.headerText ?? "Now"), `${tag}: the header row has no Now strip`, core.headerText);
    check(core.coreLabel === null && core.coreSummary === null, `${tag}: no state label or now-running line under the orb`, core.columnText?.slice(0, 80));
    check(!!core.orb && !!core.orb.state && core.orb.aria?.includes(core.orb.state) && core.orb.canvasAria?.includes(core.orb.state), `${tag}: the orb button names the core's state for assistive technology`, core.orb ? `aria-label "${core.orb.aria}"` : "no orb");

    const t = core.tracker;
    if (!check(!!t, `${tag}: the allowance tracker is in the panel`)) continue;
    // Under the orb, one dial each for Claude, Codex and Antigravity, in that order.
    check(t.box.top >= core.orb.box.bottom && t.box.left >= core.column.left && t.box.right <= core.column.right, `${tag}: the tracker sits under the orb, inside the core column`, `orb bottom ${core.orb.box.bottom}, tracker top ${t.box.top}`);
    check(JSON.stringify(t.providers.map((p) => p.id)) === JSON.stringify(PROVIDERS.map((p) => p.id)) && t.providers.every((p, i) => p.name === PROVIDERS[i].name && p.logo), `${tag}: one entry each for Claude, Codex and Antigravity, with the vendor mark`, t.providers.map((p) => `${p.id}:${p.name}`).join(", "));
    // Each provider is a drawn dial, and the three stand side by side: an instrument row, not a list of rows.
    // 60px is three quarters of the dial's 80-unit drawing: below it the 3-unit inner arc is under 2.25px wide.
    check(t.providers.every((p) => p.gauge && p.gauge.width >= 60 && p.gauge.height >= 50 && (p.arcs.length > 0 || p.noMeterRing === 1)), `${tag}: each provider is a drawn dial`, t.providers.map((p) => `${p.id} ${p.gauge?.width}x${p.gauge?.height}px, ${p.arcs.length} arc(s)`).join("; "));
    check(inOneRow(t.providers.map((p) => p.gauge)), `${tag}: the three dials stand in one row`, t.providers.map((p) => `${p.id} at ${p.gauge.left},${p.gauge.top}`).join("; "));
    // A fixed upper size. Each dial's holder states one cap, the same for all three, and no dial is drawn wider. With
    // the tracker made four times as wide as three capped dials need, each dial is exactly its cap and no more, still
    // in one row: the size does not follow the container.
    const cap = t.providers[0].gaugeMax;
    check(Number.isFinite(cap) && t.providers.every((p) => p.gaugeMax === cap && p.gaugeSize.width <= cap && p.gaugeSize.height <= (cap * 68) / 80), `${tag}: each dial is within one stated upper size`, t.providers.map((p) => `${p.id} ${p.gaugeSize.width}x${p.gaugeSize.height}px, cap ${p.gaugeMax}px`).join("; "));
    const wide = await dialsInTrackerOfWidth(4 * 3 * cap);
    out.wideTracker = wide;
    check(wide.trackerWidth === 4 * 3 * cap && wide.gauges.every((g) => Math.abs(g.width - cap) < 0.01 && Math.abs(g.height - (cap * 68) / 80) < 0.01) && inOneRow(wide.gauges), `${tag}: in a tracker ${4 * 3 * cap}px wide each dial is still ${cap}px wide, in one row`, wide.gauges.map((g) => `${g.width}x${g.height}px`).join(", "));
    // Legible and inside the page at this width.
    check(core.pageOverflowX <= 0, `${tag}: the page does not scroll sideways`, `overflow ${core.pageOverflowX}px at ${core.viewport}px`);
    const outside = t.providers.filter((p) => p.box.left < t.box.left || p.box.right > t.box.right || p.gauge.left < p.box.left || p.gauge.right > p.box.right).map((p) => p.id);
    check(outside.length === 0 && t.box.right <= core.station.right, `${tag}: every dial lies inside the tracker`, outside.join(", ") || `tracker ${t.box.width}px wide`);
    // 10px is the smallest text the bridge stations draw data in (globals.css .dispatch-run, .dispatch-voice).
    check(t.minFontPx >= 10, `${tag}: tracker text stays at 10px or more`, `${t.minFontPx}px`);
    if (vp.name === "desktop") check(core.terminal && core.terminal.bottom >= core.column.bottom - 1, `${tag}: the viewscreen is as tall as the core column (no gap under it)`, core.terminal ? `column ${core.column.height}px, viewscreen ${core.terminal.height}px` : "no viewscreen");
    check(["Scheduled", "Done today", "Tokens today"].every((label) => core.tiles.some((tile) => tile.toLowerCase().startsWith(label.toLowerCase()))), `${tag}: the stat tiles are still there`, core.tiles.join(" | "));
    // One way to Model Control, for the 5-hour windows and holds.
    check(t.links.length === 1 && t.links[0].href === "/model-control" && /5-hour windows and holds/.test(t.links[0].name ?? ""), `${tag}: the tracker keeps one link to Model Control`, JSON.stringify(t.links));
    // The figures are out of the resting view by the hidden attribute (not by a style rule), never aria-hidden, and
    // the dial that brings them up takes focus. At rest a provider shows its face and nothing else.
    check(t.providers.every((p) => p.detail && p.detail.hidden && !p.detail.shown && !p.detail.ariaHidden && p.text === p.face && p.dial?.role === "group" && p.dial.name === `${p.name} weekly allowance` && p.dial.tabindex === "0" && p.dial.faceHidden === "true"), `${tag}: each dial's detail is hidden at rest by the hidden attribute, and the dial takes focus`, t.providers.map((p) => `${p.id} hidden ${p.detail?.hidden}, shows "${p.text}"`).join("; "));
    // Nothing of the cut boilerplate is said anywhere (on screen, in the hidden detail and description, in a tooltip or
    // an accessible label), the detail is headed by the provider's name alone, and every percentage a person or a
    // screen reader can meet has one decimal place at most.
    const boiler = t.said.filter((line) => BOILERPLATE.some((phrase) => phrase.test(line)));
    check(boiler.length === 0 && t.providers.every((p) => p.detail.title === p.name), `${tag}: none of the cut boilerplate is in the tracker, shown or hidden, and each detail is headed by its provider's name alone`, boiler.join(" | ") || t.providers.map((p) => `"${p.detail.title}"`).join(", "));
    const longPercent = t.said.filter((line) => /\d\.\d{2,}\s*%/.test(line));
    check(longPercent.length === 0 && t.providers.every((p) => p.windows.every((w) => !w.meter || [w.meter.now, w.meter.max].every((v) => /^\d+(\.\d)?$/.test(v)))), `${tag}: every percentage in the tracker, shown or hidden, has one decimal place at most`, longPercent.join(" | ") || `${t.said.filter((line) => /%/.test(line)).length} lines with a percentage`);
    // The detail and the dial's description are figures and labels: nothing in them ends like a sentence.
    const sentences = t.providers.flatMap((p) => [p.detail.text, ...p.windows.map((w) => w.meter?.valueText ?? "")]).filter((line) => /[a-z]{2,}\.(\s|$)/.test(line));
    check(sentences.length === 0, `${tag}: no detail and no meter's value text holds a sentence`, sentences.join(" | "));
    // The pace colours this replaces (green under, cyan on, amber over, rose spent) are painted nowhere.
    const oldColours = t.providers.flatMap((p) => p.paint.filter((line) => OLD_PACE_COLOURS.some((c) => line.includes(c))).map((line) => `${p.id}: ${line}`));
    check(oldColours.length === 0, `${tag}: no dial is painted in a pace colour from before this task`, oldColours.join("; "));
    // What the dial that takes focus gives a screen reader, from Chrome's computed accessibility tree: its name, and
    // as its description the whole reading. The description must be exactly the text of the elements the dial names.
    out.spoken = spoken;
    const said = {};
    if (check(!!spoken && spoken.consistent && spoken.dom.asOf === t.asOf, `${tag}: the accessibility tree was read on the same usage state reading as the panel`, spoken ? `${spokenSeen(spoken)}; panel ${t.asOf}` : "no capture: the panel had no tracker")) {
      for (const p of t.providers) {
        const dom = spoken.dom.providers.find((x) => x.id === p.id);
        const nodes = spoken.ax.dials.filter((d) => d.name === `${p.name} weekly allowance`);
        const node = nodes[0] ?? null;
        const wanted = dom ? describedText(dom) : "";
        const parts = dom?.describedBy ?? [];
        check(parts.length >= 1 && parts.every((part) => part.inDial === true && part.text) && parts.filter((part) => part.cls === "allowance-reading").every((part) => part.rendered === false), `${tag}: ${p.id}'s dial names the parts of its reading, each one element inside the dial, and the windows' words are not drawn a second time`, parts.map((part) => part.cls ?? `${part.ref} found ${part.found}`).join(", "));
        if (check(nodes.length === 1 && node.role === "group" && node.focusable && wanted.length > 0 && node.description === wanted, `${tag}: ${p.id}'s focusable dial is exposed as a group named "${p.name} weekly allowance" and described by its whole reading`, node ? `description "${node.description}"` : `${nodes.length} such node(s) in the accessibility tree`)) said[p.id] = { description: node.description, dom };
      }
    }
    // At rest the detail is hidden, so its meters are not in the accessibility tree: the reading is given once, as the
    // focusable dial's description. (They are read from the tree below, with each dial focused and its detail open.)
    if (spoken?.consistent) check(spoken.ax.meters.filter(isTrackerMeter).length === 0, `${tag}: at rest no meter of the hidden detail is in the accessibility tree`, `${spoken.ax.meters.filter(isTrackerMeter).length} meter(s)`);
    // No taller than at the merge before this task (main at c4722f71), measured by the before run on the same scenario.
    const was = before?.scenarios?.[tag]?.core;
    if (check(!!was?.station && !!was?.tracker, `${tag}: the before run measured this scenario on the tree at c4722f71`, was ? `report ${BEFORE_REPORT}` : `no ${BEFORE_REPORT}; run with CHECK_LABEL=before and CHECK_DASHBOARD=<baseline>/dashboard first`)) {
      out.heights = { before: { station: was.station.height, column: was.column.height, tracker: was.tracker.box.height }, after: { station: core.station.height, column: core.column.height, tracker: t.box.height } };
      check(core.station.height <= was.station.height && core.column.height <= was.column.height && t.box.height <= was.tracker.box.height, `${tag}: the Praxis Core section, its core column and the tracker are no taller than at c4722f71`, `section ${was.station.height}px to ${core.station.height}px, core column ${was.column.height}px to ${core.column.height}px, tracker ${was.tracker.box.height}px to ${t.box.height}px`);
    }

    if (name === "unavailable") {
      check(t.state === "unavailable" && !/\d\s*%/.test(t.text) && t.providers.every((p) => p.meter === "unknown" && p.windows.length === 0 && p.arcs.length === 0), `${tag}: with usage state unreachable every provider reads unknown, with no percentage`, t.text.slice(0, 160));
      check(t.providers.every((p) => p.noMeterRing === 1 && p.tracks === 0 && p.face === `? ${p.name} unreachable` && p.detail.note === "usage state unreachable"), `${tag}: an unreachable provider is a thin dashed ring with a question mark, not an empty track`, t.providers.map((p) => `"${p.face}"`).join(", "));
      check(t.providers.every((p) => p.needle === null && p.hubs === 0 && p.ticks === 0), `${tag}: an unreachable provider has no needle, hub or graduations`, t.providers.map((p) => `${p.id}: ${p.ticks} graduations`).join(", "));
      check(t.providers.every((p) => (said[p.id]?.description ?? "").startsWith("usage state unreachable") && !/\d\s*%/.test(said[p.id].description)), `${tag}: each dial's description says usage state is unreachable, with no percentage`, said.claude?.description);
      await withoutTrackerRules(vp, name, tag, core, out);
      continue;
    }
    const asOf = t.asOf;
    // The stated read time falls after an answer was sent and before the next one.
    const next = serves[serves.indexOf(served) + 1];
    check(Number.isFinite(asOf) && !!served && served.capturedAt <= asOf && (!next || asOf < next.capturedAt), `${tag}: the tracker's stated read time is the moment it received the usage state it shows`, asOf && served ? `read ${new Date(asOf).toISOString()}, answer sent ${new Date(served.capturedAt).toISOString()} (${serves.indexOf(served) + 1} of ${serves.length})` : "none");
    out.expected = {};
    // Where each brand colour comes from: Claude's is the one fill of its mark's file, Antigravity's is one of the
    // fills of its file, and Codex's (whose file paints with currentColor) is the colour this page gives its mark.
    const brandColour = { claude: rgb(CLAUDE_FILLS[0] ?? "#000000"), codex: t.providers[1].markColor, antigravity: rgb(ANTIGRAVITY_BRAND) };
    out.brandColour = brandColour;
    check(CLAUDE_FILLS.length === 1 && ANTIGRAVITY_FILLS.includes(ANTIGRAVITY_BRAND) && /^rgb\(\d+, \d+, \d+\)$/.test(brandColour.codex ?? "") && new Set([...Object.values(brandColour), rgb(YELLOW), rgb(RED), rgb(MUTED)]).size === 6,
      `${tag}: each brand colour is taken from the provider's mark, and the three, the two warning colours and the muted colour are six different colours`, `Claude ${brandColour.claude} (claude-color.svg ${CLAUDE_FILLS.join(" ")}), Codex ${brandColour.codex} (its mark on this page), Antigravity ${brandColour.antigravity} (antigravity-color.svg ${[...new Set(ANTIGRAVITY_FILLS)].join(" ")})`);
    for (const { id, name: providerName, lead } of PROVIDERS) {
      const family = state.families?.[id];
      const shown = t.providers.find((p) => p.id === id);
      const weekly = (family?.rateLimits ?? []).filter((m) => m.windowMinutes === WEEK_MINUTES);
      const others = (family?.rateLimits ?? []).filter((m) => m.windowMinutes !== WEEK_MINUTES);
      if (!weekly.length) {
        // An unreported meter is unknown, never a zero: no track, no fill, no figure.
        check(shown.meter === "unreported" && shown.windows.length === 0 && shown.arcs.length === 0 && shown.noMeterRing === 1 && shown.tracks === 0 && !/\d\s*%/.test(shown.text) && /^no weekly meter( · last heard \S.*)?$/.test(shown.detail.note ?? ""), `${tag}: ${id} reports no weekly meter and reads as unreported, with no percentage and no track`, shown.text);
        check(shown.needle === null && shown.hubs === 0 && shown.ticks === 0, `${tag}: ${id}, with no meter, has no needle, hub or graduations`, `${shown.ticks} graduations`);
        check(shown.face === `no meter ${providerName} not reported`, `${tag}: ${id}'s dial says "no meter" where a figure would be`, `"${shown.face}"`);
        check((said[id]?.description ?? "").startsWith(shown.detail.note) && !/\d\s*%/.test(said[id].description), `${tag}: ${id}'s dial is described as having no weekly meter, with no percentage`, said[id]?.description);
        continue;
      }
      // Today's tokens, as the detail shows them (a short label and a bare figure): the dial's description ends with the same.
      const tokenWords = shown.detail.measured ? `${shown.detail.measuredLabel} ${shown.detail.measured}` : null;
      if (tokenWords) check(/^(Tokens|Estimated) today ~?[\d.]+[kM]?$/.test(tokenWords) && said[id]?.description.endsWith(` ${tokenWords}`) === true, `${tag}: ${id}'s dial description ends with today's tokens as a short label and a bare figure`, tokenWords);
      const keys = weekly.map(windowKey);
      check(shown.meter === "reported" && shown.windows.length === weekly.length && keys.every((k) => shown.windows.some((w) => w.key === k)), `${tag}: ${id} names each weekly window the provider reported and no other`, `${shown.windows.map((w) => w.key).join(", ")} of ${keys.join(", ")}${others.length ? ` (not weekly: ${others.map(windowKey).join(", ")})` : ""}`);
      // Every weekly window is drawn: the main one as the outer arc, the rest inside it.
      const leadKey = keys.includes(lead) ? lead : keys[0];
      check(shown.arcs.length === weekly.length && shown.more === null && shown.arcs[0].key === leadKey && shown.arcs[0].ring === "lead" && shown.arcs.slice(1).every((a) => a.ring === "inner" && keys.includes(a.key)), `${tag}: ${id} draws every weekly window, the main one outermost`, shown.arcs.map((a) => `${a.key}:${a.ring}`).join(", "));
      // A dial face: a graduation at every tenth of the scale (eleven, the ends and the half longer).
      check(shown.ticks === 11 && shown.majorTicks === 3, `${tag}: ${id}'s scale has a graduation at every tenth, longer at the ends and the half`, `${shown.ticks} graduations, ${shown.majorTicks} longer`);
      for (const m of weekly) {
        const key = windowKey(m);
        const w = shown.windows.find((x) => x.key === key);
        const a = shown.arcs.find((x) => x.key === key);
        if (!w || !a) continue;
        const want = expectWindow(m, asOf);
        const isLead = key === leadKey;
        out.expected[`${id}/${key}`] = { reported: { usedPercent: m.usedPercent, resetsAt: m.resetsAt, ts: m.ts }, want, shown: { used: w.used, elapsed: w.elapsed, left: w.left, pace: w.paceText, stale: w.staleText, fillShare: a.fillShare, pinShare: a.pinShare, flare: !!a.flare, pegged: a.pegged, segmented: a.segmented } };
        const where = `${tag}: ${id} ${key}`;
        if (want.expired) {
          // A reading from a window that has since reset is not shown as the current use.
          check(a.expired === "true" && a.fillShare === null && a.pinShare === null && a.hollow && w.expired === "true" && w.used === null && w.left === null && w.meter === null && w.staleText === "window reset" && w.awaiting === "awaiting read" && /^Due \S/.test(w.due ?? "") && a.tone === "muted", `${where}: a reading whose reset time has passed is drawn as an outlined empty track, awaiting a new reading`, w.text);
          if (isLead) check(shown.face === `${providerName} awaiting read` && shown.resetGlyph && shown.figure === null, `${where}: the dial shows a reset glyph and no figure`, `"${shown.face}"`);
          if (isLead) check(shown.needle === null && shown.hubs === 0, `${where}: a window that has reset has no needle, since there is no reading for the new week`, `needle ${shown.needle ? "drawn" : "absent"}`);
          // The old figure is kept once, under a label that says which window it belongs to: in the detail and in the description.
          const last = `${percent(m.usedPercent)}, ${span(asOf - m.ts)} ago`;
          check(w.previousLabel === "previous window" && w.previous === last.replace(", ", " · ") && (said[id]?.description ?? "").includes(`${w.labelText}: window reset, awaiting read, due `) && said[id].description.includes(`, previous window ${last}`), `${where}: the detail and the dial's description say the window has reset and give the last reading as the previous window's, with no meter`, said[id]?.description);
          continue;
        }
        // The provider's percentage: in words, as the meter's value, and as the length of the fill.
        check(w.used === want.used, `${where}: the detail states the provider's used percentage`, `"${w.used}" for ${m.usedPercent}`);
        check(w.meter && Number(w.meter.now) === round1(m.usedPercent) && a.fillAlongTrack && Math.abs(a.fillShare - Math.min(100, m.usedPercent) / 100) < 0.02, `${where}: the arc is filled to the used percentage`, `fill ${(a.fillShare * 100).toFixed(1)}% of the scale`);
        if (isLead) {
          // The needle, measured where it is painted: it points at the used percentage on the same scale as the fill, from one hub, short of the arc.
          const usedShare = Math.min(100, m.usedPercent) / 100;
          check(!!shown.needle && shown.hubs === 1 && Math.abs(shown.needle.share - usedShare) < 0.02 && Math.abs(shown.needle.share - a.fillShare) < 0.02, `${where}: the needle points at the used percentage, where the fill ends`, shown.needle ? `needle ${(shown.needle.share * 100).toFixed(1)}%, fill ${(a.fillShare * 100).toFixed(1)}%, used ${m.usedPercent}` : "no needle");
          check(shown.figureInOpening === true, `${where}: the figure sits in the scale's opening, inside the dial and under the hub`, `"${shown.figure}"`);
        }
        check(a.pegged === m.usedPercent >= 100, `${where}: the end-stop block is drawn exactly when use is at or past 100%`, `block ${a.pegged}, used ${m.usedPercent}`);
        if (want.elapsed === null) {
          // No reported reset: no pin, no elapsed share, no time left, no pace, and a dotted track.
          check(a.pinShare === null && !a.flare && a.reset === "unreported" && a.trackDash !== "none" && w.elapsed === null && w.left === null && w.pace === "unknown" && /no reset time/.test(w.text) && !/\bleft\b/.test(w.text), `${where}: with no reported reset time there is no pin, the track is dotted, and the week share, time left and pace read as unknown`, `${w.text} (track dash ${a.trackDash})`);
          if (isLead) check(shown.status === "no reset time", `${where}: the dial says "no reset time" where the time left would be`, `"${shown.face}"`);
        } else {
          check(w.elapsed === want.elapsed, `${where}: the detail states the share of the weekly window elapsed`, `"${w.elapsed}"`);
          check(w.left === want.left, `${where}: the detail states the time left until the reported reset`, `"${w.left}" for reset ${new Date(m.resetsAt).toISOString()}`);
          check(w.pace === want.pace && a.pace === want.pace && w.paceText === want.paceText, `${where}: the detail says whether use is ahead of or behind the week`, `"${w.paceText}"`);
          const elapsedShare = Math.min(1, Math.max(0, 1 - (m.resetsAt - asOf) / (WEEK_MINUTES * MINUTE)));
          check(a.pinShare !== null && Math.abs(a.pinShare - elapsedShare) < 0.02 && a.trackDash === "none" && a.pinHead === isLead, `${where}: the pin stands on the arc at the elapsed share of the week`, `pin ${(a.pinShare * 100).toFixed(1)}%, elapsed ${(elapsedShare * 100).toFixed(1)}%`);
          // Pace without colour: over pace, the fill runs past the pin and that part is drawn wider; otherwise it stops at or short of the pin and nothing is widened.
          const usedShare = Math.min(100, m.usedPercent) / 100;
          if (want.pace === "over" && usedShare > elapsedShare) check(!!a.flare && a.flare.width > a.flare.fillWidth && a.flare.length > 0 && a.fillShare > a.pinShare, `${where}: over pace, the fill passes the pin and is drawn wider beyond it`, a.flare ? `fill ${a.flare.fillWidth}px wide, ${a.flare.width}px wide past the pin` : "no wider part");
          else check(!a.flare, `${where}: not over pace, so no part of the fill is widened`, `pace ${want.pace}`);
          if (isLead) check(shown.status === want.left, `${where}: the dial shows the time left until the reset`, `"${shown.status}"`);
          // The same without colour, on the two hands: the needle stands past the pin when over pace and short of it when under.
          if (isLead && shown.needle && want.pace !== "on") check(want.pace === "over" ? shown.needle.share > a.pinShare : shown.needle.share < a.pinShare, `${where}: ${want.pace} pace, the needle stands ${want.pace === "over" ? "past" : "short of"} the week pin`, `needle ${(shown.needle.share * 100).toFixed(1)}%, pin ${(a.pinShare * 100).toFixed(1)}%`);
        }
        if (isLead) check(shown.figure === percent(m.usedPercent) && shown.face === `${shown.figure} ${providerName} ${shown.status}`, `${where}: at rest the dial shows the provider, one figure and one line under it, and nothing else in words`, `"${shown.face}"`);
        // Stale exactly when the reading is older than one percent of its window: segmented fill, and the age in the detail.
        check((a.stale === "true") === want.stale && a.segmented === want.stale && (w.stale === "true") === want.stale && (want.stale ? /^stale · read .+ ago$/.test(w.staleText ?? "") && /, stale, read .+ ago$/.test(w.meter.valueText) : w.staleText === null && !/stale/.test(w.meter.valueText)) && (!isLead || shown.staleGlyph === want.stale), `${where}: ${want.stale ? "an old reading is drawn in segments and marked stale with its age" : "a current reading is drawn solid and not marked stale"}`, w.staleText ?? `read ${span(asOf - m.ts)} before the page`);
        if (isLead && shown.needle) check(shown.needle.outline === want.stale && (shown.needle.stale === "true") === want.stale, `${where}: the needle is ${want.stale ? "an outline, as the reading is stale" : "solid, as the reading is current"}`, `outline ${shown.needle.outline}`);
        // The meter's value text is the window's reading in figures and labels: used share, week share, pace, reset moment, time left.
        check(w.meter.valueText.startsWith(`${percent(m.usedPercent)} used, `) && (want.elapsed === null ? w.meter.valueText.includes("no reset time, pace unknown") : w.meter.valueText.includes(`, ${want.elapsed}, ${want.paceText}, resets `) && w.meter.valueText.includes(`, ${want.left}`)), `${where}: the meter's value text carries the used share, the week share, pace, the reset moment and the time left`, w.meter.valueText);
        check(JSON.stringify(w.parts) === JSON.stringify(["allowance-label", "allowance-used", ...(want.elapsed === null ? ["allowance-unknown", "allowance-pace"] : ["allowance-elapsed", "allowance-pace", "allowance-reset", "allowance-left"]), ...(want.stale ? ["allowance-stale"] : [])]) && /^Resets \S/.test(w.reset ?? "Resets -") && w.meter.label === `${providerName} ${w.labelText.toLowerCase()} allowance used`, `${where}: the detail holds the window's label and figures and nothing else`, w.parts.join(", "));
        if (want.stale) check(/, stale, read .+ ago$/.test(w.meter.valueText), `${where}: the meter's reading ends with how old the stale reading is`, w.meter.valueText);
        // The focusable dial's description, as Chrome computed it, carries this window's reading word for word.
        check((said[id]?.description ?? "").includes(`${w.labelText}: ${w.meter.valueText}`), `${where}: the focusable dial's description carries this window's reading word for word`, `${w.labelText}: ${w.meter.valueText}`);
        // Colour. At or under pace the window is in the provider's brand colour; over pace it is yellow, and red once
        // the overrun has taken more than half the room there was at the pace line, or the allowance is spent. A stale
        // reading and one with no reset time are muted. Every part drawn in the window's colour is that one colour.
        const colour = { brand: brandColour[id], yellow: rgb(YELLOW), red: rgb(RED), muted: rgb(MUTED) }[want.tone];
        check(a.tone === want.tone && a.colours.length > 0 && a.colours.every((c) => c === colour), `${where}: the window is drawn ${want.tone === "brand" ? `in ${providerName}'s brand colour` : want.tone === "muted" ? "muted" : want.tone}${want.overrun === undefined ? "" : ` (overrun ${(want.overrun * 100).toFixed(1)}% of the room at the pace line)`}`, `tone ${a.tone}, painted ${[...new Set(a.colours)].join(" ")}, wanted ${colour}`);
        if (isLead) check(shown.figureTone === want.tone && shown.figureBackground === (want.tone === "yellow" || want.tone === "red" ? colour : rgb("#020617")), `${where}: the figure's window ${want.tone === "yellow" || want.tone === "red" ? `is ${want.tone} too` : "carries no warning colour"}`, `${shown.figureBackground}`);
      }
    }
    // No allotment is derived: nothing in the tracker, shown or hidden, states tokens "of" a cap, tokens left or a cap.
    const allotment = t.said.filter((line) => /\bof\s+~?[\d.,]+\s*[kM]?\s*(tokens|allowance)|tokens (left|remaining)|\bcap\b|allotment/i.test(line));
    check(allotment.length === 0, `${tag}: no token cap, allotment or tokens-left figure appears`, allotment.join(" | "));
    if (name === "mixed") {
      const fable = t.providers[0].windows.find((w) => w.key === "seven_day_fable");
      const fableArc = t.providers[0].arcs.find((a) => a.key === "seven_day_fable");
      check(fable && fableArc && fable.used === "112.4% used" && fable.meter.max === "112.4" && fableArc.fillShare <= 1.001 && fableArc.pegged, `${tag}: use past 100% keeps the provider's figure, a full arc and the end-stop block`, fable ? `${fable.used}, fill ${(fableArc.fillShare * 100).toFixed(0)}%` : "missing");
      check(t.providers[0].arcs[0].pace === "over" && !!t.providers[0].arcs[0].flare && t.providers[1].arcs[0].stale === "true" && t.providers[1].arcs[0].segmented && t.providers[1].arcs[0].pace === "under" && !t.providers[1].arcs[0].flare, `${tag}: Claude is drawn over pace and the old Codex reading is drawn under pace and stale`);
      // The provider's long figure (37.91723847389221) is given to one decimal place in the detail and as the meter's value.
      const gemini = t.providers[2].windows.find((w) => w.key === "gemini-weekly");
      check(gemini?.used === "37.9% used" && gemini.meter.now === "37.9" && t.providers[2].figure === "37.9%", `${tag}: a figure reported with fourteen decimals is given to one, on the face, in the detail and as the meter's value`, gemini ? `${gemini.used}, aria-valuenow ${gemini.meter.now}` : "missing");
    }
    if (name === "expired") {
      // Real zero use, beside the states that are not zero: a solid track with a pin and "0%".
      const zero = t.providers[0];
      check(zero.figure === "0%" && zero.arcs[0].fillShare === 0 && zero.arcs[0].pinShare !== null && zero.arcs[0].trackDash === "none" && !zero.arcs[0].hollow && zero.noMeterRing === 0 && !!zero.needle && Math.abs(zero.needle.share) < 0.02 && !zero.needle.outline, `${tag}: zero use is a solid empty track with a pin, a solid needle on the zero stop and the figure 0%`, `"${zero.face}"`);
    }

    // Hover and focus bring the figures up, inside the panel and clear of the dial they describe.
    const details = (out.details = {});
    for (const p of name === "live" || name === "mixed" || name === "expired" ? PROVIDERS : PROVIDERS.slice(0, 1)) {
      const rest = await readDetail(p.id);
      let hovered = null;
      if (!vp.mobile) {
        await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: rest.gaugeCentre.x, y: rest.gaugeCentre.y });
        await settle();
        hovered = await readDetail(p.id);
        await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
        await settle();
        const left = await readDetail(p.id);
        check(!rest.shown && rest.hidden && hovered.shown && !left.shown && left.hidden, `${tag}: ${p.id}'s detail shows while the pointer is on the dial and goes when it leaves`, `shown ${rest.shown}, ${hovered.shown}, ${left.shown}`);
      } else {
        // A phone has no pointer to hover with: a tap on the dial is what brings the detail up.
        const touch = [{ x: Math.round(rest.gaugeCentre.x), y: Math.round(rest.gaugeCentre.y) }];
        await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: touch });
        await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await until(`document.activeElement === document.querySelector('#station-core [data-provider="${p.id}"] .allowance-dial')`, 10_000);
        await settle();
        hovered = await readDetail(p.id);
        // And a tap elsewhere (the panel's title) puts it away.
        const away = await evalJs(`(() => { const r = document.querySelector('#station-core h3').getBoundingClientRect(); return [{ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }]; })()`);
        await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: away });
        await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await until(`document.activeElement !== document.querySelector('#station-core [data-provider="${p.id}"] .allowance-dial')`, 10_000);
        await settle();
        const left = await readDetail(p.id);
        check(!rest.shown && hovered.focused && hovered.shown && !left.focused && !left.shown && left.hidden, `${tag}: a tap on ${p.id}'s dial brings its detail up and a tap elsewhere puts it away`, `shown ${rest.shown}, ${hovered.shown}, ${left.shown}; dial focused ${hovered.focused}, then ${left.focused}`);
      }
      await evalJs(`(document.querySelector('#station-core [data-provider="${p.id}"] .allowance-dial').focus(), true)`);
      await settle();
      const focused = await readDetail(p.id);
      details[p.id] = { rest, hovered, focused };
      check(focused.focused && focused.shown && focused.insidePanel && focused.clearOfDial, `${tag}: ${p.id}'s detail shows on focus, inside the panel and clear of its dial`, `${focused.box.width}x${focused.box.height}px at ${focused.box.left},${focused.box.top}`);
      // With the dial focused, the one focused node in Chrome's accessibility tree is that dial, and it carries the
      // reading: each window's figures as its meter speaks them, and the token figure the detail shows. The detail is
      // open now, so its meters are in the tree: one per window, by name, holding the figure to one decimal place.
      const atFocus = await readSpoken();
      const onDial = atFocus.dom.providers.find((x) => x.id === p.id) ?? null;
      const axFocused = atFocus.ax.focused;
      const tokensShown = t.providers.find((x) => x.id === p.id).detail.measured;
      details[p.id].accessible = { focused: axFocused, describedBy: onDial?.describedBy ?? null, meters: onDial?.meters ?? null, consistent: atFocus.consistent, ...(atFocus.consistent ? {} : { domBefore: atFocus.domBefore, dom: atFocus.dom }) };
      check(atFocus.consistent, `${tag}: with ${p.id}'s dial focused, the DOM held still while the accessibility tree was read`, spokenSeen(atFocus));
      check(!!onDial && onDial.focused && axFocused.length === 1 && axFocused[0].role === "group" && axFocused[0].name === `${p.name} weekly allowance` && axFocused[0].description.length > 0 && axFocused[0].description === describedText(onDial)
        && onDial.meters.every((meter) => axFocused[0].description.includes(`: ${meter.now}% used, `) && axFocused[0].description.includes(meter.valueText))
        && (tokensShown === null || axFocused[0].description.endsWith(` ${tokensShown}`)),
        `${tag}: with ${p.id}'s dial focused, the focused node in the accessibility tree is that dial, described by the percentages, the readings and today's tokens`, axFocused.length ? axFocused.map((x) => `${x.role} "${x.name}": "${x.description}"`).join(" | ") : "no focused node in the accessibility tree");
      const inTree = (onDial?.meters ?? []).map((meter) => ({ meter, nodes: atFocus.ax.meters.filter((x) => x.name === meter.name) }));
      check(!!onDial && atFocus.ax.meters.filter(isTrackerMeter).length === onDial.meters.length && inTree.every(({ meter, nodes }) => nodes.length === 1 && /^\d+(\.\d)?$/.test(meter.now) && axValueIs(nodes[0].value, Number(meter.now)) && (!AX_REPORTS_VALUE_TEXT || nodes[0].valueText === meter.valueText)),
        `${tag}: with ${p.id}'s detail open, the accessibility tree has one meter per weekly window, each holding its figure to one decimal place`, inTree.map(({ meter, nodes }) => `"${meter.name}" aria-valuenow ${meter.now}, tree ${nodes.map((x) => x.value).join(",") || "absent"}`).join("; ") || `${atFocus.ax.meters.length} meter(s) in the tree`);
      if (name !== "unreported") details[p.id].shot = await shotOf(vp, "#station-core", `${name}-${vp.name}-detail-${p.id}.png`);
      await evalJs(`(document.activeElement?.blur(), true)`);
      await settle();
      check(!(await readDetail(p.id)).shown, `${tag}: ${p.id}'s detail goes when focus leaves`);
    }

    if (name === "live") {
      // Today's tokens are in the detail as a bare figure under a short label, and agree with /api/token-usage.
      const fmt = (n) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(0)}k` : String(n));
      const amount = (figure) => { const m = /^~?([\d.]+)([kM]?)$/.exec(figure ?? ""); return m ? Number(m[1]) * { "": 1, k: 1_000, M: 1_000_000 }[m[2]] : NaN; };
      const measured = { claude: tokenUsage.today?.claudeCode, codex: tokenUsage.today?.codex };
      const shownMeasured = Object.fromEntries(t.providers.map((p) => [p.id, p.detail.measured ? `${p.detail.measuredLabel} ${p.detail.measured}` : null]));
      console.log(`CHECK_NOTE  ${tag}: today's tokens in the detail ${JSON.stringify(shownMeasured)}; /api/token-usage a moment later claude ${measured.claude} codex ${measured.codex}`);
      // The route only counts up through a day and was read after the page, so the page's figure is at most the later read's.
      check(["claude", "codex"].every((id) => { const p = t.providers.find((x) => x.id === id); return p.detail.measuredLabel === "Tokens today" && Number.isFinite(measured[id]) && amount(p.detail.measured) <= amount(fmt(measured[id])); }), `${tag}: Claude's and Codex's details give today's tokens as a bare figure, no more than /api/token-usage reads a moment later`, `${JSON.stringify(shownMeasured)}; later claude ${fmt(measured.claude ?? 0)} codex ${fmt(measured.codex ?? 0)}`);
      check([null, "Estimated today"].includes(t.providers[2].detail.measuredLabel), `${tag}: Antigravity's figure, an estimate, is labelled as one and never as a token count`, String(shownMeasured.antigravity));
      check(t.providers.every((p) => !/measured|estimated/i.test(p.face)), `${tag}: no token count is on a dial's face`, t.providers.map((p) => `"${p.face}"`).join(", "));
      out.measuredExpected = { claude: measured.claude == null ? null : fmt(measured.claude), codex: measured.codex == null ? null : fmt(measured.codex) };

      // The orb's activity modal states the core's state.
      await evalJs(`(document.querySelector('#station-core .praxis-core-presence > button').click(), true)`);
      const opened = await until(`[...document.querySelectorAll('[role="dialog"]')].some((d) => /core activity/i.test(d.innerText) && d.querySelector('[data-core-state]'))`, 15_000);
      const modal = await evalJs(`(() => { const d = [...document.querySelectorAll('[role="dialog"]')].find((x) => /core activity/i.test(x.innerText)); const s = d?.querySelector('[data-core-state]'); return s ? { state: s.dataset.coreState, text: s.innerText.replace(/\\s+/g, ' ').trim() } : null; })()`);
      check(opened && modal?.state === core.orb.state && modal.text.includes(core.orb.state), `${tag}: the orb's activity modal states the core's state`, modal ? modal.text : "no state in the modal");
      await painted();
      const { result } = await send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(path.join(OUT, `live-${vp.name}-activity-modal.png`), Buffer.from(result.data, "base64"));
      await evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) || true`);
      check(await until(`![...document.querySelectorAll('[role="dialog"]')].some((d) => /core activity/i.test(d.innerText))`, 10_000), `${tag}: the modal closes again`);

      // Reduced motion: the fill, the pin and the needle do not ease. (The detail no longer fades: it is shown or hidden.)
      const moving = `[...document.querySelectorAll('#station-core .allowance-fill, #station-core .allowance-pin, #station-core .allowance-needle')].map((el) => getComputedStyle(el).transitionDuration)`;
      const motion = await evalJs(moving);
      await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      await painted();
      const reduced = await evalJs(moving);
      await send("Emulation.setEmulatedMedia", { features: [] });
      check(motion.length > 0 && motion.every((d) => parseFloat(d) > 0) && reduced.length === motion.length && reduced.every((d) => parseFloat(d) === 0), `${tag}: the dials ease by default and do not move under prefers-reduced-motion`, `default ${[...new Set(motion)].join(",")}; reduced ${[...new Set(reduced)].join(",")}`);
    }
    if (COLOUR_STATES.some(([state]) => state === name)) {
      // The tracker alone, at a finer scale, for the colour-states frame.
      out.trackerShot = await shotOf({ ...vp, scale: CROP_SCALE }, "#station-core .allowance-tracker", `${name}-${vp.name}-tracker.png`);
      await send("Emulation.setDeviceMetricsOverride", { width: vp.width, height: vp.height, deviceScaleFactor: vp.scale, mobile: vp.mobile });
      await painted();
    }
    // Last, because it takes the tracker's rules out of the page: the same panel without them. Measured against the
    // panel as it stands now, styled, so both reads are of the same moment.
    await withoutTrackerRules(vp, name, tag, await evalJs(READ_CORE), out);
  }
  if (AFTER) report[`colourStates-${vp.name}`] = await colourStatesFrame(vp);
}
check(exceptions.length === 0, "no uncaught page exception during the run", exceptions.slice(0, 3).join(" | "));

report.failures = failures;
fs.writeFileSync(path.join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
ws.close();
await teardown();
console.log(failures.length ? `CHECK_RESULT fail (${failures.length}): ${failures.join("; ")}` : `CHECK_RESULT pass (${LABEL}); screenshots, usage state and report.json in ${OUT}`);
process.exit(failures.length ? 1 : 0);
