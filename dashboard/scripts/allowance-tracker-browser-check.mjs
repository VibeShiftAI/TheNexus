#!/usr/bin/env node
/**
 * Real-browser check for task 3959c675 (2026-12-03): the Praxis Core panel has
 * no Now indicator, and a weekly token allowance tracker for Claude, Codex and
 * Antigravity sits under the orb.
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
 * CHECK_LABEL=after (default) asserts the new behaviour. CHECK_LABEL=before
 * with CHECK_DASHBOARD=<baseline>/dashboard photographs the live scenario on
 * the old tree and records what the panel said.
 *
 *   node scripts/allowance-tracker-browser-check.mjs
 *   CHECK_LABEL=before node scripts/allowance-tracker-browser-check.mjs   (on the old tree)
 *
 * Env: CHECK_LABEL, CHECK_DASHBOARD, CHECK_OUT (evidence/3959c675),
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
const OUT = path.join(path.resolve(process.env.CHECK_OUT || path.join(NEXUS, "evidence/3959c675")), LABEL);
const REAL_PRAXIS = process.env.CHECK_PRAXIS || "http://127.0.0.1:54322";
const CHROME = [process.env.CHECK_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/usr/bin/google-chrome"]
  .filter(Boolean).find((p) => fs.existsSync(p));
if (!CHROME) { console.error("No Chrome binary found; set CHECK_CHROME."); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });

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
  { id: "claude", name: "Claude" },
  { id: "codex", name: "Codex" },
  { id: "antigravity", name: "Antigravity" },
];
const windowKey = (m) => m.windowId ?? String(m.windowMinutes);
const span = (ms) => {
  const d = Math.floor(ms / 86_400_000), h = Math.floor((ms % 86_400_000) / 3_600_000), m = Math.floor((ms % 3_600_000) / MINUTE);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m` : "<1m";
};
const percent = (p) => `${Math.round(p * 10) / 10}%`;
/** The figures one weekly reading should show when the page read it at `asOf`. */
function expectWindow(m, asOf) {
  const windowMs = m.windowMinutes * MINUTE;
  if (m.resetsAt !== null && m.resetsAt <= asOf) return { expired: true };
  const stale = asOf - m.ts > windowMs / 100;
  if (m.resetsAt === null) return { used: `${percent(m.usedPercent)} used`, elapsed: null, left: null, pace: "unknown", stale };
  const elapsed = Math.min(100, Math.max(0, (1 - (m.resetsAt - asOf) / windowMs) * 100));
  const points = Math.round(m.usedPercent - elapsed);
  return {
    used: `${percent(m.usedPercent)} used`, elapsed: `${Math.round(elapsed)}% of week`, left: `${span(m.resetsAt - asOf)} left`,
    pace: points < 0 ? "under" : points > 0 ? "over" : "on",
    paceText: points === 0 ? "on pace" : `${Math.abs(points)} ${Math.abs(points) === 1 ? "pt" : "pts"} ${points < 0 ? "under" : "over"} pace`,
    stale,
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
      claude: family([weekly({ windowId: "seven_day", windowLabel: "weekly", usedPercent: 2, resetsAt: now + 6.9 * DAY })]),
      codex: family([{ ts: now - 3 * HOUR, windowMinutes: WEEK_MINUTES, usedPercent: 91, resetsAt: now - 10 * MINUTE }]),
      antigravity: family([weekly({ windowId: "gemini-weekly", windowLabel: "Gemini Models weekly", usedPercent: 50, resetsAt: now + 3.5 * DAY })]),
    } };
  }
  throw new Error(`no fixture for ${name}`);
}
const SCENARIOS = AFTER ? ["live", "mixed", "unreported", "expired", "unavailable"] : ["live"];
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

