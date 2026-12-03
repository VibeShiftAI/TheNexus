#!/usr/bin/env node
/**
 * Real-browser check for task 1143ee5d (2026-12-03): Tactical sits beside Ops
 * as its companion, a dispatch flies from its task on Tactical to the Ops hub
 * and on to the executor that holds the run, and the PRAXIS CHAT heartbeat
 * loops without a seam.
 *
 * Extended for task bf889b8a (2026-12-03): Tactical is on the left of Ops
 * (above it on the phone) and the Ops hub on the left of its map, so the
 * flight is checked to run left to right the whole way, from the right edge of
 * the task's row to the run node; and every Tactical row, Ops run node, queue
 * entry and flight tag is checked to wear its task's slot tag in the colour of
 * the task's stage, with the stage in words, and no tag for a task Praxis has
 * not numbered. The slot numbers are fixture numbers served the way Praxis
 * serves them (`slotNumbers` on dispatch state, `slotNumber` on runs and queue
 * entries); two dispatched tasks are left without a number on purpose.
 *
 * No real dispatch is made. The dispatch is a fixture event, driven through
 * the same code path a real one takes: a stand-in for Praxis (in this
 * process) answers /api/dispatch/state from a table this script edits and
 * serves /stream, the SSE feed the Nexus relay consumes. The script adds a
 * CLI queue entry, then a registry run in phase `dispatching`, then sends the
 * executor's `task.started` frame, exactly the three signals
 * lib/dispatch-flights.ts reads. The dashboard under test is unmodified.
 *
 * One foreground process owns the stack and tears it down by process group
 * (the pattern of scripts/ops-graphic-browser-check.mjs):
 *   - the Praxis stand-in;
 *   - a throwaway Nexus API (this checkout's server/server.js) on a temporary
 *     SQLite database seeded with one project and its tasks;
 *   - `next dev --webpack` on an OS-assigned port, dist dir .next-verify-flight;
 *   - headless Chrome over CDP; connections to localhost:4000 are mapped to
 *     the throwaway API.
 * Nothing here reads or writes the live board, the live Praxis or nexus.db.
 *
 * No step waits a fixed time: readiness comes from the children's own lines,
 * page states from a DOM observer (its limit is a failure bound), and the
 * heartbeat is sampled against its own animation clock.
 *
 * A recorder is installed in the page before any of its scripts run. It logs
 * every flight group added to the flight layer, its phases, the path of each
 * leg and the head's position on every frame; every entrance animation; and
 * every strike beat on the chat trace. The assertions read that log.
 *
 * The dispatch is run six times: on the desktop for a launch the page never
 * saw being prepared (a queued task the board shows no row for, its registry
 * run and frame arriving before any board change), then prepared and launched
 * in full, with the executor's wire withheld, and under reduced motion; and
 * on the phone at its own 390x844, once with the screen on Ops and once with
 * it on the task's row on Tactical. The phone recordings and stills of the
 * flight are of that screen as it is, not of a taller capture.
 *
 * One step injects a fault in the page (not in the code under test): it
 * renames the `data-wires` attribute of one executor before a launch, so the
 * particle finds no wire for that executor and must wait at the hub; the
 * attribute is put back and the particle must then take that wire.
 *
 *   node scripts/tactical-flight-browser-check.mjs
 *
 * Env: CHECK_OUT (docs/reviews/2026-12-03-tactical-ops-swap-slot-stage-evidence),
 * CHECK_CHROME, CHECK_FFMPEG, CHECK_KEEP_FRAMES=1 (keep every recorded frame
 * as JPEG). Writes PNG stills, an MP4 recording and a contact sheet of frames
 * for each sequence (the frames themselves when there is no ffmpeg), and
 * report.json; exits 1 on any failed assertion.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const NEXUS = path.resolve(here, "..", "..");
const DASHBOARD = path.join(NEXUS, "dashboard");
const OUT = path.resolve(process.env.CHECK_OUT || path.join(NEXUS, "docs/reviews/2026-12-03-tactical-ops-swap-slot-stage-evidence"));
const CHROME = [process.env.CHECK_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/usr/bin/google-chrome"]
  .filter(Boolean).find((p) => fs.existsSync(p));
if (!CHROME) { console.error("No Chrome binary found; set CHECK_CHROME."); process.exit(2); }
const FFMPEG = [process.env.CHECK_FFMPEG, "/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"].filter(Boolean).find((p) => fs.existsSync(p)) ?? null;
fs.mkdirSync(OUT, { recursive: true });

// The two widths the repo's layout audit covers (scripts/responsive-audit.mjs).
const DESKTOP = { name: "desktop", width: 1440, height: 900, scale: 1, mobile: false };
const PHONE = { name: "phone", width: 390, height: 844, scale: 2, mobile: true };

const failures = [];
const check = (ok, label, detail) => {
  console.log(`${ok ? "CHECK_OK  " : "CHECK_FAIL"} ${label}${detail ? ` :: ${detail}` : ""}`);
  if (!ok) failures.push(label);
  return ok;
};
const note = (text) => console.log(`CHECK_NOTE  ${text}`);

// ── the Praxis stand-in: dispatch state from a table, and the event stream ──
const fixture = { runs: [], queue: [] };
/** Slot numbers by task id, filled once the board is seeded: what Praxis's day ledger would hold. A task not listed has no number. */
const SLOT = {};
/** A run or queue entry as Praxis sends it: carrying its task's number when the task has one. */
const numbered = (entry) => { const n = SLOT[entry.taskId?.replace(/^qa--/, "")]; return n == null ? entry : { ...entry, slotNumber: n }; };
const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const streams = new Set();
const iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();
/** Send one frame down the stream the Nexus relay holds open, as Praxis does. */
function emit(type, body) {
  const event = { type, at: iso(), eventId: randomUUID(), ...body };
  for (const res of streams) res.write(`id: ${event.eventId}\nevent: ${type}\ndata: ${JSON.stringify(event)}\n\n`);
  return event;
}
const EXECUTORS = ["claude-code", "codex", "antigravity", "openrouter"];
function dispatchState() {
  const active = fixture.runs.filter((r) => r.status === "active");
  const limit = 10;
  const occupancy = Object.fromEntries(EXECUTORS.map((e) => [e, { active: active.filter((r) => r.executor === e).length, slots: null, free: limit - active.length }]));
  return {
    antigravity: { bridge: null, active: 0, pending: 0, queue: [] }, dispatchLog: [], cron: [],
    executors: {
      runs: fixture.runs.map(numbered), sessions: [], history: [], cliQueue: fixture.queue.map(numbered), workers: { available: true, workers: [] },
      cliConcurrency: { limit, burst: false, reason: "fixture state for the dispatch flight check", slots: {}, active: active.length, free: limit - active.length, occupancy, queued: fixture.queue.length },
      dispatchedToday: { total: fixture.runs.length, failed: 0 },
      posture: { mode: "nominal", available: ["claude-code", "codex", "antigravity"], suspended: [], crossExecutorQaPossible: true, summary: "fixture", since: iso(-36e6) },
    },
    localLlm: { worker: { paused: false }, counts: {}, jobs: [] },
    lmStudio: { reachable: true, models: [], loadedCount: 1, lastActivityAt: null },
    system: { memory: { totalBytes: 64 * 1024 ** 3, availBytes: 40 * 1024 ** 3, availPct: 62 } },
    slotNumbers: { day: localDay(), tasks: { ...SLOT } },
  };
}
const praxis = http.createServer((req, res) => {
  const url = new URL(req.url, "http://fixture");
  const json = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  if (req.method !== "GET") return json(405, { error: "the dispatch flight fixture is read-only" });
  if (url.pathname === "/stream") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    res.write(": fixture stream\n\n");
    streams.add(res);
    req.on("close", () => streams.delete(res));
    return;
  }
  if (url.pathname === "/api/dispatch/state") return json(200, dispatchState());
  if (url.pathname === "/api/council/sessions") return json(200, { sessions: [] });
  if (url.pathname === "/api/council/benches") return json(200, { benches: [] });
  return json(404, { error: "not in the dispatch flight fixture" });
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
  const logPath = path.join(os.tmpdir(), `nexus-dispatch-flight-${name}.txt`);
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

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nexus-dispatch-flight-")));
const distDir = ".next-verify-flight";
const restore = ["tsconfig.json", "next-env.d.ts"].map((name) => {
  const file = path.join(DASHBOARD, name);
  return { file, bytes: fs.existsSync(file) ? fs.readFileSync(file) : null };
});
async function teardown() {
  for (const res of streams) res.end();
  for (const { child, closed } of children.reverse()) {
    if (child.exitCode === null && child.signalCode === null) {
      try { process.kill(-child.pid, "SIGTERM"); } catch { try { child.kill("SIGTERM"); } catch { /* gone */ } }
    }
    await closed;
  }
  children.length = 0;
  praxis.closeAllConnections?.();
  await new Promise((resolve) => praxis.close(resolve));
  // next dev rewrites these two files for a custom dist dir; put the exact bytes back.
  for (const { file, bytes } of restore) { if (bytes) fs.writeFileSync(file, bytes); else fs.rmSync(file, { force: true }); }
  fs.rmSync(path.join(DASHBOARD, distDir), { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
}
const abort = async (message) => { console.error(message); await teardown(); process.exit(2); };
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => abort(`stopped by ${signal}`));
// A failed step must not leave the stack running: stop it, then report.
for (const event of ["unhandledRejection", "uncaughtException"]) process.once(event, (err) => abort(`the check stopped on an error: ${err?.stack ?? err}`));

// ── the board: one project, seeded through the db facade before the API starts ──
const dbPath = path.join(tmp, "nexus.db");
const projectDir = path.join(tmp, "project");
fs.mkdirSync(projectDir);
const SEED = [
  { key: "blocked", name: "Decide the retention window for review blobs", status: "blocked", priority: 3 },
  { key: "inflight", name: "Number the day's schedule slots", status: "in_progress", priority: 3 },
  { key: "desktop", name: "Rebuild the fleet system map", status: "todo", priority: 5 },
  { key: "phone", name: "Refresh the model registry fixture", status: "todo", priority: 5 },
  { key: "reduced", name: "Tidy the vault index projection", status: "todo", priority: 5 },
  { key: "hold", name: "Audit the landing page on a phone", status: "todo", priority: 5 },
  ...Array.from({ length: 4 }, (_, i) => ({ key: `later${i + 1}`, name: `Queued fixture task ${i + 1}`, status: "todo", priority: 1 })),
];
const seedScript = `
const db = require(${JSON.stringify(path.join(NEXUS, "db"))});
(async () => {
  const project = await db.upsertProject({ name: "dispatch-flight-check", description: "throwaway project for scripts/tactical-flight-browser-check.mjs", type: "tool", path: ${JSON.stringify(projectDir)}, tasks_list: [] });
  const out = {};
  for (const t of ${JSON.stringify(SEED)}) {
    const task = await db.createTask({ project_id: project.id, name: t.name, description: "verification fixture", status: t.status, priority: t.priority });
    out[t.key] = task.id;
  }
  process.stdout.write("SEEDED " + JSON.stringify({ project: project.id, tasks: out }) + "\\n");
  process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });`;
const emptyFleetEnv = path.join(tmp, "empty-fleet-env");
fs.writeFileSync(emptyFleetEnv, "");
const apiEnv = { ...process.env, NEXUS_DB_PATH: dbPath, NEXUS_CHAT_FILES_DIR: path.join(tmp, "chat-files"), NEXUS_REVIEW_BLOB_DIR: path.join(tmp, "review-blobs"), PRAXIS_URL, FLEET_ENV_PATH: emptyFleetEnv };
const seeded = spawnSync(process.execPath, ["-e", seedScript], { cwd: NEXUS, env: apiEnv, encoding: "utf8" });
const seedLine = seeded.stdout.split("\n").find((line) => line.startsWith("SEEDED "));
if (seeded.status !== 0 || !seedLine) await abort(`could not seed the temporary board: ${seeded.stderr || seeded.stdout}`);
const { tasks: TASK } = JSON.parse(seedLine.slice(7));
const titleOf = (key) => SEED.find((t) => t.key === key).name;
// The day's numbers, in the order the tasks would have joined the schedule. later1 (dispatched on the phone) and
// later4 (the last row "up next" shows on load) are left without one: a task Praxis has not numbered must show no tag anywhere.
const NUMBERED = ["blocked", "inflight", "desktop", "phone", "reduced", "hold", "later2", "later3"];
NUMBERED.forEach((key, i) => { SLOT[TASK[key]] = i + 1; });
const slotOfKey = (key) => (SLOT[TASK[key]] == null ? null : `S${SLOT[TASK[key]]}`);
/** The stages and their colours, as lib/slot-stage.ts defines them; the page is read against this table. */
const STAGE = {
  attention: ["needs you", "#fb7185"], waiting: ["waiting for a lane", "#fbbf24"], preparing: ["preparing", "#a3e635"], working: ["working", "#22d3ee"], review: ["in QA review", "#a78bfa"],
  idle: ["in progress, no live run", "#60a5fa"], queued: ["up next", "#94a3b8"], finished: ["run finished", "#2dd4bf"], passed: ["finished and passed", "#34d399"], failed: ["failed", "#ef4444"],
};
/** Every slot tag inside `scope`, as the page draws it: text, stage, the colour it is painted in, and its words. */
const READ_TAGS = (scope) => `[...document.querySelectorAll(${JSON.stringify(scope)} + ' .dispatch-run-slot')].map((el) => { const cs = getComputedStyle(el); const host = el.closest('[data-tactical-node], [data-run], a');
  return { tag: el.textContent, stage: el.dataset.slotStage ?? null, color: cs.color, set: el.style.getPropertyValue('--module-color'), spoken: el.getAttribute('aria-label'), title: el.getAttribute('title'),
    lane: el.closest('[data-lane]')?.dataset.lane ?? (el.closest('#tactical-attention-rows') ? 'attention' : el.closest('[data-run]') ? 'run' : el.closest('.dispatch-queue') ? 'queue' : null),
    task: host?.querySelector?.('a')?.getAttribute('href') ?? host?.getAttribute?.('href') ?? host?.dataset?.run ?? null, row: host?.innerText.replace(/\\s+/g, ' ').trim() ?? null }; })`;
const rgb = (hex) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;
/** True when the tag is drawn in its stage's colour and says "Slot N: <stage>" as its name and its title. */
const tagIs = (t, tag, stage) => !!t && t.tag === tag && t.stage === stage && t.color === rgb(STAGE[stage][1]) && t.spoken === `Slot ${tag.slice(1)}: ${STAGE[stage][0]}` && t.title === t.spoken;
const tagText = (t) => (t ? `${t.tag} ${t.stage} ${t.color} "${t.spoken}"` : "no tag");

const apiPort = await freePort();
const api = start("api", process.execPath, ["server/server.js"], { cwd: NEXUS, env: { ...apiEnv, PORT: String(apiPort) } }, /Local Nexus running on/);
try { await api.ready; } catch (err) { await abort(err.message); }
const API = `http://127.0.0.1:${apiPort}`;
console.log(`CHECK_API ${API} (temporary database with ${SEED.length} seeded tasks; Praxis stand-in ${PRAXIS_URL})`);

const devPort = await freePort();
const dev = start("next-dev", "npx", ["next", "dev", "--webpack", "-p", String(devPort)],
  { cwd: DASHBOARD, env: { ...process.env, NEXT_DIST_DIR: distDir, NEXUS_API_URL: API, NEXT_PUBLIC_API_URL: API } }, /\bReady in\b/);
try { await dev.ready; } catch (err) { await abort(err.message); }
const BASE = `http://localhost:${devPort}`;
console.log(`CHECK_BASE ${BASE}`);

const chrome = start("chrome", CHROME, [
  `--host-resolver-rules=MAP localhost:4000 127.0.0.1:${apiPort}, MAP 127.0.0.1:4000 127.0.0.1:${apiPort}`, "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${path.join(tmp, "chrome-profile")}`,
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

// ── the recorder, in the page before any of its scripts ──
const RECORDER = `(() => {
  const rec = (window.__rec = { flights: [], arrivals: [], launchFlashes: [], beats: 0, rings: 0 });
  const screenPoint = (path, at) => { const p = path.getPointAtLength(at); const m = path.getScreenCTM(); return { x: Math.round((p.x * m.a + p.y * m.c + m.e) * 10) / 10, y: Math.round((p.x * m.b + p.y * m.d + m.f) * 10) / 10 }; };
  const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
  const seenLegs = new WeakSet();
  const entryOf = (group) => rec.flights.find((f) => f.group === group);
  const notePhase = (entry) => { const phase = entry.group.dataset.phase; if (phase && entry.phases[entry.phases.length - 1] !== phase) entry.phases.push(phase); };
  const visit = (node) => {
    if (!(node instanceof Element)) return;
    if (node.matches('[data-flight]')) {
      const id = node.dataset.flight;
      const taskId = id.slice(0, id.lastIndexOf('@')).replace(/^qa--/, '');
      const origin = document.querySelector('[data-flight-origin="' + taskId + '"]') ?? document.querySelector('[data-flight-origin="board"]');
      const spoke = document.querySelector('.dispatch-map path[data-wire="spoke"]');
      const entry = { group: node, id, executor: node.dataset.executor, color: node.style.color, phases: [], legs: [], samples: [], held: false, removed: false,
        origin: box(origin), originKind: origin?.dataset.flightOrigin === 'board' ? 'board core' : origin?.closest('[data-lane]')?.dataset.lane ?? 'row', hub: spoke ? screenPoint(spoke, 0) : null,
        originStage: origin?.querySelector('a')?.dataset.stage ?? null, originText: origin?.innerText.replace(/\\s+/g, ' ').trim() ?? null,
        viewport: { width: innerWidth, height: innerHeight }, tag: null };
      rec.flights.push(entry);
      notePhase(entry);
      for (const child of node.children) visit(child);
      return;
    }
    const group = node.closest?.('[data-flight]');
    if (group && node.parentElement === group) {
      const entry = entryOf(group);
      if (!entry) return;
      if (node.matches('.dispatch-flight-hold')) entry.held = true;
      if (node.matches('.dispatch-flight-burst')) (entry.bursts ??= []).push(node.dataset.burst);
      // Where the particle lands, and where its run node is at that same moment (the Ops map can move while the particle is in the air).
      if (node.matches('.dispatch-flight-burst[data-burst="land"]')) { const m = group.getScreenCTM(); const cx = node.cx.baseVal.value, cy = node.cy.baseVal.value; const run = [...document.querySelectorAll('.dispatch-map [data-run]')].find((el) => el.dataset.run === entry.id.slice(0, entry.id.lastIndexOf('@')));
        entry.landed = { at: { x: Math.round((cx * m.a + cy * m.c + m.e) * 10) / 10, y: Math.round((cx * m.b + cy * m.d + m.f) * 10) / 10 }, run: box(run) }; }
      const path = node.tagName === 'g' ? node.querySelector('path') : null;
      if (path && !seenLegs.has(node)) seenLegs.add(node), entry.legs.push({ phase: group.dataset.phase, d: path.getAttribute('d'), from: screenPoint(path, 0), to: screenPoint(path, path.getTotalLength()), length: Math.round(path.getTotalLength()) });
    }
    if (node.matches('.dispatch-flight-tag')) { const entry = rec.flights.find((f) => f.id === node.dataset.flightTag); if (entry) entry.tagEl = node; }
    if (node.matches('.chat-pulse-beat')) rec.beats += 1;
    if (node.matches('.chat-pulse-ring')) rec.rings += 1;
  };
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes') { const entry = entryOf(record.target); if (entry) notePhase(entry); continue; }
      for (const node of record.addedNodes) { visit(node); if (node instanceof Element) for (const inner of node.querySelectorAll('[data-flight], .chat-pulse-beat, .chat-pulse-ring')) visit(inner); }
      for (const node of record.removedNodes) { const entry = entryOf(node); if (entry) entry.removed = true; }
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-phase'] });
  document.addEventListener('animationstart', (event) => {
    if (event.animationName === 'tactical-arrive') rec.arrivals.push(event.target.dataset.tacticalNode);
    if (event.animationName === 'tactical-launch') rec.launchFlashes.push(event.target.dataset.tacticalNode);
  }, true);
  // Where the head is, every frame, for as long as a flight is on screen.
  const frame = () => {
    for (const entry of rec.flights) {
      if (entry.removed) continue;
      if (entry.tagEl?.isConnected) { const slot = entry.tagEl.querySelector('.dispatch-run-slot'); entry.tag = { parts: [...entry.tagEl.children].map((c) => c.textContent), box: box(entry.tagEl), clipped: entry.tagEl.lastElementChild.scrollWidth > entry.tagEl.lastElementChild.clientWidth + 1, slot: slot ? { stage: slot.dataset.slotStage, color: getComputedStyle(slot).color } : null }; }
      const head = entry.group.querySelector('.dispatch-flight-head');
      if (!head) continue;
      const offset = parseFloat(getComputedStyle(head).strokeDashoffset) || 0;
      entry.samples.push({ phase: entry.group.dataset.phase, ...screenPoint(head, Math.min(head.getTotalLength(), Math.max(0, -offset))) });
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  window.__flightLog = () => rec.flights.map(({ group, tagEl, ...rest }) => rest);
})();`;
await send("Page.addScriptToEvaluateOnNewDocument", { source: RECORDER });

const painted = () => evalJs("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))");
const until = (predicate, limitMs = 60_000) => evalJs(`new Promise((resolve) => {
  const holds = () => { try { return Boolean(${predicate}); } catch { return false; } };
  if (holds()) return resolve(true);
  const observer = new MutationObserver(() => { if (holds()) { observer.disconnect(); clearTimeout(limit); resolve(true); } });
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  const limit = setTimeout(() => { observer.disconnect(); resolve(holds()); }, ${limitMs});
})`);
/** Like `until`, for a state no DOM change announces (an animation event the recorder logs): asked again on every frame; the limit is a failure bound. */
const untilFrame = (predicate, limitMs = 15_000) => evalJs(`new Promise((resolve) => {
  const holds = () => { try { return Boolean(${predicate}); } catch { return false; } };
  const t0 = performance.now();
  const frame = () => (holds() ? resolve(true) : performance.now() - t0 > ${limitMs} ? resolve(false) : requestAnimationFrame(frame));
  frame();
})`);
async function navigate(url) {
  const loaded = once("Page.loadEventFired");
  await send("Page.navigate", { url });
  await loaded;
}
const setViewport = async (vp, height = vp.height) => {
  await send("Emulation.setDeviceMetricsOverride", { width: vp.width, height, deviceScaleFactor: vp.scale, mobile: vp.mobile });
  await send("Emulation.setTouchEmulationEnabled", { enabled: vp.mobile });
};
const save = (name, base64) => { fs.mkdirSync(path.dirname(path.join(OUT, name)), { recursive: true }); fs.writeFileSync(path.join(OUT, name), Buffer.from(base64, "base64")); return name; };
/** A still of one or more elements (their union), the page laid out page-tall so nothing scrolls under the sticky header. */
async function still(vp, selectors, name, pad = 8) {
  const pageHeight = await evalJs("document.documentElement.scrollHeight");
  await setViewport(vp, Math.max(vp.height, pageHeight));
  await evalJs("(scrollTo(0, 0), true)");
  await painted();
  const box = await evalJs(`(() => { const rs = ${JSON.stringify(selectors)}.map((s) => document.querySelector(s)).filter(Boolean).map((el) => el.getBoundingClientRect()); if (!rs.length) return null;
    const left = Math.min(...rs.map((r) => r.left)), top = Math.min(...rs.map((r) => r.top)), right = Math.max(...rs.map((r) => r.right)), bottom = Math.max(...rs.map((r) => r.bottom));
    return { x: left + scrollX, y: top + scrollY, width: right - left, height: bottom - top, page: document.documentElement.scrollWidth }; })()`);
  if (box) {
    const x = Math.max(0, box.x - pad);
    const { result } = await send("Page.captureScreenshot", { format: "png", clip: { x, y: Math.max(0, box.y - pad), width: Math.min(box.width + pad * 2, box.page - x), height: box.height + pad * 2, scale: 1 }, captureBeyondViewport: true });
    save(name, result.data);
  } else check(false, `screenshot target exists`, `${name}: ${selectors.join(", ")}`);
  await setViewport(vp);
  await painted();
  return name;
}
/** Record the viewport while `action` runs; returns the frames (JPEG, base64) with their timestamps. */
async function recordWhile(action) {
  const frames = [];
  const onFrame = (m) => {
    if (m.method !== "Page.screencastFrame") return;
    frames.push({ data: m.params.data, at: m.params.metadata.timestamp });
    void send("Page.screencastFrameAck", { sessionId: m.params.sessionId });
  };
  listeners.push(onFrame);
  await send("Page.startScreencast", { format: "jpeg", quality: 82, everyNthFrame: 1 });
  try { await action(); await painted(); } finally {
    await send("Page.stopScreencast");
    listeners.splice(listeners.indexOf(onFrame), 1);
  }
  return frames;
}
/** Write a frame sequence, a recording of it at its own frame rate, and a contact sheet. */
function writeSequence(name, frames, seconds, sheet = { columns: 4, rows: 3 }, crop = null) {
  const dir = path.join(OUT, `${name}-frames`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  frames.forEach((frame, i) => fs.writeFileSync(path.join(dir, `${String(i + 1).padStart(4, "0")}.jpg`), Buffer.from(frame.data, "base64")));
  const fps = Math.max(1, Math.round((frames.length / Math.max(seconds, 0.001)) * 100) / 100);
  const out = { frames: frames.length, seconds: Math.round(seconds * 100) / 100, fps, folder: `${name}-frames`, recording: null, sheet: null };
  if (!FFMPEG) { note(`${name}: no ffmpeg, the frame sequence is the evidence`); return out; }
  const input = path.join(dir, "%04d.jpg");
  // `crop` (frame px) keeps the recording on the two stations; the frames in the folder are whole.
  const cropped = crop ? `crop=${crop.width}:${crop.height}:${crop.x}:${crop.y},` : "";
  const video = spawnSync(FFMPEG, ["-y", "-loglevel", "error", "-framerate", String(fps), "-i", input, "-vf", `${cropped}scale=trunc(iw/2)*2:trunc(ih/2)*2`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20", path.join(OUT, `${name}.mp4`)], { encoding: "utf8" });
  if (video.status === 0) out.recording = `${name}.mp4`; else note(`${name}: ffmpeg recording failed: ${video.stderr.trim().split("\n").pop()}`);
  const cells = sheet.columns * sheet.rows;
  const step = Math.max(1, Math.floor(frames.length / cells));
  const tile = spawnSync(FFMPEG, ["-y", "-loglevel", "error", "-i", input, "-vf", `${cropped}select='not(mod(n\\,${step}))',scale=${sheet.width ?? 720}:-1,tile=${sheet.columns}x${sheet.rows}:padding=4:color=0x0f172a`, "-frames:v", "1", "-update", "1", "-q:v", "3", path.join(OUT, `${name}-contact-sheet.jpg`)], { encoding: "utf8" });
  if (tile.status === 0) out.sheet = `${name}-contact-sheet.jpg`; else note(`${name}: ffmpeg contact sheet failed: ${tile.stderr.trim().split("\n").pop()}`);
  // The recording and the contact sheet are the kept evidence; the raw frames (several MB a sequence) stay only on request or when ffmpeg could not make them.
  if (out.recording && out.sheet && process.env.CHECK_KEEP_FRAMES !== "1") { fs.rmSync(dir, { recursive: true, force: true }); out.folder = null; }
  return out;
}

const patchTask = async (id, body) => {
  const res = await fetch(`${API}/api/tasks/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`PATCH task ${id} answered ${res.status}: ${await res.text()}`);
};
const q = (value) => JSON.stringify(value);
const MAP_LIVE = (runs) => `document.querySelector('.dispatch-map')?.dataset.live === 'true' && document.querySelector('.dispatch-map').dataset.runs === '${runs}' && document.querySelectorAll('.dispatch-wires path[data-wire="spoke"]').length > 0 && Number(document.querySelector('.tactical-map')?.dataset.nodes) > 0`;
const flightLog = () => evalJs("window.__flightLog()");
const recState = () => evalJs("(({ flights, ...rest }) => ({ ...rest, flights: flights.length }))(window.__rec)");
const near = (a, b, px) => a && b && Math.hypot(a.x - b.x, a.y - b.y) <= px;
const within = (pt, box, px = 0) => pt && box && pt.x >= box.left - px && pt.x <= box.right + px && pt.y >= box.top - px && pt.y <= box.bottom + px;

const report = { at: new Date().toISOString(), base: BASE, dispatch: "fixture events through the Praxis stand-in (queue entry, registry run in phase dispatching, task.started frame); no real dispatch was made", passes: {} };
const inflightRun = () => ({ taskId: TASK.inflight, executor: "codex", title: titleOf("inflight"), workspace: "/tmp/fixture", kind: "task", phase: "writing", status: "active", model: "gpt-6.2-astra", startedAt: iso(-11 * 60_000), updatedAt: iso(), lastActivityAt: iso() });

/**
 * One dispatch, start to finish, at one viewport: a page load with a run
 * already in flight, the task entering preparation, the launch, and the
 * things that must not replay it.
 */
async function dispatchPass(vp, key, { executor, reduced = false, record = false, holdAtHub = false, view = "ops" }) {
  // `view`: which station the screen is on when the dispatch happens. It matters on the phone, whose screen holds one station at a time.
  const atTactical = view === "tactical";
  const tag = `${vp.name}${atTactical ? " looking at Tactical" : ""}${reduced ? " reduced-motion" : ""}${holdAtHub ? " hold" : ""}`;
  const shotName = `${vp.name}${atTactical ? "-at-tactical" : ""}`;
  const out = (report.passes[tag] = {});
  const taskId = TASK[key];
  await setViewport(vp);
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: reduced ? "reduce" : "no-preference" }] });
  fixture.queue = [];
  fixture.runs = fixture.runs.filter((r) => r.status === "active" && r.phase !== "dispatching");
  if (!fixture.runs.some((r) => r.taskId === TASK.inflight)) fixture.runs.unshift(inflightRun());
  const before = fixture.runs.length;

  await navigate(`${BASE}/`);
  check(await until(MAP_LIVE(before)), `${tag}: the page loads with ${before} run(s) already in flight on the Ops map`);
  await evalJs("document.fonts.ready.then(() => true)");
  await painted();
  let rec = await recState();
  check(rec.flights === 0 && rec.arrivals.length === 0, `${tag}: a page load with runs already in flight draws no flight and no entrance`, `${rec.flights} flights, ${rec.arrivals.length} entrances for ${before} live run(s)`);

  // 1. Praxis accepts the dispatch and holds it for a lane: a CLI queue entry.
  const enqueuedAt = iso();
  fixture.queue = [{ taskId, title: titleOf(key), executor, enqueuedAt }];
  emit("executor.progress", { progress: { taskId, executor, phase: "queued", message: "fixture: waiting for a CLI lane" } });
  const prepRow = `document.querySelector('[data-lane="prep"] [data-flight-origin=${q(taskId)}] a')`;
  check(await until(`${prepRow}?.dataset.stage === 'queued'`), `${tag}: a task Praxis queues for a lane appears under "preparing for dispatch"`, await evalJs(`${prepRow}?.innerText.replace(/\\s+/g, ' ')`));
  await painted();
  // The entrance is logged from its animationstart event, which a busy machine can deliver some frames after the row is in the DOM.
  if (!reduced) await untilFrame(`window.__rec.arrivals.length > 0`);
  // The task's slot tag, on its row and on its Ops queue entry, through each stage of this dispatch.
  const slot = slotOfKey(key);
  const rowTag = async (lane) => (await evalJs(READ_TAGS(`[data-lane="${lane}"] [data-flight-origin="${taskId}"]`)))[0] ?? null;
  const opsTag = async (where) => (await evalJs(READ_TAGS(where)))[0] ?? null;
  const stageTags = (out.slotTags = { slot, stages: [] });
  const noteStage = async (stage, lane, opsScope) => {
    const [row, ops] = [await rowTag(lane), await opsTag(opsScope)];
    stageTags.stages.push({ stage, row, ops });
    if (slot) check(tagIs(row, slot, stage) && tagIs(ops, slot, stage), `${tag}: while the task is ${STAGE[stage][0]}, its Tactical row and its Ops entry both wear ${slot} in that stage's colour, with the stage in words`, `Tactical ${tagText(row)}; Ops ${tagText(ops)}`);
    else check(!row && !ops, `${tag}: a task Praxis has not numbered wears no tag while it is ${STAGE[stage][0]}`, `Tactical ${tagText(row)}; Ops ${tagText(ops)}`);
  };
  await noteStage("waiting", "prep", `.dispatch-queue a[href="/task/${taskId}"]`);
  rec = await recState();
  if (reduced) check(rec.arrivals.length === 0, `${tag}: no entrance animation plays`, `${rec.arrivals.length} entrance animations`);
  else check(rec.arrivals.length === 1 && rec.arrivals[0] === `prep:${taskId}`, `${tag}: the task arrives on Tactical with one entrance animation`, `animationstart tactical-arrive on ${rec.arrivals.join(", ") || "nothing"}`);
  if (!reduced && !holdAtHub) out.entranceShot = await still(vp, ["#station-taskboard"], `${shotName}-01-tactical-task-queued-for-a-lane.png`);

  // 2. Praxis registers the run and prepares it: a registry run in phase `dispatching`.
  const startedAt = iso();
  const run = { taskId, executor, title: titleOf(key), workspace: "/tmp/fixture", kind: "task", phase: "dispatching", status: "active", model: executor === "antigravity" ? "gemini-4-argon" : "claude-fable-5-2", startedAt, updatedAt: startedAt, lastActivityAt: startedAt };
  fixture.queue = [];
  fixture.runs = [...fixture.runs, run];
  emit("executor.progress", { progress: { taskId, executor, phase: "dispatching", message: "fixture: preparing the run" } });
  check(await until(`${prepRow}?.dataset.stage === 'preparing'`), `${tag}: the same row reads "preparing" once Praxis registers the run`, await evalJs(`${prepRow}?.innerText.replace(/\\s+/g, ' ')`));
  await painted();
  rec = await recState();
  check(rec.arrivals.length === (reduced ? 0 : 1) && rec.flights === 0, `${tag}: moving from the queue to preparation replays no entrance and starts no flight`, `${rec.arrivals.length} entrances, ${rec.flights} flights`);
  await until(`document.querySelector('.dispatch-map [data-run=${q(taskId)}]')`);
  await noteStage("preparing", "prep", `.dispatch-map [data-run="${taskId}"]`);
  if (!holdAtHub) out.prepShot = await still(vp, ["#station-dispatch", "#station-taskboard"], `${shotName}${reduced ? "-reduced-motion" : ""}-02-task-preparing-for-dispatch.png`);

  // The fault for the hold step: this executor's wire cannot be found until it is put back.
  if (holdAtHub) await evalJs(`(() => { const g = document.querySelector('.dispatch-map [data-wires=${q(executor)}]'); g.setAttribute('data-wires', 'withheld-' + ${q(executor)}); return true; })()`);

  // 3. The executor launches: its task.started frame, with the registry still on `dispatching`.
  // Praxis moves the task to building at the same moment.
  // The dispatch is watched, and recorded, on the viewport as it is: the phone keeps its own height, so what the
  // recording shows is what a phone shows. The screen is on Ops, or on the task's row on Tactical.
  if (atTactical) await evalJs(`(() => { ${prepRow}.scrollIntoView({ block: 'center' }); return true; })()`);
  else await evalJs(`(() => { const el = document.querySelector('#station-dispatch'); scrollTo(0, Math.max(0, el.getBoundingClientRect().top + scrollY - ${vp.mobile ? 72 : 84})); return true; })()`);
  await painted();
  // What is on screen at this moment: the edge of the task's row that faces the hub, and the hub.
  const seenAtLaunch = await evalJs(`(() => {
    const on = (x, y) => x >= 0 && x <= document.documentElement.clientWidth && y >= 0 && y <= document.documentElement.clientHeight;
    const row = document.querySelector('[data-lane="prep"] [data-flight-origin=${q(taskId)}]').getBoundingClientRect();
    const spoke = document.querySelector('.dispatch-map path[data-wire="spoke"]');
    const p = spoke.getPointAtLength(0), m = spoke.getScreenCTM();
    const hub = { x: p.x * m.a + p.y * m.c + m.e, y: p.x * m.b + p.y * m.d + m.f };
    const cx = row.left + row.width / 2, cy = row.top + row.height / 2;
    const sideways = Math.abs(cx - hub.x) > Math.abs(cy - hub.y);
    const edge = sideways ? { x: hub.x < cx ? row.left : row.right, y: cy } : { x: cx, y: hub.y < cy ? row.top : row.bottom };
    return { row: on(edge.x, edge.y), hub: on(hub.x, hub.y), rowTop: Math.round(row.top), rowBottom: Math.round(row.bottom), hubY: Math.round(hub.y), screen: { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight } };
  })()`);
  out.seenAtLaunch = seenAtLaunch;
  // Both on screen: the full crossing. Otherwise the short version, which plays each end where it can be seen.
  const shortFlight = !reduced && !(seenAtLaunch.row && seenAtLaunch.hub);
  if (vp.mobile) {
    check(seenAtLaunch.screen.height === vp.height && (atTactical ? seenAtLaunch.row && !seenAtLaunch.hub : seenAtLaunch.hub && !seenAtLaunch.row),
      `${tag}: on the ${vp.width}x${vp.height} screen the ${atTactical ? "task's row is in view and the Ops hub is not" : "Ops hub is in view and the task's row is not"}`,
      `screen ${seenAtLaunch.screen.width}x${seenAtLaunch.screen.height}; row at y ${seenAtLaunch.rowTop} to ${seenAtLaunch.rowBottom}, hub at y ${seenAtLaunch.hubY}`);
  } else if (!reduced) {
    check(seenAtLaunch.row && seenAtLaunch.hub, `${tag}: the task's row and the Ops hub are on screen together`, `row at y ${seenAtLaunch.rowTop} to ${seenAtLaunch.rowBottom}, hub at y ${seenAtLaunch.hubY} of ${seenAtLaunch.screen.height}`);
  }
  const crop = await evalJs(`(() => { const rs = ['#station-dispatch', '#station-taskboard'].map((s) => document.querySelector(s).getBoundingClientRect()); const k = 1; /* screencast frames come in CSS px at any device scale */ const pad = 8;
    const left = Math.max(0, Math.min(...rs.map((r) => r.left)) - pad), top = Math.max(0, Math.min(...rs.map((r) => r.top)) - pad), right = Math.min(innerWidth, Math.max(...rs.map((r) => r.right)) + pad), bottom = Math.min(innerHeight, Math.max(...rs.map((r) => r.bottom)) + pad);
    const even = (n) => Math.floor(n / 2) * 2;
    return { x: even(left * k), y: even(top * k), width: even((right - left) * k), height: even((bottom - top) * k) }; })()`);
  const flightDone = `window.__rec.flights.length > 0 && window.__rec.flights.every((f) => f.removed)`;
  let heldProof = null;
  const launch = async () => {
    await patchTask(taskId, { status: "in_progress" });
    emit("task.started", { taskId, executor });
    if (reduced) {
      await until(`!${prepRow} && document.querySelector('[data-lane="flight"] [data-flight-origin=${q(taskId)}]')`);
    } else if (holdAtHub) {
      await until(`window.__rec.flights.some((f) => f.held)`);
      // Still waiting after the registry has moved on and the dashboard has read it: the Tactical row shows the new phase.
      run.phase = "thinking";
      emit("executor.progress", { progress: { taskId, executor, phase: "thinking" } });
      await until(`/thinking/i.test(document.querySelector('[data-lane="flight"] [data-flight-origin=${q(taskId)}]')?.innerText ?? '')`);
      await painted();
      heldProof = await evalJs(`(() => { const f = window.__rec.flights[0]; return { phase: f.group.dataset.phase, legs: f.legs.length, removed: f.removed, holdOnScreen: !!f.group.querySelector('.dispatch-flight-hold') }; })()`);
      const { result } = await send("Page.captureScreenshot", { format: "png" });
      out.holdShot = save(`${vp.name}-05-particle-waits-at-the-hub.png`, result.data);
      await evalJs(`(() => { const g = document.querySelector('.dispatch-map [data-wires=${q(`withheld-${executor}`)}]'); g.setAttribute('data-wires', ${q(executor)}); return true; })()`);
      await until(flightDone);
    } else {
      await until(flightDone);
    }
  };
  // The short flight, as the phone's screen shows it: one still of the viewport, taken the moment the phase on show begins.
  const midShot = shortFlight
    ? until(`window.__rec.flights.some((f) => f.phases.includes(${q(atTactical ? "liftoff" : "entry")}))`).then(() => send("Page.captureScreenshot", { format: "png" }))
    : null;
  const t0 = Date.now();
  const frames = record ? await recordWhile(launch) : (await launch(), []);
  const seconds = (Date.now() - t0) / 1000;
  if (midShot) {
    const { result } = await midShot;
    out.midShot = result?.data ? save(`${shotName}-03-${atTactical ? "particle-lifts-off-its-row" : "dispatch-arrives-at-the-hub"}.png`, result.data) : null;
    check(!!out.midShot, `${tag}: a still of the screen is taken while the ${atTactical ? "particle lifts off its row" : "particle arrives at the hub"}`, out.midShot ?? "no still");
  }
  if (run.phase === "dispatching") { run.phase = "thinking"; emit("executor.progress", { progress: { taskId, executor, phase: "thinking" } }); }
  const settled = await until(`!${prepRow} && document.querySelector('[data-lane="flight"] [data-flight-origin=${q(taskId)}]') && document.querySelector('.dispatch-map [data-provider=${q(executor)}] [data-run=${q(taskId)}]')`);
  await painted();
  const tacticalRow = await evalJs(`document.querySelector('[data-lane="flight"] [data-flight-origin=${q(taskId)}]')?.innerText.replace(/\\s+/g, ' ') ?? null`);
  check(settled && /on (Claude Code|Codex|Antigravity)/.test(tacticalRow ?? ""), `${tag}: after the launch the task is in progress on Tactical, naming its executor, and its run node hangs under that executor on Ops`, tacticalRow);
  await noteStage("working", "flight", `.dispatch-map [data-run="${taskId}"]`);
  if (slot) {
    const colours = stageTags.stages.map((s) => s.row?.color);
    check(new Set(colours).size === 3 && new Set(stageTags.stages.map((s) => s.row?.tag)).size === 1, `${tag}: the tag kept its number ${slot} and changed colour with each stage of the dispatch`, stageTags.stages.map((s) => `${s.stage} ${s.row?.color}`).join(" → "));
  }

  const flights = await flightLog();
  rec = await recState();
  out.flights = flights.map(({ samples, ...rest }) => ({ ...rest, sampleCount: samples.length, firstSample: samples[0] ?? null, lastSample: samples[samples.length - 1] ?? null }));
  if (reduced) {
    check(flights.length === 0 && rec.beats === 0 && rec.rings === 0 && rec.launchFlashes.length === 0, `${tag}: no flight, no strike beat and no launch flash are drawn`, `${flights.length} flights, ${rec.beats} beats, ${rec.launchFlashes.length} flashes`);
    const motion = await evalJs(`(() => {
      const shown = (sel) => [...document.querySelectorAll(sel)].filter((el) => getComputedStyle(el).display !== 'none' && (!el.closest('g') || getComputedStyle(el.closest('g')).display !== 'none')).length;
      const looping = document.getAnimations().filter((a) => a.playState === 'running' && a.effect?.getComputedTiming().iterations === Infinity && a.effect.target?.closest('#station-dispatch, #station-taskboard')).map((a) => a.animationName ?? a.id ?? 'animation');
      const base = document.querySelector('.chat-pulse-base');
      return { sweepShown: shown('.chat-pulse-sweep path'), layerDisplay: getComputedStyle(document.querySelector('.dispatch-flight-layer')).display, looping, traceShown: !!base && getComputedStyle(base).display !== 'none', traceLength: base ? Math.round(base.getTotalLength()) : 0 };
    })()`);
    out.motion = motion;
    check(motion.sweepShown === 0 && motion.looping.length === 0 && motion.layerDisplay === "none", `${tag}: no looping trace and no looping animation runs in the Ops and Tactical stations`, `sweep strokes shown ${motion.sweepShown}, looping animations ${motion.looping.join(",") || "none"}, flight layer display ${motion.layerDisplay}`);
    check(motion.traceShown && motion.traceLength > 0, `${tag}: the chat trace is still drawn, as a still line`, `trace length ${motion.traceLength}px`);
    out.afterShot = await still(vp, ["#station-dispatch", "#station-taskboard"], `${vp.name}-reduced-motion-03-after-dispatch-state-visible.png`);
    return out;
  }

  const flight = flights[0];
  check(flights.length === 1 && flight.id === `${taskId}@${startedAt}`, `${tag}: the launch draws exactly one flight, keyed on the registry run`, flights.map((f) => f.id).join(", ") || "none");
  if (!flight) return out;
  // The short flight: a lift-off at the row when the row is on screen, then the entry at the hub.
  const firstLegs = !shortFlight ? "crossing" : seenAtLaunch.row ? "liftoff,entry" : "entry";
  const wantPhases = `${firstLegs},${holdAtHub ? "holding," : ""}divert,landed`;
  check(flight.phases.join(",") === wantPhases && flight.removed, `${tag}: the flight goes ${wantPhases.replaceAll(",", " → ")} and then clears`, flight.phases.join(" → "));
  check(flight.executor === executor, `${tag}: the flight is bound for the executor the registry names`, flight.executor);
  const crossing = flight.legs.find((leg) => leg.phase === "crossing");
  const liftoff = flight.legs.find((leg) => leg.phase === "liftoff");
  const entry = flight.legs.find((leg) => leg.phase === "entry");
  const divert = flight.legs.find((leg) => leg.phase === "divert");
  const rounded = (b) => q(b && Object.fromEntries(Object.entries(b).map(([k, v]) => [k, Math.round(v)])));
  const onScreen = (pt) => !!pt && pt.x >= 0 && pt.x <= flight.viewport.width && pt.y >= 0 && pt.y <= flight.viewport.height;
  const boxOnScreen = (b) => !!b && b.left >= 0 && b.right <= flight.viewport.width && b.top >= 0 && b.bottom <= flight.viewport.height;
  if (!shortFlight) {
    // The particle leaves from the edge of its own task row, the one under "preparing for dispatch".
    check(flight.originKind === "prep" && within(crossing?.from, flight.origin, 1), `${tag}: the particle leaves the task's own row on Tactical`, `origin ${flight.originKind}; starts at ${q(crossing?.from)} on row ${rounded(flight.origin)}`);
    check(near(crossing?.to, flight.hub, 1.5), `${tag}: the crossing ends on the Ops hub, where the hub's wires start`, `ends ${q(crossing?.to)}, hub ${q(flight.hub)}`);
  } else {
    // The flight still belongs to the task's own row, which reads "launched" while it leaves.
    check(flight.originKind === "prep" && flight.originStage === "launched" && flight.originText.toLowerCase().includes(titleOf(key).toLowerCase()), `${tag}: the flight starts from the task's own row on Tactical, which reads "launched"`, `origin ${flight.originKind}, stage ${flight.originStage}: ${flight.originText}`);
    if (seenAtLaunch.row) {
      // Tactical is above Ops: the particle leaves the row's lower edge and heads down.
      check(!!liftoff && within(liftoff.from, flight.origin, 1) && Math.abs(liftoff.from.y - flight.origin.bottom) <= 1 && boxOnScreen(flight.origin) && onScreen(liftoff.from) && onScreen(liftoff.to) && liftoff.to.y > liftoff.from.y,
        `${tag}: the particle lifts off the lower edge of that row and heads down toward Ops, the row and the whole lift-off inside the ${flight.viewport.width}x${flight.viewport.height} screen`, `row ${rounded(flight.origin)}; lift-off ${q(liftoff?.from)} to ${q(liftoff?.to)} (${liftoff?.length}px)`);
    } else {
      check(!liftoff && !boxOnScreen(flight.origin), `${tag}: the row is off screen, so no lift-off is drawn there and nothing is drawn from outside the screen`, `row ${rounded(flight.origin)} on a ${flight.viewport.height}px tall screen; legs: ${flight.legs.map((leg) => leg.phase).join(", ")}`);
    }
    check(!!entry && near(entry.to, flight.hub, 1.5) && entry.from.y < entry.to.y && entry.length <= 120, `${tag}: the entry comes in from above, the side Tactical is on, and ends on the Ops hub, where the hub's wires start`, `from ${q(entry?.from)} to ${q(entry?.to)} (${entry?.length}px), hub ${q(flight.hub)}`);
    // The entry is attributed: a tag at its start names the task.
    const tagParts = flight.tag?.parts ?? [];
    const wantParts = slot ? ["dispatch", slot, titleOf(key)] : ["dispatch", titleOf(key)];
    check(q(tagParts) === q(wantParts) && !flight.tag.clipped, `${tag}: a tag where the particle enters says "dispatch"${slot ? `, carries the slot tag ${slot}` : " (no slot tag: Praxis gave this task no number)"} and names the task, whole`, `${tagParts.join(" · ") || "no tag"}${flight.tag?.clipped ? " (clipped)" : ""}`);
    if (slot) check(flight.tag.slot?.stage === "working" && flight.tag.slot.color === rgb(STAGE.working[1]), `${tag}: the slot tag in the flight's tag is in the colour of the stage the dispatch puts the task in (working)`, q(flight.tag.slot));
    if (seenAtLaunch.hub) {
      check(onScreen(entry?.from) && onScreen(entry?.to) && boxOnScreen(flight.tag?.box), `${tag}: the entry and its tag are inside the ${flight.viewport.width}x${flight.viewport.height} screen`, `entry ${q(entry?.from)} to ${q(entry?.to)}; tag ${rounded(flight.tag?.box)}`);
    }
    const tagGone = await evalJs(`document.querySelectorAll('.dispatch-flight-tag').length === 0`);
    check(tagGone, `${tag}: the tag is gone once the flight has cleared`, tagGone ? "no tag left on the page" : "a tag is still on the page");
  }
  const wire = await evalJs(`(() => {
    const map = document.querySelector('.dispatch-map');
    const wires = map.querySelector('[data-wires=${q(executor)}]');
    const spoke = wires.querySelector('path[data-wire="spoke"]');
    const branch = wires.querySelector('[data-run-wire=${q(taskId)}] path[data-wire="run"]');
    const r = map.querySelector('[data-run=${q(taskId)}]').getBoundingClientRect();
    const logo = map.querySelector('[data-provider=${q(executor)}] .dispatch-logo').getBoundingClientRect();
    return { spoke: spoke.getAttribute('d'), branch: branch?.getAttribute('d') ?? null, run: { left: r.left, top: r.top, right: r.right, bottom: r.bottom }, logo: { left: logo.left, top: logo.top, right: logo.right, bottom: logo.bottom },
      others: [...map.querySelectorAll('[data-wires]')].filter((g) => g !== wires).map((g) => g.querySelector('path[data-wire="spoke"]')?.getAttribute('d')) };
  })()`);
  check(!!divert && divert.d.startsWith(wire.spoke) && !wire.others.some((d) => d && divert.d.startsWith(d) && d !== wire.spoke) && near(divert.from, flight.hub, 1.5), `${tag}: from the hub the particle follows the existing hub wire of ${executor}, and no other executor's`, divert ? `${divert.d.slice(0, 60)}… (${divert.length}px)` : "no divert leg");
  check(!!divert && !!wire.branch && divert.d.endsWith(wire.branch.replace(/^\s*M/, "L")) && within(flight.landed?.at, flight.landed?.run, 3), `${tag}: it continues down that executor's branch and lands on the run node of this task, where that node is when it lands`, `lands ${q(flight.landed?.at)}; run node at that moment ${rounded(flight.landed?.run)}; the wire, as drawn when the particle took it, ended ${q(divert?.to)}`);
  // The head really travelled: samples in each leg, starting at the row and ending on the run node.
  const samples = flights[0].samples;
  const inCrossing = samples.filter((s) => s.phase === "crossing");
  const inDivert = samples.filter((s) => s.phase === "divert");
  const travelled = (list) => list.slice(1).reduce((sum, s, i) => sum + Math.hypot(s.x - list[i].x, s.y - list[i].y), 0);
  if (!shortFlight) {
    // The crossing accelerates into the hub, so its last and longest step ends on the strike, after the last sampled frame: half the leg is the floor.
    check(inCrossing.length >= 8 && inDivert.length >= 8 && travelled(inCrossing) > crossing.length * 0.5 && travelled(inDivert) > divert.length * 0.5, `${tag}: the head is seen moving along both legs, frame by frame`, `${inCrossing.length} frames over ${Math.round(travelled(inCrossing))}px of a ${crossing?.length}px crossing; ${inDivert.length} frames over ${Math.round(travelled(inDivert))}px of a ${divert?.length}px wire`);
    const offscreen = samples.filter((s) => s.x < 0 || s.x > flight.viewport.width);
    check(offscreen.length === 0, `${tag}: the whole path lies inside the ${flight.viewport.width}px wide viewport`, `${offscreen.length} of ${samples.length} head positions outside`);
  } else {
    // A short leg lasts under half a second, so it has few frames: the head must be seen in at least three of them, moving, along each leg drawn.
    const shortLegs = [liftoff && ["liftoff", liftoff], entry && ["entry", entry]].filter(Boolean).map(([phase, leg]) => ({ phase, leg, seen: samples.filter((s) => s.phase === phase) }));
    check(shortLegs.every(({ seen }) => seen.length >= 3 && travelled(seen) > 0) && inDivert.length >= 8 && travelled(inDivert) > divert.length * 0.5, `${tag}: the head is seen moving along each leg, frame by frame`,
      `${shortLegs.map(({ phase, leg, seen }) => `${seen.length} frames over ${Math.round(travelled(seen))}px of the ${leg.length}px ${phase}`).join("; ")}; ${inDivert.length} frames over ${Math.round(travelled(inDivert))}px of a ${divert?.length}px wire`);
    // Everything the screen is on stays on it, in both directions: with Ops in view that is the entry and the wire to the run node, with Tactical in view the lift-off.
    const inView = samples.filter((s) => (seenAtLaunch.hub ? s.phase !== "liftoff" : s.phase === "liftoff"));
    const outside = inView.filter((s) => !onScreen(s));
    check(inView.length > 0 && outside.length === 0, `${tag}: every head position ${seenAtLaunch.hub ? "from the entry to the landing" : "of the lift-off"} is inside the ${flight.viewport.width}x${flight.viewport.height} screen, across and down`, `${outside.length} of ${inView.length} head positions outside`);
    if (seenAtLaunch.hub) check(onScreen(divert?.to), `${tag}: the run node it lands on is on the same screen`, `lands ${q(divert?.to)}`);
  }
  check((flight.bursts ?? []).join(",") === "strike,land" && rec.beats === 1 && rec.rings === 1, `${tag}: the strike on the hub opens a ring there and adds one beat to the chat trace; the landing opens a ring on the run node`, `bursts ${(flight.bursts ?? []).join(",")}; ${rec.beats} beat, ${rec.rings} ring on the chat core`);
  if (holdAtHub) check(heldProof?.phase === "holding" && heldProof.legs === 1 && !heldProof.removed && heldProof.holdOnScreen, `${tag}: with the executor's wire withheld the particle waits at the hub instead of taking another lane`, q(heldProof));
  if (!shortFlight) {
    out.layout = "side by side: the crossing runs sideways";
    check(Math.abs(crossing.from.x - crossing.to.x) > Math.abs(crossing.from.y - crossing.to.y), `${tag}: ${out.layout}`, `from ${q(crossing.from)} to ${q(crossing.to)}`);
    // Left to right, the whole way: out of the row's right edge, rightwards to the hub, rightwards to the executor
    // and into the run node. Read two ways: the legs' own geometry, and where the head was on every frame.
    const pathBack = await evalJs(`(() => { const NS = 'http://www.w3.org/2000/svg'; const svg = document.createElementNS(NS, 'svg'); document.body.append(svg);
      const back = (d) => { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); svg.append(p); const n = p.getTotalLength(); let worst = 0, last = p.getPointAtLength(0).x; for (let at = 0; at <= n; at += 0.5) { const x = p.getPointAtLength(at).x; worst = Math.max(worst, last - x); last = Math.max(last, x); } return Math.round(worst * 100) / 100; };
      const out = ${q([crossing.d, divert?.d ?? "M0 0"])}.map(back); svg.remove(); return out; })()`);
    const headBack = samples.slice(1).reduce((worst, s, i) => Math.max(worst, Math.max(...samples.slice(0, i + 1).map((p) => p.x)) - s.x), 0);
    out.leftToRight = { rowRightEdge: Math.round(flight.origin.right), crossing: { from: crossing.from, to: crossing.to }, divertEnds: divert?.to ?? null, furthestBackAlongThePaths: pathBack, furthestBackSeenOnAFrame: Math.round(headBack * 100) / 100, frames: samples.length };
    check(Math.abs(crossing.from.x - flight.origin.right) <= 1 && crossing.from.x < crossing.to.x && !!divert && divert.from.x < divert.to.x && pathBack.every((px) => px <= 0.05) && headBack <= 0.5,
      `${tag}: the flight runs left to right the whole way: out of the right edge of the task's row, across to the hub, on to ${executor} and into its run node, never turning back`,
      `row's right edge x ${Math.round(flight.origin.right)}; crossing x ${crossing.from.x} to ${crossing.to.x}; wire x ${divert?.from.x} to ${divert?.to.x}; furthest the path goes back: crossing ${pathBack[0]}px, wire ${pathBack[1]}px; furthest the head was seen going back over ${samples.length} frames: ${Math.round(headBack * 100) / 100}px`);
  } else {
    out.layout = `stacked, one station on screen: the short flight (${firstLegs.replace(",", ", then ")}), then the executor's wire`;
  }
  if (record) {
    out.recording = writeSequence(`${shotName}-dispatch-flight`, frames, seconds, vp.mobile ? { columns: 8, rows: 2, width: 240 } : { columns: 3, rows: 4, width: 720 }, vp.mobile ? null : crop);
    out.recording.viewport = flight.viewport;
    check(frames.length >= 12, `${tag}: the flight is recorded as a frame sequence`, `${frames.length} frames over ${out.recording.seconds}s${out.recording.recording ? `, ${out.recording.recording}` : ""}`);
  }

  // 4. What must not replay it: the same frame again, more polls, a phase change, and a reload.
  if (!holdAtHub) {
    emit("task.started", { taskId, executor });
    for (const phase of ["writing", "testing"]) {
      run.phase = phase;
      emit("executor.progress", { progress: { taskId, executor, phase } });
      await until(`new RegExp(${q(phase)}, 'i').test(document.querySelector('[data-lane="flight"] [data-flight-origin=${q(taskId)}]')?.innerText ?? '')`);
    }
    await evalJs("document.dispatchEvent(new Event('visibilitychange')) || true");
    await painted();
    rec = await recState();
    check(rec.flights === 1 && rec.beats === 1 && rec.arrivals.length === 1, `${tag}: a replayed task.started frame, two more registry answers and a re-render draw nothing more`, `${rec.flights} flight, ${rec.beats} beat, ${rec.arrivals.length} entrance in total`);
    out.afterShot = await still(vp, ["#station-dispatch", "#station-taskboard"], `${shotName}-04-after-dispatch.png`);
    await navigate(`${BASE}/`);
    await until(MAP_LIVE(fixture.runs.length));
    await painted();
    rec = await recState();
    check(rec.flights === 0 && rec.arrivals.length === 0 && rec.beats === 0, `${tag}: reloading the page with that run in flight replays nothing`, `${rec.flights} flights, ${rec.arrivals.length} entrances, ${rec.beats} beats after the reload`);
  }
  return out;
}

// ── desktop: layout, links, chips, wires, heartbeat ──
await setViewport(DESKTOP);
fixture.runs = [inflightRun()];
await navigate(`${BASE}/`);
check(await until(MAP_LIVE(1)), "desktop: the home page shows the Ops map and the Tactical board");
await evalJs("document.fonts.ready.then(() => true)");
await painted();

const READ_STATIONS = `(() => {
  const ids = ['station-dispatch', 'station-taskboard', 'station-knowledge', 'station-power'];
  const deck = document.querySelector('.dispatch-flight-deck');
  return { dom: [...deck.children].filter((el) => el.id).map((el) => el.id), boxes: Object.fromEntries(ids.map((id) => { const r = document.getElementById(id).getBoundingClientRect(); return [id, { left: Math.round(r.left), top: Math.round(r.top + scrollY), width: Math.round(r.width), height: Math.round(r.height) }]; })),
    titles: ids.map((id) => document.getElementById(id).querySelector('h2, h3, [class*="tracking"]')?.textContent.trim() ?? ''), overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth, layer: getComputedStyle(document.querySelector('.dispatch-flight-layer')).zIndex };
})()`;
const stations = await evalJs(READ_STATIONS);
report.stations = { desktop: stations };
const b = stations.boxes;
check(stations.dom.join(",") === "station-taskboard,station-dispatch,station-knowledge,station-power", "desktop: the stations are in the order Tactical, Ops Dispatch, Knowledge, Power", stations.dom.join(" → "));
check(b["station-dispatch"].top === b["station-taskboard"].top && b["station-taskboard"].left < b["station-dispatch"].left && b["station-knowledge"].top > b["station-dispatch"].top && b["station-knowledge"].left === b["station-taskboard"].left && b["station-power"].top === b["station-knowledge"].top && b["station-power"].left === b["station-dispatch"].left,
  "desktop: Tactical is on the left and Ops Dispatch on the right, in one row; Knowledge and Power keep their places under them", q(b));
// The Ops map itself reads left to right: the hub on the left, every provider to its right, and no wire that turns back.
const opsShape = await evalJs(`(() => {
  const map = document.querySelector('.dispatch-map'); const box = (el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom) }; };
  const back = (p) => { const n = p.getTotalLength(); let worst = 0, last = p.getPointAtLength(0).x; for (let at = 0; at <= n; at += 0.5) { const x = p.getPointAtLength(at).x; worst = Math.max(worst, last - x); last = Math.max(last, x); } return Math.round(worst * 100) / 100; };
  return { map: box(map), hub: box(map.querySelector('.dispatch-hub')), providers: [...map.querySelectorAll('[data-provider]')].map((el) => ({ id: el.dataset.provider, logo: box(el.querySelector('.dispatch-logo')), runs: [...el.querySelectorAll('[data-run]')].map(box) })),
    wires: [...map.querySelectorAll('path[data-wire="spoke"], path[data-wire="run"]')].map((p) => ({ wire: p.dataset.wire, of: p.closest('[data-wires]').dataset.wires, back: back(p) })) };
})()`);
report.opsShape = opsShape;
const hubMid = (opsShape.hub.left + opsShape.hub.right) / 2;
check(opsShape.providers.length >= 3 && opsShape.providers.every((p) => p.logo.left > hubMid && p.runs.every((r) => r.left > p.logo.left)) && opsShape.hub.left - opsShape.map.left < opsShape.map.right - opsShape.hub.right && opsShape.wires.every((w) => w.back <= 0.05),
  "desktop: on the Ops map the hub is on the left, every executor is to its right with its runs to the right of its mark, and no hub wire or run branch turns back toward the left",
  `hub x ${opsShape.hub.left} to ${opsShape.hub.right} in a map x ${opsShape.map.left} to ${opsShape.map.right}; ${opsShape.providers.map((p) => `${p.id} mark at x ${p.logo.left}`).join(", ")}; furthest any of ${opsShape.wires.length} wires goes back: ${Math.max(0, ...opsShape.wires.map((w) => w.back))}px`);
check(stations.overflowX <= 0, "desktop: the page does not scroll sideways", `overflow ${stations.overflowX}px`);

// KPI chips that jump to a station still land on the right one.
for (const [label, id] of [["AUTONOMY", "station-dispatch"], ["DONE TODAY", "station-taskboard"], ["TOKENS TODAY", "station-power"]]) {
  const clicked = await evalJs(`(() => { const chip = [...document.querySelectorAll('button')].find((el) => [...el.querySelectorAll('span')].some((s) => s.textContent.trim() === ${q(label)})); if (!chip) return false; chip.click(); return true; })()`);
  const flashed = clicked && await until(`document.getElementById(${q(id)}).classList.contains('hud-flash')`, 10_000);
  const others = await evalJs(`[...document.querySelectorAll('.hud-flash')].map((el) => el.id).filter((x) => x !== ${q(id)})`);
  const inside = await evalJs(`(() => { const el = document.getElementById(${q(id)}); const want = { 'station-dispatch': '.dispatch-map', 'station-taskboard': '.tactical-map', 'station-power': null }[${q(id)}]; return want ? !!el.querySelector(want) : el.children.length > 0; })()`);
  check(flashed && others.length === 0 && inside, `desktop: the ${label} chip jumps to #${id}, which holds that station`, others.length ? `also flashed ${others.join(",")}` : "hud-flash on the target only");
  await until(`!document.querySelector('.hud-flash')`, 10_000);
}
// Anchors: each station id still resolves to its own station.
const anchors = await evalJs(`Object.fromEntries([['station-dispatch', '.dispatch-map'], ['station-taskboard', '.tactical-map']].map(([id, sel]) => [id, !!document.querySelector('#' + id + ' ' + sel)]))`);
check(anchors["station-dispatch"] && anchors["station-taskboard"], "desktop: #station-dispatch holds the Ops map and #station-taskboard the Tactical board", q(anchors));

// Tactical: every lane and every link.
await evalJs(`(() => { const toggle = document.querySelector('#station-taskboard button[aria-controls="tactical-attention-rows"]'); if (toggle.getAttribute('aria-expanded') !== 'true') toggle.click(); return true; })()`);
await until(`document.querySelector('#tactical-attention-rows a')`);
await painted();
const tactical = await evalJs(`(() => {
  const root = document.querySelector('#station-taskboard');
  const map = root.querySelector('.tactical-map');
  const base = map.getBoundingClientRect();
  const links = [...root.querySelectorAll('a[href]')].map((a) => ({ href: a.getAttribute('href'), lane: a.closest('[data-lane]')?.dataset.lane ?? (a.closest('#tactical-attention-rows') ? 'attention' : 'header'), text: a.innerText.replace(/\\s+/g, ' ').trim() }));
  const nodes = [...map.querySelectorAll('[data-tactical-node]')].map((el) => { const r = el.getBoundingClientRect(); return { key: el.dataset.tacticalNode, x: Math.round(r.left - base.left), y: Math.round(r.top - base.top + r.height / 2) }; });
  const branches = [...map.querySelectorAll('.tactical-wires g[data-wires]')].map((g) => { const p = g.querySelector('path[data-wire="branch"]'); const n = p.getTotalLength(); const end = p.getPointAtLength(n); return { key: g.dataset.wires, x: Math.round(end.x), y: Math.round(end.y), flow: !!g.querySelector('path[data-wire="branch-flow"]') }; });
  return { title: root.innerText.split('\\n')[0], header: root.innerText.replace(/\\s+/g, ' ').slice(0, 120), links, nodes, branches, trunk: !!map.querySelector('path[data-wire="trunk"]'),
    tally: [...map.querySelectorAll('.tactical-tally > div')].map((d) => d.innerText.replace(/\\s+/g, ' ').trim()), live: map.querySelector('.tactical-core-count')?.textContent, ringArcs: map.querySelectorAll('.tactical-core-ring circle[data-lane]').length,
    toggle: root.querySelector('button[aria-controls="tactical-attention-rows"]')?.innerText.replace(/\\s+/g, ' ').trim() };
})()`);
report.tactical = tactical;
const hrefs = (lane) => tactical.links.filter((l) => l.lane === lane).map((l) => l.href);
check(hrefs("header").includes("/task-board") && hrefs("attention").join() === `/task/${TASK.blocked}` && hrefs("flight").join() === `/task/${TASK.inflight}`
  && hrefs("queued").length === 6 && hrefs("queued").slice(0, 5).every((h) => /^\/task\/[0-9a-f-]{36}$/.test(h)) && hrefs("queued")[5] === "/task-board",
  "desktop: Tactical still shows tasks needing Robert, work in flight and queued work, each linking to its task console, with the kanban links", tactical.links.map((l) => `${l.lane}:${l.href}`).join(" "));
check(/needs your attention · 1/i.test(tactical.toggle ?? "") && /\+3 more queued on the kanban/.test(tactical.links.map((l) => l.text).join(" | ")), "desktop: the needs-attention count and the count of queued tasks not shown are stated", `${tactical.toggle}; ${tactical.links.filter((l) => l.href === "/task-board").map((l) => l.text).join(" | ")}`);
check(tactical.tally.join("|").toLowerCase() === "needs you 1|preparing 0|in progress 1|up next 8" && tactical.live === "1" && tactical.ringArcs === 3, "desktop: the board core counts the board by lane and the tasks with a live run", `${tactical.tally.join(", ")}; ${tactical.live} live; ${tactical.ringArcs} ring arcs`);
const unwired = tactical.nodes.filter((n) => !tactical.branches.some((w) => w.key === n.key && Math.abs(w.x - n.x) <= 1 && Math.abs(w.y - n.y) <= 1));
check(tactical.trunk && tactical.nodes.length === 7 && unwired.length === 0 && tactical.branches.filter((w) => w.flow).map((w) => w.key).join() === `flight:${TASK.inflight}`,
  "desktop: every task is a node on a branch of the board's trunk wire, and only the task with a live run has the flowing dash", `${tactical.nodes.length} nodes, ${tactical.branches.length} branches, flowing: ${tactical.branches.filter((w) => w.flow).length}; unwired: ${unwired.map((n) => n.key).join(",") || "none"}`);
// Shared visual language, measured: the same flowing dash, keyframe and width as the Ops run wires.
const language = await evalJs(`(() => {
  const style = (sel) => { const p = document.querySelector(sel); if (!p) return null; const cs = getComputedStyle(p); return { dash: cs.strokeDasharray, animation: cs.animationName, duration: cs.animationDuration, width: cs.strokeWidth, cap: cs.strokeLinecap }; };
  return { ops: style('.dispatch-wires path[data-wire="run-flow"]'), tactical: style('.tactical-wires path[data-wire="branch-flow"]') };
})()`);
report.language = language;
check(!!language.ops && q(language.ops) === q(language.tactical), "desktop: a live task's branch on Tactical flows with the same dash, keyframe, speed and width as a run wire on Ops", q(language.tactical));
// The slot tags of the board as it loads: the blocked task, the running one, and the queued ones in the order they are shown.
const loadTags = await evalJs(READ_TAGS("#station-taskboard"));
report.tactical.slotTags = loadTags;
const queuedRows = await evalJs(`[...document.querySelectorAll('[data-lane="queued"] [data-tactical-node]')].map((el) => ({ href: el.querySelector('a').getAttribute('href'), tag: el.querySelector('.dispatch-run-slot')?.textContent ?? null }))`);
const numberOf = (href) => { const n = SLOT[href.replace("/task/", "")]; return n == null ? null : `S${n}`; };
check(tagIs(loadTags.find((t) => t.lane === "attention"), slotOfKey("blocked"), "attention") && tagIs(loadTags.find((t) => t.lane === "flight"), slotOfKey("inflight"), "working")
  && loadTags.filter((t) => t.lane === "queued").every((t) => tagIs(t, t.tag, "queued")) && queuedRows.length === 5 && queuedRows.every((r) => r.tag === numberOf(r.href)) && queuedRows.some((r) => r.tag === null) && queuedRows.some((r) => r.tag !== null),
  "desktop: every Tactical row whose task has a number today wears it in its stage's colour (needs you, working, up next), and the queued row whose task has none wears no tag",
  `${loadTags.map((t) => `${t.lane} ${tagText(t)}`).join("; ")}; up next rows: ${queuedRows.map((r) => r.tag ?? "no tag").join(", ")}`);
await still(DESKTOP, ["#station-taskboard", "#station-dispatch"], "desktop-00-tactical-and-ops-side-by-side.png");
await still(DESKTOP, [".dispatch-flight-deck"], "desktop-00-all-four-stations.png");
await evalJs(`(() => { document.querySelector('#station-taskboard button[aria-controls="tactical-attention-rows"]').click(); return true; })()`);

// Every flowing wire loops without a jump: its dash period divides what the shared keyframe moves it.
const flows = await evalJs(`(() => {
  let travel = null;
  for (const sheet of document.styleSheets) { let rules; try { rules = sheet.cssRules; } catch { continue; }
    for (const rule of rules) if (rule.type === CSSRule.KEYFRAMES_RULE && rule.name === 'module-flow') for (const k of rule.cssRules) if (k.style.strokeDashoffset) travel = Math.abs(parseFloat(k.style.strokeDashoffset)); }
  const wires = [...document.querySelectorAll('path.module-flow, circle.module-flow')].map((p) => { const dash = getComputedStyle(p).strokeDasharray.split(/[ ,]+/).map(parseFloat); return { where: p.closest('.dispatch-map') ? 'ops' : p.closest('.tactical-map') ? 'tactical' : p.closest('[id^="station-"]')?.id ?? 'elsewhere', wire: p.dataset.wire ?? p.tagName, dash: dash.join(' '), period: dash.reduce((a, n) => a + n, 0) }; });
  return { travel, wires };
})()`);
report.flows = flows;
const hubFlows = flows.wires.filter((w) => w.where === "ops" || w.where === "tactical");
const jumping = hubFlows.filter((w) => !(w.period > 0) || Math.abs(flows.travel / w.period - Math.round(flows.travel / w.period)) > 1e-9);
check(flows.travel === 60 && hubFlows.some((w) => w.wire === "spoke-flow") && jumping.length === 0, "desktop: every flowing wire on Ops and Tactical moves a whole number of dash periods per cycle, so its loop has no jump", `keyframe moves ${flows.travel}; ${hubFlows.map((w) => `${w.where} ${w.wire} period ${w.period}`).join(", ")}`);
for (const other of flows.wires.filter((w) => !hubFlows.includes(w))) note(`flowing stroke outside the two stations (not changed by this task): ${other.where} ${other.wire} dash ${other.dash}, period ${other.period}, ${flows.travel % other.period === 0 ? "seamless" : "jumps at each loop"}`);

// The heartbeat, across more than two loops: sampled against its own animation clock.
const LOOPS = 2.25;
await evalJs(`(() => { document.querySelector('.dispatch-chat-core').scrollIntoView({ block: 'center' }); return true; })()`);
await painted();
const pulseSetup = await evalJs(`(() => {
  const core = document.querySelector('.dispatch-chat-core');
  const paths = [...core.querySelectorAll('.chat-pulse-trail, .chat-pulse-lead')];
  const anims = paths.map((p) => p.getAnimations()[0]);
  const r = core.getBoundingClientRect();
  window.__pulse = { lead: core.querySelector('.chat-pulse-lead'), anim: core.querySelector('.chat-pulse-lead').getAnimations()[0] };
  return { phase: core.dataset.phase, label: core.querySelector('.dispatch-chat-label')?.textContent, strokes: paths.map((p, i) => ({ cls: p.getAttribute('class'), dash: p.getAttribute('stroke-dasharray'), pathLength: p.getAttribute('pathLength'), period: p.getAttribute('stroke-dasharray').split(' ').reduce((a, n) => a + parseFloat(n), 0), duration: anims[i]?.effect.getComputedTiming().duration, iterations: String(anims[i]?.effect.getComputedTiming().iterations), start: anims[i]?.startTime, name: anims[i]?.animationName })),
    clip: { x: r.left + scrollX - 6, y: r.top + scrollY - 6, width: r.width + 12, height: r.height + 12 } };
})()`);
report.heartbeat = { setup: pulseSetup };
const duration = pulseSetup.strokes[0]?.duration;
check(pulseSetup.strokes.length === 4 && pulseSetup.strokes.every((s) => s.period === 148 && s.pathLength === "100" && s.duration === duration && s.iterations === "Infinity" && Math.abs(s.start - pulseSetup.strokes[0].start) < 1),
  "desktop: the heartbeat's trail and leading point share one 148-unit pattern, one duration and one clock", `${pulseSetup.phase} (${pulseSetup.label}): ${duration}ms a sweep; ${pulseSetup.strokes.map((s) => `${s.cls} ${s.dash}`).join(" | ")}`);
const READ_PULSE = `(() => { const { lead, anim } = window.__pulse; return { t: anim.currentTime, offset: parseFloat(getComputedStyle(lead).strokeDashoffset) }; })()`;
const pulseFrames = [];
const pulseSamples = [];
const pulseStart = await evalJs(READ_PULSE);
const pulseT0 = Date.now();
for (;;) {
  const [sample, shot] = await Promise.all([evalJs(READ_PULSE), send("Page.captureScreenshot", { format: "jpeg", quality: 90, clip: { ...pulseSetup.clip, scale: 3 }, optimizeForSpeed: true })]);
  pulseSamples.push(sample);
  pulseFrames.push({ data: shot.result.data });
  if (sample.t - pulseStart.t >= duration * LOOPS) break;
}
const pulseSeconds = (Date.now() - pulseT0) / 1000;
// Where the point is on the trace's 148-unit pattern, against where its clock says it should be.
const position = (s) => ((-s.offset % 148) + 148) % 148;
const expected = (s) => ((s.t % duration) / duration) * 148;
const drift = pulseSamples.map((s) => { const d = Math.abs(position(s) - expected(s)); return Math.min(d, 148 - d); });
const wraps = pulseSamples.slice(1).filter((s, i) => Math.floor(s.t / duration) !== Math.floor(pulseSamples[i].t / duration)).length;
// Across a loop boundary the pattern position must carry on (mod 148), not step back to a different picture.
const steps = pulseSamples.slice(1).map((s, i) => { const prev = pulseSamples[i]; const moved = (position(s) - position(prev) + 148) % 148; const want = (((s.t - prev.t) / duration) * 148) % 148; const d = Math.abs(moved - want); return Math.min(d, 148 - d); });
report.heartbeat.samples = pulseSamples.length;
report.heartbeat.loops = Math.round(((pulseSamples[pulseSamples.length - 1].t - pulseStart.t) / duration) * 100) / 100;
report.heartbeat.maxDriftUnits = Math.max(...drift);
report.heartbeat.maxStepErrorUnits = Math.max(...steps);
check(wraps >= 2 && Math.max(...drift) < 0.5 && Math.max(...steps) < 0.5, `desktop: over ${report.heartbeat.loops} loops (${wraps} loop boundaries crossed) the heartbeat point is always where a continuous sweep would be: no stop, no jump at the restart`,
  `${pulseSamples.length} samples; largest gap from the continuous position ${Math.max(...drift).toFixed(3)} of 148 units; largest frame-to-frame error ${Math.max(...steps).toFixed(3)}`);
report.heartbeat.recording = writeSequence("desktop-heartbeat", pulseFrames, pulseSeconds, { columns: 8, rows: 6, width: 220 });
check(pulseFrames.length >= 24, "desktop: the heartbeat is recorded across at least two full loops", `${pulseFrames.length} frames over ${report.heartbeat.recording.seconds}s (${report.heartbeat.loops} loops)${report.heartbeat.recording.recording ? `, ${report.heartbeat.recording.recording}` : ""}`);
// For comparison, the arithmetic of the trace before this change (period 78 against the shared 60-unit keyframe).
note(`before this change the trace's dash period was 78 and the shared keyframe moved it 60 a cycle: a ${78 - 60}-unit jump at every loop; now period 148, travel 148`);

/**
 * A launch the page never saw being prepared, for a task the board is not
 * showing: the registry run arrives already launched, with the executor's
 * frame, before anything on the board changes. The flight must still leave
 * from a row of its own task, not from the board's core.
 */
async function unpreparedLaunchPass() {
  const tag = "desktop unprepared";
  const out = (report.passes[tag] = {});
  const executor = "claude-code";
  await setViewport(DESKTOP);
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
  fixture.queue = [];
  fixture.runs = [inflightRun()];
  await navigate(`${BASE}/`);
  check(await until(MAP_LIVE(1)), `${tag}: the page loads with 1 run already in flight on the Ops map`);
  await evalJs("document.fonts.ready.then(() => true)");
  await evalJs(`(() => { const el = document.querySelector('#station-dispatch'); scrollTo(0, Math.max(0, el.getBoundingClientRect().top + scrollY - 84)); return true; })()`);
  await painted();
  // A queued task past the rows "up next" shows: it has no row anywhere on the page.
  const later = SEED.filter((t) => t.key.startsWith("later")).map((t) => ({ key: t.key, id: TASK[t.key] }));
  const hidden = await evalJs(`(${q(later)}).filter((t) => !document.querySelector('[data-flight-origin="' + t.id + '"]')).pop() ?? null`);
  check(!!hidden, `${tag}: the board holds a queued task it shows no row for`, hidden ? `${titleOf(hidden.key)} (counted in "more queued on the kanban")` : "every queued task has a row");
  if (!hidden) return out;
  const startedAt = iso();
  const run = { taskId: hidden.id, executor, title: titleOf(hidden.key), workspace: "/tmp/fixture", kind: "task", phase: "thinking", status: "active", model: "claude-fable-5-2", startedAt, updatedAt: startedAt, lastActivityAt: startedAt };
  fixture.runs = [...fixture.runs, run];
  // The registry run and the executor's frame, and nothing else: the task is still "todo" on the board.
  emit("task.started", { taskId: hidden.id, executor });
  check(await until(`window.__rec.flights.length > 0 && window.__rec.flights.every((f) => f.removed)`), `${tag}: the launch draws a flight, which completes`);
  const flights = await flightLog();
  const rec = await recState();
  out.flights = flights.map(({ samples, ...rest }) => ({ ...rest, sampleCount: samples.length }));
  const flight = flights[0];
  check(flights.length === 1 && flight.id === `${hidden.id}@${startedAt}`, `${tag}: exactly one flight, keyed on the registry run`, flights.map((f) => f.id).join(", ") || "none");
  if (!flight) return out;
  const crossing = flight.legs.find((leg) => leg.phase === "crossing");
  // The recorder reads the origin the moment the flight is added to the page: the row was there first.
  check(flight.originKind === "prep" && !!flight.origin && flight.originStage === "launched" && flight.originText.toLowerCase().includes(titleOf(hidden.key).toLowerCase()),
    `${tag}: when the flight starts, a row for its own task is on Tactical under "preparing for dispatch", reading "launched"`, `origin ${flight.originKind}, stage ${flight.originStage}: ${flight.originText}`);
  check(flight.originKind !== "board core" && within(crossing?.from, flight.origin, 1), `${tag}: the particle leaves the edge of that row, not the board's core`, `starts at ${q(crossing?.from)} on row ${q(flight.origin && Object.fromEntries(Object.entries(flight.origin).map(([k, v]) => [k, Math.round(v)])))}`);
  check(flight.phases.join(",") === "crossing,divert,landed" && near(crossing?.to, flight.hub, 1.5) && flight.executor === executor, `${tag}: it crosses to the Ops hub and goes on to ${executor}`, `${flight.phases.join(" → ")}; crossing ends ${q(crossing?.to)}, hub ${q(flight.hub)}`);
  check(rec.arrivals.length === 0, `${tag}: the row is given no entrance animation: the task was not seen arriving`, `${rec.arrivals.length} entrances`);
  // The board catches up: the task is in progress, in its lane, and the stand-in row is gone.
  await patchTask(hidden.id, { status: "in_progress" });
  emit("executor.progress", { progress: { taskId: hidden.id, executor, phase: "thinking" } });
  const settled = await until(`!document.querySelector('[data-lane="prep"] [data-flight-origin=${q(hidden.id)}]') && document.querySelector('[data-lane="flight"] [data-flight-origin=${q(hidden.id)}]')`);
  const rows = await evalJs(`document.querySelectorAll('[data-flight-origin=${q(hidden.id)}]').length`);
  check(settled && rows === 1 && (await recState()).flights === 1, `${tag}: once the board refreshes, the task has one row, in progress, and no second flight`, `${rows} row(s), ${(await recState()).flights} flight`);
  return out;
}

// ── the dispatch itself ──
// First, while the board still has queued tasks it shows no row for.
await unpreparedLaunchPass();
await dispatchPass(DESKTOP, "desktop", { executor: "claude-code", record: true });
await dispatchPass(DESKTOP, "hold", { executor: "antigravity", holdAtHub: true });
await dispatchPass(DESKTOP, "reduced", { executor: "claude-code", reduced: true });
await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });

// ── phone ──
// At the phone's own 390x844: once with the screen on Ops, once with it on the task's row on Tactical.
await dispatchPass(PHONE, "phone", { executor: "codex", record: true });
await dispatchPass(PHONE, "later1", { executor: "claude-code", record: true, view: "tactical" });
const phoneStations = await evalJs(READ_STATIONS);
report.stations.phone = phoneStations;
const pb = phoneStations.boxes;
check(pb["station-taskboard"].top < pb["station-dispatch"].top && pb["station-dispatch"].top < pb["station-knowledge"].top && pb["station-knowledge"].top < pb["station-power"].top && Object.values(pb).every((r) => r.left >= 0 && r.left + r.width <= PHONE.width),
  "phone: the stations stack in the order Tactical, Ops Dispatch, Knowledge, Power, each inside the 390px viewport", q(pb));
check(phoneStations.overflowX <= 0, "phone: the page does not scroll sideways", `overflow ${phoneStations.overflowX}px`);
const phoneTally = await evalJs(`(() => { const cells = [...document.querySelectorAll('.tactical-tally > div')].map((d) => { const r = d.getBoundingClientRect(); const dt = d.querySelector('dt'); return { top: Math.round(r.top), text: d.innerText.replace(/\\s+/g, ' '), clipped: dt.scrollWidth > dt.clientWidth + 1 }; }); return { rows: new Set(cells.map((c) => c.top)).size, cells }; })()`);
check(phoneTally.rows === 2 && phoneTally.cells.every((c) => !c.clipped), "phone: the lane counts sit two by two with their labels whole", phoneTally.cells.map((c) => c.text).join(", "));
await still(PHONE, ["#station-taskboard", "#station-dispatch"], "phone-00-tactical-above-ops.png");

check(exceptions.length === 0, "no uncaught page exception during the run", exceptions.slice(0, 3).join(" | "));

report.failures = failures;
fs.writeFileSync(path.join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
ws.close();
await teardown();
console.log(failures.length ? `CHECK_RESULT fail (${failures.length}): ${failures.join("; ")}` : `CHECK_RESULT pass; stills, frame sequences, recordings and report.json in ${OUT}`);
process.exit(failures.length ? 1 : 0);