/** Everything the assertions need from the Praxis Core panel, read in one pass. */
const READ_CORE = `(() => {
  const core = document.querySelector('#station-core');
  if (!core) return null;
  const rect = (el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) }; };
  const text = (el, sel) => { const hit = el.querySelector(sel); return hit ? hit.innerText.replace(/\\s+/g, ' ').trim() : null; };
  const header = core.querySelector('h3')?.parentElement?.parentElement ?? null;
  const orb = core.querySelector('.praxis-core-presence > button');
  const tracker = core.querySelector('.allowance-tracker');
  const terminal = core.querySelector('.praxis-core-presence')?.nextElementSibling ?? null;
  const leafTexts = [...core.querySelectorAll('*')].filter((el) => el.children.length === 0).map((el) => el.textContent.trim());
  return {
    headerText: header ? header.innerText.replace(/\\s+/g, ' ').trim() : null,
    nowLabel: leafTexts.includes('Now'),
    coreLabel: text(core, '.praxis-core-label'), coreSummary: text(core, '.praxis-core-summary'),
    columnText: text(core, '.praxis-core-presence'),
    orb: orb ? { box: rect(orb), aria: orb.getAttribute('aria-label'), state: orb.dataset.coreState ?? null, canvasAria: orb.querySelector('[role="img"]')?.getAttribute('aria-label') ?? null } : null,
    column: core.querySelector('.praxis-core-presence') ? rect(core.querySelector('.praxis-core-presence')) : null,
    terminal: terminal ? rect(terminal) : null, station: rect(core),
    tiles: [...core.querySelectorAll('.praxis-core-presence a[href]')].map((a) => a.innerText.replace(/\\s+/g, ' ').trim()),
    tracker: tracker ? {
      box: rect(tracker), state: tracker.dataset.state, asOf: Number(tracker.dataset.asOf) || null, aria: tracker.getAttribute('aria-label'),
      text: tracker.innerText.replace(/\\s+/g, ' ').trim(),
      minFontPx: Math.min(...[...tracker.querySelectorAll('*')].filter((el) => el.children.length === 0 && el.textContent.trim()).map((el) => parseFloat(getComputedStyle(el).fontSize))),
      providers: [...tracker.querySelectorAll('[data-provider]')].map((p) => ({
        id: p.dataset.provider, meter: p.dataset.meter, name: text(p, '.allowance-provider-name'), measured: text(p, '.allowance-measured'), note: text(p, '.allowance-note'), box: rect(p),
        logo: (() => { const l = p.querySelector('[data-logo]'); return l ? (l.tagName === 'IMG' ? l.complete && l.naturalWidth > 0 : true) : false; })(),
        text: p.innerText.replace(/\\s+/g, ' ').trim(),
        windows: [...p.querySelectorAll('[data-window]')].map((w) => {
          const meter = w.querySelector('[role="meter"]');
          const fill = w.querySelector('.allowance-fill');
          const tick = w.querySelector('.allowance-tick');
          const track = w.querySelector('.allowance-track');
          return {
            key: w.dataset.window, pace: w.dataset.pace, stale: w.dataset.stale, expired: w.dataset.expired ?? null, text: w.innerText.replace(/\\s+/g, ' ').trim(), box: rect(w),
            label: text(w, '.allowance-label'), used: text(w, '.allowance-used'), elapsed: text(w, '.allowance-elapsed'), left: text(w, '.allowance-left'), paceText: text(w, '.allowance-pace'), staleText: text(w, '.allowance-stale'),
            meter: meter ? { now: meter.getAttribute('aria-valuenow'), valueText: meter.getAttribute('aria-valuetext'), label: meter.getAttribute('aria-label') } : null,
            fillShare: fill && track ? fill.getBoundingClientRect().width / track.getBoundingClientRect().width : null,
            tickShare: tick && track ? (tick.getBoundingClientRect().left + tick.getBoundingClientRect().width / 2 - track.getBoundingClientRect().left) / track.getBoundingClientRect().width : null,
            fillTransition: fill ? getComputedStyle(fill).transitionDuration : null,
          };
        }),
      })),
    } : null,
    pageOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth, viewport: innerWidth,
  };
})()`;

const report = { label: LABEL, at: new Date().toISOString(), base: BASE, dashboard: DASHBOARD, praxis: REAL_PRAXIS, scenarios: {} };
// The tracker's ready states; before mode waits for the old panel's own tiles instead.
const TRACKER_SETTLED = `['ready', 'unavailable'].includes(document.querySelector('#station-core .allowance-tracker')?.dataset.state)`;
const TILES_SHOWN = `[...document.querySelectorAll('#station-core .praxis-core-presence a[href]')].some((a) => /Tokens today/i.test(a.innerText))`;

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
    const ready = AFTER ? await until(TRACKER_SETTLED) : true;
    await settle();
    const core = await evalJs(READ_CORE);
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
      console.log(`CHECK_NOTE  ${tag}: old panel header reads "${core.headerText}"; under the orb: "${core.coreLabel}" / "${core.coreSummary}"`);
      continue;
    }

    // 1. The Now indicator is gone from both places.
    check(!core.nowLabel && !/\bNow\b/.test(core.headerText ?? "Now"), `${tag}: the header row has no Now strip`, core.headerText);
    check(core.coreLabel === null && core.coreSummary === null, `${tag}: no state label or now-running line under the orb`, core.columnText?.slice(0, 80));
    // 5. The orb's state stays available to assistive technology.
    check(!!core.orb && !!core.orb.state && core.orb.aria?.includes(core.orb.state) && core.orb.canvasAria?.includes(core.orb.state), `${tag}: the orb button names the core's state for assistive technology`, core.orb ? `aria-label "${core.orb.aria}"` : "no orb");

    const t = core.tracker;
    if (!check(!!t, `${tag}: the allowance tracker is in the panel`)) continue;
    // 2. Under the orb, one entry each for Claude, Codex and Antigravity, in that order.
    check(t.box.top >= core.orb.box.bottom && t.box.left >= core.column.left && t.box.right <= core.column.right, `${tag}: the tracker sits under the orb, inside the core column`, `orb bottom ${core.orb.box.bottom}, tracker top ${t.box.top}`);
    check(JSON.stringify(t.providers.map((p) => p.id)) === JSON.stringify(PROVIDERS.map((p) => p.id)) && t.providers.every((p, i) => p.name === PROVIDERS[i].name && p.logo), `${tag}: one entry each for Claude, Codex and Antigravity, with the vendor mark`, t.providers.map((p) => `${p.id}:${p.name}`).join(", "));
    // 6. Legible and inside the page at this width.
    check(core.pageOverflowX <= 0, `${tag}: the page does not scroll sideways`, `overflow ${core.pageOverflowX}px at ${core.viewport}px`);
    const outside = t.providers.flatMap((p) => p.windows.filter((w) => w.box.left < t.box.left || w.box.right > t.box.right).map((w) => `${p.id}/${w.key}`));
    check(outside.length === 0 && t.box.right <= core.station.right, `${tag}: every tracker row lies inside the tracker`, outside.join(", ") || `tracker ${t.box.width}px wide`);
    // 10px is the smallest text the bridge stations draw data in (globals.css .dispatch-run, .dispatch-voice).
    check(t.minFontPx >= 10, `${tag}: tracker text stays at 10px or more`, `${t.minFontPx}px`);
    if (vp.name === "desktop") check(core.terminal && core.terminal.bottom >= core.column.bottom - 1, `${tag}: the viewscreen is as tall as the core column (no gap under it)`, core.terminal ? `column ${core.column.height}px, viewscreen ${core.terminal.height}px` : "no viewscreen");
    check(["Scheduled", "Done today", "Tokens today"].every((label) => core.tiles.some((tile) => tile.toLowerCase().startsWith(label.toLowerCase()))), `${tag}: the stat tiles are still there`, core.tiles.join(" | "));

    if (name === "unavailable") {
      check(t.state === "unavailable" && !/\d\s*%/.test(t.text) && t.providers.every((p) => p.meter === "unknown" && p.windows.length === 0), `${tag}: with usage state unreachable every provider reads unknown, with no percentage`, t.text.slice(0, 160));
      continue;
    }
    const asOf = t.asOf;
    // The stated read time falls after an answer was sent and before the next one.
    const next = serves[serves.indexOf(served) + 1];
    check(Number.isFinite(asOf) && !!served && served.capturedAt <= asOf && (!next || asOf < next.capturedAt), `${tag}: the tracker's stated read time is the moment it received the usage state it shows`, asOf && served ? `read ${new Date(asOf).toISOString()}, answer sent ${new Date(served.capturedAt).toISOString()} (${serves.indexOf(served) + 1} of ${serves.length})` : "none");
    out.expected = {};
    for (const { id } of PROVIDERS) {
      const family = state.families?.[id];
      const shown = t.providers.find((p) => p.id === id);
      const weekly = (family?.rateLimits ?? []).filter((m) => m.windowMinutes === WEEK_MINUTES);
      const others = (family?.rateLimits ?? []).filter((m) => m.windowMinutes !== WEEK_MINUTES);
      if (!weekly.length) {
        // 4. An unreported meter is unknown, never a zero.
        check(shown.meter === "unreported" && shown.windows.length === 0 && !/\d\s*%/.test(shown.text) && /no weekly/i.test(shown.note ?? ""), `${tag}: ${id} reports no weekly meter and reads as unreported, with no percentage`, shown.text);
        continue;
      }
      check(shown.meter === "reported" && shown.windows.length === weekly.length && weekly.every((m) => shown.windows.some((w) => w.key === windowKey(m))), `${tag}: ${id} shows each weekly window the provider reported and no other`, `${shown.windows.map((w) => w.key).join(", ")} of ${weekly.map(windowKey).join(", ")}${others.length ? ` (not weekly: ${others.map(windowKey).join(", ")})` : ""}`);
      for (const m of weekly) {
        const w = shown.windows.find((x) => x.key === windowKey(m));
        if (!w) continue;
        const want = expectWindow(m, asOf);
        out.expected[`${id}/${windowKey(m)}`] = { reported: { usedPercent: m.usedPercent, resetsAt: m.resetsAt, ts: m.ts }, want, shown: { used: w.used, elapsed: w.elapsed, left: w.left, pace: w.paceText, stale: w.staleText } };
        const where = `${tag}: ${id} ${windowKey(m)}`;
        if (want.expired) {
          // 4. A reading from a window that has since reset is not shown as the current use.
          check(w.expired === "true" && w.used === null && w.left === null && w.pace === "unknown" && /reset/i.test(w.text) && w.fillShare === null, `${where}: a reading whose reset time has passed is shown as awaiting a new reading, not as current use`, w.text);
          continue;
        }
        // 2 and 3. The provider's percentage, the share of the week elapsed, the time left, the pace.
        check(w.used === want.used, `${where}: shows the provider's used percentage`, `"${w.used}" for ${m.usedPercent}`);
        check(w.meter && Number(w.meter.now) === m.usedPercent && Math.abs(w.fillShare - Math.min(100, m.usedPercent) / 100) < 0.02, `${where}: the bar is filled to the used percentage`, `fill ${(w.fillShare * 100).toFixed(1)}%`);
        if (want.elapsed === null) {
          // 4. No reported reset: no elapsed share, no time left, no pace, and no tick.
          check(w.elapsed === null && w.left === null && w.pace === "unknown" && w.tickShare === null && /reset time not reported/i.test(w.text) && !/\bleft\b/.test(w.text), `${where}: with no reported reset time, the week share, time left and pace read as unknown`, w.text);
        } else {
          check(w.elapsed === want.elapsed, `${where}: shows the share of the weekly window elapsed`, `"${w.elapsed}"`);
          check(w.left === want.left, `${where}: shows the time left until the reported reset`, `"${w.left}" for reset ${new Date(m.resetsAt).toISOString()}`);
          check(w.pace === want.pace && w.paceText === want.paceText, `${where}: says whether use is ahead of or behind the week`, `"${w.paceText}"`);
          const elapsedShare = Math.min(1, Math.max(0, 1 - (m.resetsAt - asOf) / (WEEK_MINUTES * MINUTE)));
          check(w.tickShare !== null && Math.abs(w.tickShare - elapsedShare) < 0.02, `${where}: the pace tick stands at the elapsed share of the week`, `tick ${(w.tickShare * 100).toFixed(1)}%, elapsed ${(elapsedShare * 100).toFixed(1)}%`);
        }
        // 4. Stale exactly when the reading is older than one percent of its window.
        check((w.stale === "true") === want.stale && (want.stale ? /stale/i.test(w.staleText ?? "") : w.staleText === null), `${where}: ${want.stale ? "an old reading is marked stale with its age" : "a current reading is not marked stale"}`, w.staleText ?? `read ${span(asOf - m.ts)} before the page`);
      }
    }
    // No allotment is derived: the tracker never states tokens "of" a cap or tokens left.
    check(!/\bof\s+~?[\d.,]+\s*[kM]?\s*(tokens|allowance)|tokens (left|remaining)|\bcap\b|allotment/i.test(t.text), `${tag}: no token allotment or tokens-left figure appears`, t.text.slice(0, 120));
    if (name === "mixed") {
      const fable = t.providers[0].windows.find((w) => w.key === "seven_day_fable");
      check(fable && fable.used === "112.4% used" && fable.fillShare <= 1.001, `${tag}: use past 100% keeps the provider's figure and a full bar`, fable ? `${fable.used}, fill ${(fable.fillShare * 100).toFixed(0)}%` : "missing");
      check(t.providers[0].windows[0].pace === "over" && t.providers[1].windows[0].stale === "true", `${tag}: Claude reads over pace and the old Codex reading reads stale`);
    }

    if (name === "live") {
      // Measured tokens sit beside the meters, labelled, and match /api/token-usage.
      const fmt = (n) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(0)}k` : String(n));
      const measured = { claude: tokenUsage.today?.claudeCode, codex: tokenUsage.today?.codex };
      const shownMeasured = Object.fromEntries(t.providers.map((p) => [p.id, p.measured]));
      // The token route keeps counting while the page is open; accept the figure before or after the page's read.
      console.log(`CHECK_NOTE  ${tag}: measured today on the page ${JSON.stringify(shownMeasured)}; /api/token-usage a moment later claude ${measured.claude} codex ${measured.codex}`);
      check(["claude", "codex"].every((id) => /measured/i.test(shownMeasured[id] ?? "") && /today/i.test(shownMeasured[id])), `${tag}: Claude and Codex show token counts labelled as measured today`, JSON.stringify(shownMeasured));
      check(!/measured/i.test(shownMeasured.antigravity ?? ""), `${tag}: Antigravity's figure is never labelled measured (only an estimate exists)`, String(shownMeasured.antigravity));
      out.measuredExpected = { claude: measured.claude == null ? null : fmt(measured.claude), codex: measured.codex == null ? null : fmt(measured.codex) };

      // 5. The orb's activity modal states the core's state.
      await evalJs(`(document.querySelector('#station-core .praxis-core-presence > button').click(), true)`);
      const opened = await until(`[...document.querySelectorAll('[role="dialog"]')].some((d) => /core activity/i.test(d.innerText) && d.querySelector('[data-core-state]'))`, 15_000);
      const modal = await evalJs(`(() => { const d = [...document.querySelectorAll('[role="dialog"]')].find((x) => /core activity/i.test(x.innerText)); const s = d?.querySelector('[data-core-state]'); return s ? { state: s.dataset.coreState, text: s.innerText.replace(/\\s+/g, ' ').trim() } : null; })()`);
      check(opened && modal?.state === core.orb.state && modal.text.includes(core.orb.state), `${tag}: the orb's activity modal states the core's state`, modal ? modal.text : "no state in the modal");
      await painted();
      const { result } = await send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(path.join(OUT, `live-${vp.name}-activity-modal.png`), Buffer.from(result.data, "base64"));
      await evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) || true`);
      check(await until(`![...document.querySelectorAll('[role="dialog"]')].some((d) => /core activity/i.test(d.innerText))`, 10_000), `${tag}: the modal closes again`);

      // 6. Reduced motion: the bar's fill does not animate.
      const motion = t.providers.flatMap((p) => p.windows.map((w) => w.fillTransition)).filter(Boolean);
      await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      await painted();
      const reduced = await evalJs(`[...document.querySelectorAll('#station-core .allowance-fill, #station-core .allowance-tick')].map((el) => getComputedStyle(el).transitionDuration)`);
      await send("Emulation.setEmulatedMedia", { features: [] });
      check(motion.length > 0 && motion.every((d) => parseFloat(d) > 0) && reduced.length > 0 && reduced.every((d) => parseFloat(d) === 0), `${tag}: the bars ease by default and do not move under prefers-reduced-motion`, `default ${[...new Set(motion)].join(",")}; reduced ${[...new Set(reduced)].join(",")}`);
    }
  }
}
check(exceptions.length === 0, "no uncaught page exception during the run", exceptions.slice(0, 3).join(" | "));

report.failures = failures;
fs.writeFileSync(path.join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
ws.close();
await teardown();
console.log(failures.length ? `CHECK_RESULT fail (${failures.length}): ${failures.join("; ")}` : `CHECK_RESULT pass (${LABEL}); screenshots, usage state and report.json in ${OUT}`);
process.exit(failures.length ? 1 : 0);
