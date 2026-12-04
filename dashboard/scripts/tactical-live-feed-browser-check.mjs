#!/usr/bin/env node
/**
 * Real-browser check for task 488d899a (2026-12-03): every live run on a
 * Tactical card shows its own working steps, in the chat step feed's look,
 * with the model and thinking level it runs on; and the event ticker that ran
 * across the bottom of every page is gone, its connection state, alerts, event
 * log and display size control kept on a status dock in the bottom-left corner.
 *
 * No real dispatch is made and nothing reaches the live board, the live Praxis
 * or nexus.db. One foreground process owns the stack and tears it down by
 * process group (the pattern of scripts/tactical-flight-browser-check.mjs):
 *   - a stand-in for Praxis, in this process. It answers dispatch state (the
 *     run registry), the run-steps snapshot and the inbox's pending requests
 *     from tables this script edits, and serves /stream, the SSE feed the
 *     Nexus relay holds open. Down it this script sends `executor.steps`
 *     frames shaped as Praxis's executors/run-steps.ts sends them (one counter
 *     per run, only the steps that changed, plain text already redacted), and
 *     `task.failed` and `task.created` frames;
 *   - a throwaway Nexus API (this checkout's server/server.js) on a temporary
 *     SQLite database seeded with one project and its tasks, PRAXIS_URL at the
 *     stand-in and PRAXIS_MODEL_REGISTRY_PATH at a registry fixture written
 *     here, so model names come from the registry as they do live;
 *   - `next dev --webpack` from this checkout on an OS-assigned port, dist dir
 *     .next-verify-live-feed (Webpack: a Praxis worktree links node_modules
 *     from the shared checkout, and Turbopack refuses that symlink);
 *   - headless Chrome over CDP, its host resolver mapping localhost:3000 to
 *     that next dev and localhost:4000 to the throwaway API. The pages load
 *     from http://localhost:3000, the live cockpit's origin, because the API's
 *     socket accepts only its own listed origins (server/server.js): from any
 *     other port the page gets no socket and falls back to the SSE stream.
 *     Before any page loads, the check reads the dispatch state through
 *     localhost:3000 and stops unless the stand-in's own words come back, so
 *     a mapping that did not take never reaches the live cockpit's pages.
 *
 * The dev server runs with this checkout's next.config.ts, which hides Next's
 * dev indicator: it sat in the bottom-left corner over the status dock.
 *
 * No step waits a fixed time: readiness comes from the children's own lines,
 * page states from a DOM observer (its limit is a failure bound), and each
 * frame of the feed sequence is sent only once the page has painted the one
 * before it, so the sequence shows every state.
 *
 * Each still and each layout read is made with the page's stylesheet applied.
 * next dev compiles a route the first time a page calls it, and the hot update
 * that follows can leave the page unstyled for a moment: an earlier run saved
 * a still of bare HTML that way, and a read such as "no fixed strip" holds on
 * bare HTML for the wrong reason. The check waits for the stylesheet, takes a
 * still again when the stylesheet was not applied or changed while it was
 * taken, and fails if any still or read never had it.
 *
 * What it checks, at desktop 1440x900 and phone 390x844:
 *   Tactical  each live run's section on its own card: the worker's, a QA
 *             review's on the reviewed task's card labelled Review, a run being
 *             prepared on its row in "preparing for dispatch", an Antigravity
 *             run (launch steps only) and a run with nothing recorded about its
 *             model; a task with no live run has no section. Each section leads
 *             with the model and thinking level the run is actually using,
 *             which only the CLI's own report can say (else "unknown"), and
 *             keeps what Praxis asked for apart as "(requested ...)". The
 *             worker's feed updates frame by
 *             frame; markup in step text stays text; opening a section lists
 *             every step. The cards read one snapshot and the live connection:
 *             the snapshot reads and the page's connections are counted.
 *   No strip  no fixed element runs across the bottom of the home page or the
 *             Activity page, and an event's text shows nowhere but in the event
 *             log.
 *   Dock      on the Activity page: the connection chip, an input-needed alert
 *             with its Inbox link, a recent failure (red) with its task link and
 *             the request it outranks, the event log (each row linked), the
 *             display size control; Offline when the browser loses the network
 *             and Live when it returns, then Offline once the API stops (the
 *             SSE stream through next dev's proxy still reads open then: the
 *             connection lifecycle's probe is what notices).
 *   Floating  with the mini player playing, the voice dock and a stand-in for
 *             the travel shell's feedback launcher on screen, on the home page
 *             and the Activity page: the status dock, mini player, voice dock
 *             and launcher do not overlap and each control is on top where it
 *             sits. The home page again in a display shell: the check sets
 *             window.__NEXUS_DISPLAYS__ before any page script, as the Windows
 *             desktop shell does, which adds the Displays button just above the
 *             status dock, and the button joins the same checks. (The document
 *             review page is checked by
 *             scripts/document-review-qa/verify-floating-controls.mjs.)
 *
 *   node scripts/tactical-live-feed-browser-check.mjs
 *
 * Env: CHECK_OUT (docs/reviews/2026-12-03-tactical-live-feed-evidence),
 * CHECK_CHROME, CHECK_FFMPEG. Writes PNG stills, a contact sheet and an MP4 of
 * the feed updating (one frame per state), and report.json; exits 1 on any
 * failed assertion.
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
const OUT = path.resolve(process.env.CHECK_OUT || path.join(NEXUS, "docs/reviews/2026-12-03-tactical-live-feed-evidence"));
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
  console.log(`${ok ? "CHECK_OK  " : "CHECK_FAIL"} ${label}${detail ? ` :: ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
  if (!ok) failures.push(label);
  return ok;
};
const note = (text) => console.log(`CHECK_NOTE  ${text}`);

// ── the Praxis stand-in ──
const iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();
const fixture = { runs: [], queue: [], hitl: [] };
/** What Praxis's run-steps recorder holds for each live run (executors/run-steps.ts), by run id. */
const recorded = new Map();
/** The stand-in Praxis process's start time, which every frame's runs and the snapshot carry (RUN_STEPS_EPOCH). */
const EPOCH = Date.now();
/** Requests the stand-in answered, by path: the run-steps snapshot count is part of the evidence. */
const served = {};
const streams = new Set();
/** Send one frame down the stream the Nexus relay holds open, as Praxis's event bus does. */
function emit(type, body) {
  const event = { type, at: iso(), eventId: randomUUID(), ...body };
  for (const res of streams) res.write(`id: ${event.eventId}\nevent: ${type}\ndata: ${JSON.stringify(event)}\n\n`);
  return event;
}
const step = (id, seq, kind, text, status) => ({ id, seq, kind, text, status, started_ms: Date.now() });
function record(runTaskId, executor, runStartedAt, steps, frames) {
  recorded.set(runTaskId, { taskId: runTaskId, executor, runStartedAt, seq: frames, steps: new Map(steps.map((s) => [s.id, s])) });
}
/** One `executor.steps` frame for one run: the steps that changed, the run's next counter and its step total. */
function stepFrame(runTaskId, changed) {
  const run = recorded.get(runTaskId);
  for (const s of changed) run.steps.set(s.id, { ...run.steps.get(s.id), ...s });
  run.seq += 1;
  return emit("executor.steps", { runs: [{ taskId: run.taskId, executor: run.executor, runStartedAt: run.runStartedAt, epoch: EPOCH, seq: run.seq, steps: changed.map((s) => run.steps.get(s.id)), stepCount: run.steps.size }] });
}
const EXECUTORS = ["claude-code", "codex", "antigravity", "openrouter"];
function dispatchState() {
  const active = fixture.runs.filter((r) => r.status === "active");
  const limit = 10;
  const occupancy = Object.fromEntries(EXECUTORS.map((e) => [e, { active: active.filter((r) => r.executor === e).length, slots: null, free: limit - active.length }]));
  return {
    antigravity: { bridge: null, active: 0, pending: 0, queue: [] }, dispatchLog: [], cron: [],
    executors: {
      runs: fixture.runs, sessions: [], history: [], cliQueue: fixture.queue, workers: { available: true, workers: [] },
      cliConcurrency: { limit, burst: false, reason: "fixture state for the Tactical live feed check", slots: {}, active: active.length, free: limit - active.length, occupancy, queued: fixture.queue.length },
      dispatchedToday: { total: fixture.runs.length, failed: 0 },
      posture: { mode: "nominal", available: ["claude-code", "codex", "antigravity"], suspended: [], crossExecutorQaPossible: true, summary: "fixture", since: iso(-36e6) },
    },
    localLlm: { worker: { paused: false }, counts: {}, jobs: [] },
    lmStudio: { reachable: true, models: [], loadedCount: 1, lastActivityAt: null },
    system: { memory: { totalBytes: 64 * 1024 ** 3, availBytes: 40 * 1024 ** 3, availPct: 62 } },
  };
}
/** Praxis's snapshot route: every live run's recorded steps (GET /api/dispatch/run-steps). */
const runStepsSnapshot = () => [...recorded.values()]
  .filter((r) => fixture.runs.some((run) => run.taskId === r.taskId && run.status === "active"))
  .map((r) => ({ taskId: r.taskId, executor: r.executor, runStartedAt: r.runStartedAt, seq: r.seq, steps: [...r.steps.values()], stepCount: r.steps.size }));
const praxis = http.createServer((req, res) => {
  const url = new URL(req.url, "http://fixture");
  served[url.pathname] = (served[url.pathname] ?? 0) + 1;
  const json = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  if (req.method !== "GET") return json(405, { error: "the Tactical live feed fixture is read-only" });
  if (url.pathname === "/stream") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    res.write(": fixture stream\n\n");
    streams.add(res);
    req.on("close", () => streams.delete(res));
    return;
  }
  if (url.pathname === "/api/dispatch/state") return json(200, dispatchState());
  if (url.pathname === "/api/dispatch/run-steps") return json(200, { epoch: EPOCH, runs: runStepsSnapshot() });
  if (url.pathname === "/hitl/pending") return json(200, { requests: fixture.hitl });
  if (url.pathname === "/hitl/recent") return json(200, { requests: [] });
  if (url.pathname === "/api/council/sessions") return json(200, { sessions: [] });
  if (url.pathname === "/api/council/benches") return json(200, { benches: [] });
  return json(404, { error: "not in the Tactical live feed fixture" });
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
  const logPath = path.join(os.tmpdir(), `nexus-live-feed-${name}.txt`);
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
  const entry = { name, child, closed };
  children.push(entry);
  return { ready, logPath, entry };
}
/** Stop one child's process group and wait until every process holding its output has exited. */
async function stopChild(entry) {
  if (entry.child.exitCode === null && entry.child.signalCode === null) {
    try { process.kill(-entry.child.pid, "SIGTERM"); } catch { try { entry.child.kill("SIGTERM"); } catch { /* gone */ } }
  }
  await entry.closed;
}

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nexus-live-feed-")));
const distDir = ".next-verify-live-feed";
const restore = ["tsconfig.json", "next-env.d.ts"].map((name) => {
  const file = path.join(DASHBOARD, name);
  return { file, bytes: fs.existsSync(file) ? fs.readFileSync(file) : null };
});
async function teardown() {
  for (const res of streams) res.end();
  for (const entry of children.reverse()) await stopChild(entry);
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
  { key: "worker", name: "Repair the intake form validation", status: "in_progress", priority: 4 },
  { key: "reviewed", name: "Number the day's schedule slots", status: "in_progress", priority: 4 },
  { key: "agy", name: "Audit the landing page on a phone", status: "in_progress", priority: 3 },
  { key: "unknown", name: "Thought stream box follows the live run", status: "in_progress", priority: 3 },
  { key: "idle", name: "Tidy the vault index projection", status: "in_progress", priority: 2 },
  { key: "prep", name: "Refresh the model registry fixture", status: "todo", priority: 5 },
  { key: "later1", name: "Rebuild the fleet system map", status: "todo", priority: 1 },
  { key: "later2", name: "Weekly vault index", status: "todo", priority: 1 },
];
const seedScript = `
const db = require(${JSON.stringify(path.join(NEXUS, "db"))});
(async () => {
  const project = await db.upsertProject({ name: "live-feed-check", description: "throwaway project for scripts/tactical-live-feed-browser-check.mjs", type: "tool", path: ${JSON.stringify(projectDir)}, tasks_list: [] });
  const out = {};
  for (const t of ${JSON.stringify(SEED)}) {
    const task = await db.createTask({ project_id: project.id, name: t.name, description: "verification fixture", status: t.status, priority: t.priority });
    out[t.key] = task.id;
  }
  process.stdout.write("SEEDED " + JSON.stringify({ project: project.id, tasks: out }) + "\\n");
  process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });`;
// The registry Praxis writes (data/model-registry.json), reduced to the models the fixture runs use; the shape of
// server/__tests__/fixtures/model-registry.js. Display names on the cards come from here, as they do live.
const registryPath = path.join(tmp, "model-registry.json");
const efforts = ["low", "medium", "high", "xhigh", "max"];
fs.writeFileSync(registryPath, JSON.stringify({ schemaVersion: 1, generatedAt: iso(), executors: {
  "claude-code": { executor: "claude-code", source: "fixture", models: [
    { id: "claude-opus-5-5", label: "Opus 5.5", efforts, listed: true, current: true, priority: 1 },
    { id: "claude-sonnet-5-5", label: "Sonnet 5.5", efforts, listed: true, current: true, priority: 2 },
  ] },
  codex: { executor: "codex", source: "fixture", models: [{ id: "gpt-6.2-astra", label: "GPT-6.2 Astra", efforts: [...efforts, "ultra"], listed: true, current: true, priority: 1 }] },
  antigravity: { executor: "antigravity", source: "fixture", models: [{ id: "gemini-4-neon", label: "Gemini 4 Neon", efforts: ["high", "medium", "low"], listed: true, current: true,
    displayByEffort: { high: "Gemini 4 Neon (High)", medium: "Gemini 4 Neon (Medium)", low: "Gemini 4 Neon (Low)" } }] },
} }));
const emptyFleetEnv = path.join(tmp, "empty-fleet-env");
fs.writeFileSync(emptyFleetEnv, "");
const apiEnv = { ...process.env, NEXUS_DB_PATH: dbPath, NEXUS_CHAT_FILES_DIR: path.join(tmp, "chat-files"), NEXUS_REVIEW_BLOB_DIR: path.join(tmp, "review-blobs"), PRAXIS_URL, FLEET_ENV_PATH: emptyFleetEnv, PRAXIS_MODEL_REGISTRY_PATH: registryPath };
const seeded = spawnSync(process.execPath, ["-e", seedScript], { cwd: NEXUS, env: apiEnv, encoding: "utf8" });
const seedLine = seeded.stdout.split("\n").find((line) => line.startsWith("SEEDED "));
if (seeded.status !== 0 || !seedLine) await abort(`could not seed the temporary board: ${seeded.stderr || seeded.stdout}`);
const { tasks: TASK } = JSON.parse(seedLine.slice(7));
const titleOf = (key) => SEED.find((t) => t.key === key).name;

// ── the live runs, as Praxis's registry and its run-steps recorder would hold them ──
const REVIEW = `qa--${TASK.reviewed}`;
const run = (taskId, executor, title, startedAt, extra) => ({ taskId, executor, title, workspace: "/tmp/fixture", kind: taskId.startsWith("qa--") ? "qa" : "task", status: "active", startedAt, updatedAt: iso(), lastActivityAt: iso(), ...extra });
const STARTED = { worker: iso(-14 * 60e3), review: iso(-3 * 60e3), agy: iso(-8 * 60e3), unknown: iso(-60e3), prep: iso(-20e3) };
fixture.runs = [
  // Claude Code names its model in its own stream (servedModel): reported. The level is only ever what Praxis recorded.
  run(TASK.worker, "claude-code", titleOf("worker"), STARTED.worker, { phase: "writing", requestedModel: "claude-opus-5-5", model: "claude-opus-5-5", servedModel: "claude-opus-5-5", requestedEffort: "xhigh" }),
  // A QA review run of another task: its section belongs on the reviewed task's card. Codex names no model: unknown, beside the request.
  run(REVIEW, "codex", `Review: ${titleOf("reviewed")}`, STARTED.review, { phase: "reviewing", requestedModel: "gpt-6.2-astra", model: "gpt-6.2-astra", requestedEffort: "high" }),
  // agy takes the level as part of the display name Praxis passes: the registry maps it back.
  run(TASK.agy, "antigravity", titleOf("agy"), STARTED.agy, { phase: "browsing", requestedModel: "Gemini 4 Neon (High)", model: "Gemini 4 Neon (High)" }),
  // Nothing recorded about the model or the level: both must read unknown.
  run(TASK.unknown, "codex", titleOf("unknown"), STARTED.unknown, { phase: "thinking" }),
  // Registered and still being prepared (phase dispatching, no task.started yet): its row is in "preparing for dispatch".
  run(TASK.prep, "claude-code", titleOf("prep"), STARTED.prep, { phase: "dispatching", requestedModel: "claude-sonnet-5-5", model: "claude-sonnet-5-5", requestedEffort: "medium" }),
];
// Launch steps carry Praxis's ids and words (noteRunLaunchStage); tool steps carry the chat labels (chatStepLabel).
record(TASK.worker, "claude-code", STARTED.worker, [
  step("stage:handoff", 1, "tool", "Hand the task to Claude Code", "done"),
  step("stage:spawn", 2, "tool", "Start the Claude Code process", "done"),
  step("w3", 3, "reasoning", "Reading the intake form and the tests that cover its validation", "done"),
  step("w4", 4, "tool", "Read intake-form.tsx", "done"),
  // Markup in a step is text: the card must show the brackets, not a bold word.
  step("w5", 5, "reasoning", "The form labels the field <b>Email</b>; the check has to run before blur", "done"),
  step("w6", 6, "tool", "Run npm test", "running"),
], 3);
record(REVIEW, "codex", STARTED.review, [
  step("stage:handoff", 1, "tool", "Hand the task to Codex", "done"),
  step("stage:spawn", 2, "tool", "Start the Codex process", "done"),
  step("r3", 3, "tool", "Run git diff", "done"),
  step("r4", 4, "tool", "Run npm test", "running"),
], 2);
record(TASK.agy, "antigravity", STARTED.agy, [
  step("stage:handoff", 1, "tool", "Hand the task to Antigravity", "done"),
  step("stage:spawn", 2, "tool", "Start the Antigravity process", "done"),
], 2);
record(TASK.unknown, "codex", STARTED.unknown, [
  step("stage:handoff", 1, "tool", "Hand the task to Codex", "done"),
  step("stage:spawn", 2, "tool", "Start the Codex process", "done"),
  step("u3", 3, "tool", "Read thought-stream.tsx", "running"),
], 2);
record(TASK.prep, "claude-code", STARTED.prep, [
  step("stage:handoff", 1, "tool", "Hand the task to Claude Code", "done"),
  step("stage:spawn", 2, "tool", "Start the Claude Code process", "running"),
], 1);
/** The model line each section must show (the visible text), from the registry fixture above. */
const MODEL_LINE = {
  [TASK.worker]: { text: "Claude Opus 5.5 · thinking unknown (requested X-High)", model: "reported", effort: "unknown" },
  [REVIEW]: { text: "model unknown (requested GPT-6.2 Astra) · thinking unknown (requested High)", model: "unknown", effort: "unknown" },
  [TASK.agy]: { text: "model unknown (requested Gemini 4 Neon) · thinking unknown (requested High)", model: "unknown", effort: "unknown" },
  [TASK.unknown]: { text: "model unknown · thinking unknown", model: "unknown", effort: "unknown" },
  [TASK.prep]: { text: "model unknown (requested Claude Sonnet 5.5) · thinking unknown (requested Medium)", model: "unknown", effort: "unknown" },
};
/** An ordinary request in the inbox, as Praxis's ask_robert files one. */
const ASK = {
  id: "fixture-ask-1", question: "**Project:** live-feed-check\n\n1. Keep the dock's chime?", reason: "explicit_request", requestedAt: iso(-60e3),
  metadata: { kind: "ask-robert", brief: { project: "live-feed-check", situation: "A fixture request.", problem: "Nothing real depends on it.", ask: "Answer the fixture question below." } },
};

const apiPort = await freePort();
const api = start("api", process.execPath, ["server/server.js"], { cwd: NEXUS, env: { ...apiEnv, PORT: String(apiPort) } }, /Local Nexus running on/);
try { await api.ready; } catch (err) { await abort(err.message); }
const API = `http://127.0.0.1:${apiPort}`;
console.log(`CHECK_API ${API} (temporary database with ${SEED.length} seeded tasks; Praxis stand-in ${PRAXIS_URL})`);

const devPort = await freePort();
const dev = start("next-dev", "npx", ["next", "dev", "--webpack", "-p", String(devPort)],
  { cwd: DASHBOARD, env: { ...process.env, NEXT_DIST_DIR: distDir, NEXUS_API_URL: API, NEXT_PUBLIC_API_URL: API } }, /\bReady in\b/);
try { await dev.ready; } catch (err) { await abort(err.message); }
// The live cockpit's origin, which the API's socket accepts; Chrome maps it to this check's next dev (see the header).
const BASE = "http://localhost:3000";
console.log(`CHECK_BASE ${BASE} (mapped to next dev on 127.0.0.1:${devPort})`);

const chrome = start("chrome", CHROME, [
  `--host-resolver-rules=MAP localhost:3000 127.0.0.1:${devPort}, MAP localhost:4000 127.0.0.1:${apiPort}, MAP 127.0.0.1:4000 127.0.0.1:${apiPort}`, "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${path.join(tmp, "chrome-profile")}`,
  "--no-first-run", "--disable-gpu", "--hide-scrollbars", "--autoplay-policy=no-user-gesture-required", "about:blank"], {}, /DevTools listening on (ws:\/\/\S+)/);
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

// The page's connections, counted per page load: the cards must ride the deck's one live connection and read the
// run-steps snapshot once, however many cards and frames there are.
const traffic = { sockets: 0, eventSources: 0, runStepReads: 0, runStepPolls: [] };
listeners.push((m) => {
  if (m.method === "Network.webSocketCreated" && m.params.url.includes("/socket.io/")) traffic.sockets += 1;
  if (m.method === "Network.requestWillBeSent") {
    const { url } = m.params.request;
    if (m.params.type === "EventSource") traffic.eventSources += 1;
    if (url.includes("/api/praxis/run-steps")) { traffic.runStepReads += 1; traffic.runStepPolls.push(Date.now()); }
  }
});
const resetTraffic = () => Object.assign(traffic, { sockets: 0, eventSources: 0, runStepReads: 0, runStepPolls: [] });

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
window.__qa = {
  describe(el) {
    if (!el) return "nothing";
    if (el.id === "praxis-feedback-host") return "feedback launcher";
    const label = el.getAttribute && (el.getAttribute("aria-label") || el.getAttribute("title"));
    const region = el.closest?.("[data-status-dock]") ? "status dock" : el.closest?.('[aria-label="Global voice controls"]') ? "voice dock" : el.closest?.('[aria-label="Stop and dismiss"]') || el.closest?.("[data-qa-audio]") ? "audio player" : "";
    return [el.tagName.toLowerCase(), label, region, (el.textContent || "").trim().slice(0, 30)].filter(Boolean).join(" | ");
  },
  /** Every sample point of el must hit el itself: the centre and four inner points, and (for square controls) four
   *  corners set in from each corner far enough to sit inside its rounding. */
  hit(el, corners = true) {
    const r = el.getBoundingClientRect();
    const pts = [[0.5, 0.5], [0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]].map(([fx, fy]) => [r.left + r.width * fx, r.top + r.height * fy]);
    const zoom = parseFloat(getComputedStyle(document.body).zoom) || 1;
    // A pill's radius computes huge (rounded-full); the drawn rounding is at most half the shorter side.
    const k = 3 + Math.min((parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0) * zoom, Math.min(r.width, r.height) / 2) * 0.3;
    if (corners) pts.push([r.left + k, r.top + k], [r.right - k, r.top + k], [r.left + k, r.bottom - k], [r.right - k, r.bottom - k]);
    const misses = [];
    for (const [x, y] of pts) {
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) { misses.push({ x: Math.round(x), y: Math.round(y), by: "outside the window" }); continue; }
      let h = document.elementFromPoint(x, y);
      const root = el.getRootNode();
      if (h && root !== document && h.shadowRoot === root) h = root.elementFromPoint(x, y);
      if (!(h === el || el.contains(h))) misses.push({ x: Math.round(x), y: Math.round(y), by: this.describe(h) });
    }
    return { rect: { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom) }, ok: misses.length === 0, misses };
  },
  /** The travel shell's feedback widget reduced to its launcher: same host id, class, CSS and label (feedback-widget/src/ui.ts). */
  mountLauncher() {
    if (document.getElementById("praxis-feedback-host")) return true;
    const host = document.createElement("div"); host.id = "praxis-feedback-host";
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = ".launcher { position: fixed; bottom: 14px; right: 14px; z-index: 2147483000; width: 48px; height: 48px; border-radius: 50%; background: #22d3ee; color: #fff; border: 0; box-shadow: 0 4px 14px rgba(0,0,0,.35); }";
    const button = document.createElement("button"); button.className = "launcher"; button.type = "button";
    button.setAttribute("aria-label", "Send feedback to Praxis"); button.title = "Send feedback to Praxis";
    shadow.append(style, button); document.body.appendChild(host);
    return true;
  },
  launcher() { return document.getElementById("praxis-feedback-host")?.shadowRoot?.querySelector(".launcher") || null; },
  /** CortexProvider's playChatAudio, reached through React's fiber tree: the same call a chat audio button makes. */
  playAudio() {
    const el = document.querySelector("main");
    const key = el && Object.keys(el).find((k) => k.startsWith("__reactFiber$"));
    let fiber = key ? el[key] : null, play = null;
    while (fiber && !play) { const v = fiber.memoizedProps && fiber.memoizedProps.value; if (v && typeof v.playChatAudio === "function") play = v.playChatAudio; fiber = fiber.return; }
    if (!play) return false;
    const rate = 8000, seconds = 250, bytes = rate * seconds, buf = new ArrayBuffer(44 + bytes), v = new DataView(buf);
    const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    str(0, "RIFF"); v.setUint32(4, 36 + bytes, true); str(8, "WAVE"); str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true); str(36, "data"); v.setUint32(40, bytes, true);
    new Uint8Array(buf, 44).fill(128);
    play({ key: "qa-live-feed", src: URL.createObjectURL(new Blob([buf], { type: "audio/wav" })), mimeType: "audio/wav", name: "Praxis morning status report", kind: "full_status_report" });
    return true;
  },
  audioPlayer() { return document.querySelector('[aria-label="Stop and dismiss"]')?.parentElement || null; },
  dock() { return document.querySelector("[data-status-dock]"); },
  voice() { return document.querySelector('[aria-label="Global voice controls"]'); },
  /** The display shells' Displays button (presentation-controller.tsx), bottom left just above the status dock. */
  displays() { return [...document.querySelectorAll("button.fixed")].find((b) => /^Displays/.test(b.textContent.trim())) || null; },
  /** The floating controls must not cover one another. */
  overlaps() {
    const boxes = [["status dock", this.dock()], ["audio player", this.audioPlayer()], ["voice dock", this.voice()], ["feedback launcher", this.launcher()], ["displays button", this.displays()]]
      .filter(([, el]) => el && el.getClientRects().length).map(([name, el]) => [name, el.getBoundingClientRect()]);
    const found = [];
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const [a, ra] = boxes[i], [b, rb] = boxes[j];
      if (ra.left < rb.right - 0.5 && rb.left < ra.right - 0.5 && ra.top < rb.bottom - 0.5 && rb.top < ra.bottom - 0.5) found.push(a + " / " + b);
    }
    return found;
  },
  /** Fixed elements laid across the foot of the window, edge to edge: what the retired ticker was. */
  bottomStrips() {
    return [...document.querySelectorAll("body *")].filter((el) => {
      const cs = getComputedStyle(el);
      if (cs.position !== "fixed" || cs.display === "none" || cs.visibility === "hidden") return false;
      const r = el.getBoundingClientRect();
      return r.height > 0 && r.left <= 1 && r.right >= innerWidth - 1 && Math.abs(r.bottom - innerHeight) <= 2 && r.height < innerHeight / 2;
    }).map((el) => el.tagName.toLowerCase() + "." + String(el.className).slice(0, 80));
  },
  rect(el) { if (!el) return null; const r = el.getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) }; },
  /** The page's stylesheet links (each with whether it has loaded) and whether globals.css applies: its body rule gives
   *  the body the theme's background, which bare HTML does not have. The key changes with the document, the links,
   *  the style elements and each stylesheet swap or load. */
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
await send("Page.enable");
await send("Runtime.enable");
await send("Network.enable");
await send("Page.addScriptToEvaluateOnNewDocument", { source: PAGE_HELPERS });

/** Two animation frames: whatever the page committed before the call is on screen. */
const painted = () => evalJs("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))");
/** Resolves true as soon as `predicate` (a page expression) holds, watching the DOM; false if it has not held after `limitMs` (a failure bound). */
const until = (predicate, limitMs = 60_000) => evalJs(`new Promise((resolve) => {
  const holds = () => { try { return Boolean(${predicate}); } catch { return false; } };
  if (holds()) return resolve(true);
  const observer = new MutationObserver(() => { if (holds()) { observer.disconnect(); clearTimeout(limit); resolve(true); } });
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  const limit = setTimeout(() => { observer.disconnect(); resolve(holds()); }, ${limitMs});
})`);
/**
 * Resolves true as soon as the page's stylesheets have loaded and apply (window.__qa.css()), watching stylesheet loads
 * and the DOM; false if they do not within `limitMs` (a failure bound). next dev compiles a route the first time a page
 * calls it (the home page's /api/token-usage, for one), and the hot update that follows can leave the page unstyled for
 * a moment: a still taken then shows bare HTML, and a layout read then measures it.
 */
const stylesApplied = (limitMs = 30_000) => evalJs(`new Promise((resolve) => {
  if (window.__qa.css().applied) return resolve(true);
  const check = () => { if (window.__qa.css().applied) finish(true); };
  const observer = new MutationObserver(check);
  const limit = setTimeout(() => finish(window.__qa.css().applied), ${limitMs});
  function finish(value) { observer.disconnect(); document.removeEventListener("load", check, true); clearTimeout(limit); resolve(value); }
  observer.observe(document, { subtree: true, childList: true, attributes: true });
  document.addEventListener("load", check, true);
})`);
/** Stills taken again because the stylesheet changed while they were taken, and any still or read made without it. */
const styleLog = { retaken: [], unstyled: [] };
/**
 * A screenshot with the page's stylesheet applied throughout: it waits for the stylesheet, and is taken again when the
 * stylesheet was not applied or changed while it was taken (three tries, then it is logged as unstyled). `capture`
 * lays out and captures, returning the image data, or null when its target is missing.
 */
async function styledCapture(name, capture) {
  let data = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const ready = await stylesApplied();
    const before = await evalJs("window.__qa.css()");
    data = await capture();
    if (data === null) return null;
    const after = await evalJs("window.__qa.css()");
    if (ready && before.applied && after.applied && before.key === after.key) {
      if (attempt > 1) styleLog.retaken.push(`${name} (try ${attempt})`);
      return data;
    }
    note(`${name}: the stylesheet was not applied or changed while the still was taken (${before.links} -> ${after.links} links, body ${after.background}); taking it again`);
  }
  styleLog.unstyled.push(name);
  return data;
}
/**
 * A page read (an expression) made with the stylesheet applied: bare HTML lays out differently, and a check such as
 * "no strip along the bottom" would hold on it for the wrong reason. The stylesheet is checked in the same evaluation
 * as the read, which is read again when it was not applied (three tries, then the read is logged as unstyled).
 */
async function styledRead(tag, expression) {
  let read = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await stylesApplied();
    read = await evalJs(`(() => { const applied = window.__qa.css().applied; return { applied, value: ${expression} }; })()`);
    if (read.applied) return read.value;
  }
  styleLog.unstyled.push(`${tag} (read)`);
  return read.value;
}
async function navigate(url) {
  resetTraffic();
  const loaded = once("Page.loadEventFired");
  await send("Page.navigate", { url });
  await loaded;
}
const setViewport = async (vp, height = vp.height) => {
  await send("Emulation.setDeviceMetricsOverride", { width: vp.width, height, deviceScaleFactor: vp.scale, mobile: vp.mobile });
  await send("Emulation.setTouchEmulationEnabled", { enabled: vp.mobile, maxTouchPoints: vp.mobile ? 5 : 1 });
};
const save = (name, base64) => { fs.writeFileSync(path.join(OUT, name), Buffer.from(base64, "base64")); return name; };
/** Page expression: the page box of the union of `selectors` (page px). */
const UNION_BOX = (selectors) => `(() => { const rs = ${JSON.stringify(selectors)}.map((s) => document.querySelector(s)).filter(Boolean).map((el) => el.getBoundingClientRect()); if (!rs.length) return null;
  const left = Math.min(...rs.map((r) => r.left)), top = Math.min(...rs.map((r) => r.top)), right = Math.max(...rs.map((r) => r.right)), bottom = Math.max(...rs.map((r) => r.bottom));
  return { x: left + scrollX, y: top + scrollY, width: right - left, height: bottom - top, page: document.documentElement.scrollWidth }; })()`;
const unionBox = (selectors) => evalJs(UNION_BOX(selectors));
/** A still of one or more elements (their union), the page laid out page-tall so nothing scrolls under the sticky header. */
async function still(vp, selectors, name, pad = 8) {
  const data = await styledCapture(name, async () => {
    const pageHeight = await evalJs("document.documentElement.scrollHeight");
    await setViewport(vp, Math.max(vp.height, pageHeight));
    await evalJs("(scrollTo(0, 0), true)");
    await painted();
    const box = await unionBox(selectors);
    if (!box) return null;
    const x = Math.max(0, box.x - pad);
    const { result } = await send("Page.captureScreenshot", { format: "png", clip: { x, y: Math.max(0, box.y - pad), width: Math.min(box.width + pad * 2, box.page - x), height: box.height + pad * 2, scale: 1 }, captureBeyondViewport: true });
    return result.data;
  });
  await setViewport(vp);
  await painted();
  if (data === null) {
    check(false, "screenshot target exists", `${name}: ${selectors.join(", ")}`);
    return null;
  }
  return save(name, data);
}
/** The window exactly as it is: fixed controls where the reader sees them. */
async function windowShot(name) {
  const data = await styledCapture(name, async () => {
    await painted();
    const { result } = await send("Page.captureScreenshot", { format: "png" });
    return result.data;
  });
  return save(name, data);
}
/** Real pointer or touch input at an element's centre (CSS px of the window). */
async function press(vp, expr) {
  const p = await evalJs(`(() => { const el = ${expr}; if (!el) return null; el.scrollIntoView({ block: "nearest" }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  if (!p) return check(false, `input target present: ${expr}`);
  if (vp.mobile) await send("Input.synthesizeTapGesture", { x: p.x, y: p.y, duration: 50, tapCount: 1, gestureSourceType: "touch" });
  else for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: p.x, y: p.y, button: "left", clickCount: 1 });
  return true;
}
const q = (value) => JSON.stringify(value);

// ── reading the Tactical cards ──
/** A step row's own text (the visible step, without the screen-reader prefix and status words). */
const STEP_TEXT = "(li) => [...(li.querySelector('span.min-w-0')?.childNodes ?? [])].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('')";
const READ_TACTICAL = `(() => {
  const stepText = ${STEP_TEXT};
  const sections = [...document.querySelectorAll('[data-tactical-live]')].map((s) => ({
    run: s.dataset.tacticalLive, role: s.dataset.role, open: s.dataset.open,
    card: s.closest('[data-tactical-card]')?.dataset.tacticalCard ?? null, lane: s.closest('[data-lane]')?.dataset.lane ?? null,
    label: s.getAttribute('aria-label'), badge: s.firstElementChild?.firstElementChild?.textContent.trim() ?? null,
    line: s.querySelector('[data-run-model] > [aria-hidden="true"]')?.textContent ?? null,
    modelSource: s.querySelector('[data-model-source]')?.dataset.modelSource ?? null, effortSource: s.querySelector('[data-effort-source]')?.dataset.effortSource ?? null,
    description: s.querySelector('[data-run-model]')?.getAttribute('title') ?? null,
    steps: [...s.querySelectorAll('li[data-step-status]')].map((li) => ({ status: li.dataset.stepStatus, kind: li.dataset.stepKind, text: stepText(li) })),
    toggle: s.querySelector('button[aria-expanded]')?.innerText.trim() ?? null,
    notes: [...s.querySelectorAll(':scope > p')].map((p) => p.innerText.trim()),
    markup: s.querySelectorAll('li b, li strong, li a, li img').length,
    box: window.__qa.rect(s),
  }));
  const cards = Object.fromEntries([...document.querySelectorAll('[data-tactical-card]')].map((c) => { const a = c.querySelector('a');
    return [c.dataset.tacticalCard, { row: a?.innerText.replace(/\\s+/g, ' ').trim() ?? null, href: a?.getAttribute('href') ?? null, live: c.querySelectorAll('[data-tactical-live]').length }]; }));
  return { sections, cards, panel: window.__qa.rect(document.querySelector('#station-taskboard')), ops: window.__qa.rect(document.querySelector('#station-dispatch')),
    pageOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth, viewport: innerWidth };
})()`;
const sortedSteps = (runTaskId) => [...recorded.get(runTaskId).steps.values()].sort((a, b) => a.seq - b.seq);
/** What a closed section lists (lib/task-run-steps.ts restingSteps): the newest three, keeping the step still running. */
function restingOf(steps, count = 3) {
  if (steps.length <= count) return steps;
  const latest = steps.slice(steps.length - count);
  const current = [...steps].reverse().find((s) => s.status === "running") ?? steps[steps.length - 1];
  return latest.includes(current) ? latest : [current, ...latest.slice(1)];
}
const shown = (steps) => steps.map((s) => ({ status: s.status, kind: s.kind, text: s.text }));
/** Page expression: the run's section lists exactly `expected` (status, kind and text of each row, in order). */
const showsSteps = (runTaskId, expected) => `(() => { const s = document.querySelector('[data-tactical-live="${runTaskId}"]'); if (!s) return false; const stepText = ${STEP_TEXT};
  return JSON.stringify([...s.querySelectorAll('li[data-step-status]')].map((li) => ({ status: li.dataset.stepStatus, kind: li.dataset.stepKind, text: stepText(li) }))) === ${q(JSON.stringify(expected))}; })()`;
const toggleText = (runTaskId) => { const total = recorded.get(runTaskId).steps.size; return total > 3 ? `Latest 3 of ${total} steps · show all` : null; };
const LINES_RIGHT = Object.entries(MODEL_LINE).map(([id, m]) => `document.querySelector('[data-tactical-live="${id}"] [data-run-model] > [aria-hidden="true"]')?.textContent === ${q(m.text)}`).join(" && ");
const TACTICAL_READY = () => `document.querySelectorAll('[data-tactical-live]').length === ${fixture.runs.length} && ${fixture.runs.map((r) => showsSteps(r.taskId, shown(restingOf(sortedSteps(r.taskId))))).join(" && ")} && ${LINES_RIGHT}`;

function assertTactical(tag, t) {
  const by = Object.fromEntries(t.sections.map((s) => [s.run, s]));
  // One section per live run, on the card it belongs to.
  const want = {
    [TASK.worker]: { card: `flight:${TASK.worker}`, role: "worker", label: `Worker run: ${titleOf("worker")}` },
    [REVIEW]: { card: `flight:${TASK.reviewed}`, role: "review", label: `Review run: ${titleOf("reviewed")}` },
    [TASK.agy]: { card: `flight:${TASK.agy}`, role: "worker", label: `Worker run: ${titleOf("agy")}` },
    [TASK.unknown]: { card: `flight:${TASK.unknown}`, role: "worker", label: `Worker run: ${titleOf("unknown")}` },
  };
  const misplaced = Object.entries(want).filter(([id, w]) => by[id]?.card !== w.card || by[id]?.role !== w.role || by[id]?.label !== w.label || by[id]?.badge !== (w.role === "review" ? "Review" : "Worker"));
  check(t.sections.length === fixture.runs.length && misplaced.length === 0, `${tag}: each live run has its own section on its own card; the QA review's is on the reviewed task's card, labelled Review`,
    misplaced.map(([id]) => `${id}: ${JSON.stringify(by[id] ?? null)}`).join(" | ") || t.sections.map((s) => `${s.badge}@${s.card}`).join(", "));
  const prep = by[TASK.prep];
  check(prep?.lane === "prep" && prep.role === "worker" && /preparing/i.test(t.cards[prep.card]?.row ?? ""), `${tag}: the run being prepared shows its section on its row under "preparing for dispatch"`, prep ? `${prep.card}: ${t.cards[prep.card]?.row}` : "no section");
  // A task with no live run has no section, and its row says so.
  const idle = t.cards[`flight:${TASK.idle}`];
  // innerText applies the row's uppercase transform, so the words are matched without case.
  check(idle?.live === 0 && /no live run/i.test(idle.row ?? ""), `${tag}: a task with no live run has no feed (its row reads "No live run")`, idle ? `${idle.row} · ${idle.live} sections` : "no card");
  // The model line: what the run is actually using (the CLI's own report, else "unknown"), what Praxis asked for kept apart, and the sentence naming each source.
  const lineWrong = Object.entries(MODEL_LINE).filter(([id, m]) => by[id]?.line !== m.text || by[id]?.modelSource !== m.model || by[id]?.effortSource !== m.effort);
  check(lineWrong.length === 0, `${tag}: each section leads with the model and thinking level the run is using (reported, else "unknown") and keeps what Praxis asked for apart as "(requested ...)"`,
    lineWrong.map(([id]) => `${id}: "${by[id]?.line}" (${by[id]?.modelSource}/${by[id]?.effortSource})`).join(" | ") || Object.values(by).map((s) => `"${s.line}"`).join(", "));
  const sources = [
    [TASK.worker, /^Model Claude Opus 5\.5, as Claude Code itself reported it\. Thinking level unknown: no CLI reports the level it runs at\. Praxis asked for X-High at dispatch\.$/],
    [REVIEW, /^Model unknown: Codex does not report the model it runs\. Praxis asked for GPT-6\.2 Astra at dispatch, which does not confirm what runs\. Thinking level unknown: no CLI reports the level it runs at\. Praxis asked for High at dispatch\.$/],
    [TASK.agy, /^Model unknown: Antigravity does not report the model it runs\. Praxis asked for Gemini 4 Neon at dispatch, which does not confirm what runs\. .*Praxis asked for High at dispatch \(part of the model name it passed\)\.$/],
    [TASK.unknown, /^Model unknown: Codex does not report the model it runs, and Praxis recorded no request for this run\. Thinking level unknown: none was recorded/],
  ];
  const unsourced = sources.filter(([id, re]) => !re.test(by[id]?.description ?? ""));
  check(unsourced.length === 0, `${tag}: each model line's title says where its values came from`, unsourced.map(([id]) => `${id}: ${by[id]?.description}`).join(" | ") || "worker's model reported; review and agy unknown beside their requests; nothing recorded for the unknown run");
  // Steps: the latest three of each run, in the chat's order and statuses, and the count of all.
  const stepsWrong = fixture.runs.filter((r) => JSON.stringify(by[r.taskId]?.steps) !== JSON.stringify(shown(restingOf(sortedSteps(r.taskId)))) || (by[r.taskId]?.toggle ?? null) !== toggleText(r.taskId));
  check(stepsWrong.length === 0, `${tag}: each section lists its run's latest steps (three at most) and says how many of how many`, stepsWrong.map((r) => `${r.taskId}: ${JSON.stringify(by[r.taskId]?.steps)} / ${by[r.taskId]?.toggle}`).join(" | ") || fixture.runs.map((r) => by[r.taskId]?.toggle ?? `${by[r.taskId]?.steps.length} steps`).join(", "));
  check(/only the launch steps show here/.test(by[TASK.agy]?.notes.join(" ") ?? ""), `${tag}: the Antigravity section says it reports launch steps only`, by[TASK.agy]?.notes.join(" | "));
  // Plain text: markup in a step is shown as characters. The markup step is listed only while it is among its run's
  // latest three (the open list checks it after that); no section ever draws a markup element.
  const marked = t.sections.filter((s) => s.markup > 0);
  const literalDue = fixture.runs.some((r) => restingOf(sortedSteps(r.taskId)).some((x) => x.text.includes("<b>Email</b>")));
  const literal = t.sections.some((s) => s.steps.some((x) => x.text.includes("<b>Email</b>")));
  check(literal === literalDue && marked.length === 0, `${tag}: step text is plain text (a step with <b> markup shows the brackets and draws no element)`,
    `${literalDue ? (literal ? "literal <b>Email</b> shown" : "markup step due but not shown") : (literal ? "markup step shown although not among the latest three" : "markup step not among the latest three")}; ${marked.length} sections with markup elements`);
  // Fit: the sections stay inside Tactical, and the page does not scroll sideways.
  const outside = t.sections.filter((s) => s.box.left < t.panel.left - 1 || s.box.right > t.panel.right + 1);
  check(outside.length === 0 && t.pageOverflowX <= 0, `${tag}: the live sections stay inside the Tactical panel and the page does not scroll sideways`, `${outside.length} outside; overflow ${t.pageOverflowX}px at ${t.viewport}px; panel ${t.panel.width}px wide`);
}

const report = { at: new Date().toISOString(), base: BASE, praxis: "stand-in in this process; executor.steps frames shaped as Praxis executors/run-steps.ts sends them; no real dispatch", tasks: TASK, phases: {} };

// localhost:3000 must reach this check's next dev, and through it the throwaway API and the stand-in, before any page
// loads from it: the dispatch state comes back with the stand-in's own words, or the check stops here.
await navigate(`${BASE}/api/praxis/dispatch-state`);
const mappedBody = await evalJs("document.body ? document.body.innerText : ''");
if (!mappedBody.includes(dispatchState().executors.cliConcurrency.reason)) await abort(`localhost:3000 did not reach this check's next dev and stand-in; it answered: ${mappedBody.slice(0, 200)}`);
console.log(`CHECK_NOTE  ${BASE} reaches this check's next dev, the throwaway API and the stand-in`);
report.origin = { base: BASE, devServer: `127.0.0.1:${devPort}`, api: API, proof: "GET /api/praxis/dispatch-state through localhost:3000 returned the stand-in's fixture state" };

// ── 1. Tactical on the desktop: the sections, the feed updating, the open list, and no strip ──
await setViewport(DESKTOP);
await navigate(`${BASE}/`);
let ready = await until(TACTICAL_READY());
await evalJs("document.fonts.ready.then(() => true)");
await painted();
// What the stylesheet probe sees on the first page (window.__qa.css()), for the report.
const firstPageCss = await evalJs("window.__qa.css()");
note(`stylesheet probe on the home page: ${firstPageCss.links} stylesheet links, ${firstPageCss.styles} style elements, body background ${firstPageCss.background}, applied ${firstPageCss.applied}`);
let tactical = await styledRead("desktop Tactical", READ_TACTICAL);
check(ready, "desktop: Tactical shows every live run's section with its steps and model line", `${tactical.sections.length} sections`);
assertTactical("desktop", tactical);
check(tactical.panel && tactical.ops && tactical.panel.right <= tactical.ops.left + 1 && Math.abs(tactical.panel.top - tactical.ops.top) <= 2, "desktop: Tactical still sits beside Ops (left of it, same top)", `Tactical ${JSON.stringify(tactical.panel)}, Ops ${JSON.stringify(tactical.ops)}`);
report.phases.desktopTactical = tactical;
await still(DESKTOP, ["#station-taskboard"], "desktop-tactical-live-cards.png");
await still(DESKTOP, ["#station-taskboard", "#station-dispatch"], "desktop-tactical-beside-ops.png");
await still(DESKTOP, [`[data-tactical-card="flight:${TASK.worker}"]`], "desktop-worker-card.png");
await still(DESKTOP, [`[data-tactical-card="flight:${TASK.reviewed}"]`], "desktop-reviewed-card-with-review-feed.png");

// The feed updating: each frame is sent once the page has painted the one before it; the in-progress lane is
// captured after every frame, at one fixed clip, so the stills line up.
const SEQUENCE = [
  { run: TASK.worker, changed: [{ id: "w6", status: "done" }, step("w7", 7, "tool", "Edit intake-validation.ts", "running")] },
  { run: REVIEW, changed: [{ id: "r4", status: "done" }, step("r5", 5, "reasoning", "The diff numbers slots once per local day; checking the reset at midnight", "done")] },
  { run: TASK.worker, changed: [{ id: "w7", status: "done" }, step("w8", 8, "reasoning", "An empty address passed the old pattern; tighten it and keep the error copy", "done")] },
  { run: TASK.worker, changed: [step("w9", 9, "tool", "Run npm test", "running")] },
  { run: TASK.worker, changed: [{ id: "w9", status: "failed" }] },
  // Praxis redacts before anything leaves; the card shows the marker as it came.
  { run: TASK.worker, changed: [step("w10", 10, "reasoning", "The new pattern rejected plus-addressing; the fixture's API key ([redacted]) plays no part", "done")] },
  { run: TASK.worker, changed: [step("w11", 11, "tool", "Edit intake-validation.ts", "running")] },
  { run: REVIEW, changed: [step("r6", 6, "tool", "Run npm test", "running")] },
  { run: TASK.worker, changed: [{ id: "w11", status: "done" }, step("w12", 12, "tool", "Run npm test", "running")] },
  { run: TASK.worker, changed: [{ id: "w12", status: "done" }] },
];
const readsBefore = { page: traffic.runStepReads, praxis: served["/api/dispatch/run-steps"] ?? 0 };
const pageHeight = await styledRead("desktop page height", "document.documentElement.scrollHeight");
await setViewport(DESKTOP, Math.max(DESKTOP.height, pageHeight));
await evalJs("(scrollTo(0, 0), true)");
await painted();
// The lane's own box (the ring's SVG circle for the lane carries data-lane too).
const laneBox = await styledRead("desktop feed lane box", UNION_BOX(['div[data-lane="flight"]']));
// Room below the lane for it to grow by a row as steps wrap; the clip is fixed for the whole sequence.
const clip = { x: Math.max(0, laneBox.x - 8), y: Math.max(0, laneBox.y - 8), width: laneBox.width + 16, height: laneBox.height + 64, scale: 1 };
const feedFrames = [];
const captureLane = async () => {
  feedFrames.push(await styledCapture(`desktop feed state ${feedFrames.length + 1}`, async () => {
    await painted();
    const { result } = await send("Page.captureScreenshot", { format: "png", clip, captureBeyondViewport: true });
    return result.data;
  }));
};
await captureLane();
for (const [i, frame] of SEQUENCE.entries()) {
  stepFrame(frame.run, frame.changed);
  const want = shown(restingOf(sortedSteps(frame.run)));
  const ok = await until(`${showsSteps(frame.run, want)} && (document.querySelector('[data-tactical-live="${frame.run}"] button[aria-expanded]')?.innerText.trim() ?? null) === ${q(toggleText(frame.run))}`, 20_000);
  check(ok, `desktop: frame ${i + 1} reaches its card (${frame.run === REVIEW ? "review" : "worker"} run): ${toggleText(frame.run) ?? "all steps"}`, want.map((s) => `${s.status}:${s.text}`).join(" | "));
  await captureLane();
}
await setViewport(DESKTOP);
await painted();
const readsAfter = { page: traffic.runStepReads, praxis: served["/api/dispatch/run-steps"] ?? 0 };
report.phases.feedSequence = { frames: SEQUENCE.length, stills: feedFrames.length, clip, readsBefore, readsAfter, traffic: { ...traffic, runStepPolls: traffic.runStepPolls.length } };
check(readsAfter.page === readsBefore.page && readsBefore.page >= 1 && readsBefore.page <= 2 && readsAfter.praxis === readsAfter.page,
  "desktop: the cards read the run-steps snapshot once on load and never again while frames arrive (no per-card polling)", `page reads ${readsBefore.page} -> ${readsAfter.page} for ${fixture.runs.length} live sections and ${SEQUENCE.length} frames; stand-in served ${readsAfter.praxis}`);
check(traffic.sockets === 1 && traffic.eventSources <= 1, "desktop: the page holds one socket (and at most one SSE fallback), however many cards are live", `sockets ${traffic.sockets}, EventSource ${traffic.eventSources}`);

/** Write the stills as a sequence: a contact sheet and an MP4 at one state per second (states, not wall-clock time). */
function writeSequence(name, frames, columns = 4) {
  const dir = fs.mkdtempSync(path.join(tmp, `${name}-`));
  frames.forEach((data, i) => fs.writeFileSync(path.join(dir, `${String(i + 1).padStart(4, "0")}.png`), Buffer.from(data, "base64")));
  const out = { states: frames.length, sheet: null, recording: null, folder: null };
  if (!FFMPEG) {
    const kept = path.join(OUT, `${name}-frames`);
    fs.mkdirSync(kept, { recursive: true });
    for (const file of fs.readdirSync(dir)) fs.copyFileSync(path.join(dir, file), path.join(kept, file));
    note(`${name}: no ffmpeg, the stills are the evidence`);
    out.folder = `${name}-frames`;
    return out;
  }
  const input = path.join(dir, "%04d.png");
  const rows = Math.ceil(frames.length / columns);
  const tile = spawnSync(FFMPEG, ["-y", "-loglevel", "error", "-i", input, "-vf", `scale=480:-1,tile=${columns}x${rows}:padding=6:color=0x0f172a`, "-frames:v", "1", "-update", "1", path.join(OUT, `${name}-contact-sheet.png`)], { encoding: "utf8" });
  if (tile.status === 0) out.sheet = `${name}-contact-sheet.png`; else note(`${name}: contact sheet failed: ${tile.stderr.trim().split("\n").pop()}`);
  const video = spawnSync(FFMPEG, ["-y", "-loglevel", "error", "-framerate", "1", "-i", input, "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20", path.join(OUT, `${name}.mp4`)], { encoding: "utf8" });
  if (video.status === 0) out.recording = `${name}.mp4`; else note(`${name}: recording failed: ${video.stderr.trim().split("\n").pop()}`);
  return out;
}
report.phases.feedSequence.files = writeSequence("desktop-feed-updating", feedFrames);

// Opened: every step, in a scroll box that follows the newest, with the source sentence shown.
const workerTotal = recorded.get(TASK.worker).steps.size;
await press(DESKTOP, `document.querySelector('[data-tactical-live="${TASK.worker}"] button[aria-expanded]')`);
const opened = await until(`document.querySelector('[data-tactical-live="${TASK.worker}"]')?.dataset.open === 'true' && document.querySelectorAll('[data-tactical-live="${TASK.worker}"] [role="group"] li[data-step-status]').length === ${workerTotal}`, 10_000);
await painted();
/** Page expression: the open list of a run's section shows the markup step's brackets as text and draws no markup element. */
const OPEN_PLAIN = (runTaskId) => `(() => { const box = document.querySelector('[data-tactical-live="${runTaskId}"] [role="group"]'); const stepText = ${STEP_TEXT};
  return box ? { literal: [...box.querySelectorAll('li[data-step-status]')].some((li) => stepText(li).includes('<b>Email</b>')), markup: box.querySelectorAll('li b, li strong, li a, li img').length } : null; })()`;
const openState = await styledRead("desktop open section", `(() => { const s = document.querySelector('[data-tactical-live="${TASK.worker}"]'); const box = s.querySelector('[role="group"]');
  return { toggle: s.querySelector('button[aria-expanded]')?.innerText.trim(), expanded: s.querySelector('button[aria-expanded]')?.getAttribute('aria-expanded'), group: box?.getAttribute('aria-label'),
    sentence: [...s.querySelectorAll(':scope > p')].map((p) => p.innerText.trim()).join(' '), followsNewest: box ? box.scrollTop + box.clientHeight >= box.scrollHeight - 8 : null, rows: box?.querySelectorAll('li[data-step-status]').length ?? 0, plain: ${OPEN_PLAIN(TASK.worker)} }; })()`);
check(opened && openState.toggle === `${workerTotal} steps · show the latest 3` && openState.expanded === "true" && openState.group === `All ${workerTotal} steps, scrollable` && /as Claude Code itself reported it/.test(openState.sentence) && openState.followsNewest,
  "desktop: opening a section lists every step in a scroll box that follows the newest, with the model sources in words", openState);
check(openState.plain?.literal === true && openState.plain.markup === 0, "desktop: in the open list the markup step shows its brackets as text and draws no element", openState.plain);
await still(DESKTOP, [`[data-tactical-card="flight:${TASK.worker}"]`], "desktop-worker-card-open.png");
await press(DESKTOP, `document.querySelector('[data-tactical-live="${TASK.worker}"] button[aria-expanded]')`);
check(await until(`document.querySelector('[data-tactical-live="${TASK.worker}"]')?.dataset.open === 'false'`, 10_000), "desktop: the section closes again to its latest steps");

// Reduced motion: a running step's spinner turns only for people who allow motion.
const ANIMATED = (scope) => `[...document.querySelectorAll(${q(`${scope} *`)})].filter((el) => getComputedStyle(el).animationName !== 'none').map((el) => window.__qa.describe(el))`;
const animatedSteps = await styledRead("desktop spinners", ANIMATED("[data-tactical-live]"));
await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
await painted();
// Bare HTML animates nothing, so this read would pass without the stylesheet: it is made with it applied.
const animatedReduced = await styledRead("desktop spinners with reduced motion", ANIMATED("[data-tactical-live]"));
await send("Emulation.setEmulatedMedia", { features: [] });
check(animatedSteps.length > 0 && animatedReduced.length === 0, "desktop: running steps' spinners turn when motion is allowed and stand still when reduced motion is asked for",
  `${animatedSteps.length} animated with motion allowed; ${animatedReduced.length} with reduced motion${animatedReduced.length ? `: ${animatedReduced.join(", ")}` : ""}`);

/** Real key input to the focused element; it bubbles to the window, where the dashboard's dialogs listen. */
async function key(name, code, keyCode) {
  for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: name, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
}
const LOG_DIALOG = `document.querySelector('[role="dialog"][aria-label="Event log"]')`;
const LOG_ROWS = `[...document.querySelectorAll('[role="dialog"][aria-label="Event log"] li[data-event-type]')]`;
async function openLog(vp) {
  await press(vp, `document.querySelector('[data-status-dock] [aria-label="Open full event log"]')`);
  return until(`Boolean(${LOG_DIALOG})`, 10_000);
}
async function closeLog() {
  await key("Escape", "Escape", 27);
  return until(`!${LOG_DIALOG}`, 10_000);
}
/** A crop of the window around one element as the reader sees it (fixed controls stay where they are). */
async function elementShot(selector, name, pad = 8) {
  const data = await styledCapture(name, async () => {
    await painted();
    const r = await evalJs(`(() => { const el = document.querySelector(${q(selector)}); if (!el) return null; const b = el.getBoundingClientRect();
      return { x: b.left + scrollX, y: b.top + scrollY, width: b.width, height: b.height, sx: scrollX, sy: scrollY, w: innerWidth, h: innerHeight }; })()`);
    if (!r) return null;
    const x = Math.max(r.sx, r.x - pad), y = Math.max(r.sy, r.y - pad);
    const { result } = await send("Page.captureScreenshot", { format: "png", clip: { x, y, width: Math.min(r.width + pad * 2, r.sx + r.w - x), height: Math.min(r.height + pad * 2, r.sy + r.h - y), scale: 1 } });
    return result.data;
  });
  if (data === null) return check(false, "screenshot target exists", `${name}: ${selector}`);
  return save(name, data);
}
let probes = 0;
/**
 * No strip on this page: no fixed element spans the foot of the window, and an event that reached the page (it is
 * in the event log) shows in no fixed element; on a page that does not list events itself, nowhere at all.
 */
async function noStrip(tag, vp, shot, { pageListsEvents = false } = {}) {
  probes += 1;
  const id = `fixture-probe-${probes}`;
  const text = `Strip probe ${probes} (${tag}): this event shows only in the event log`;
  emit("task.created", { taskId: id, task: { id, title: text } });
  const opened = await openLog(vp);
  const logged = opened && await until(`${LOG_ROWS}.some((li) => li.textContent.includes(${q(text)}))`, 20_000);
  const closed = await closeLog();
  await painted();
  // Bare HTML has no fixed element at all, so this read would pass without the stylesheet: it is made with it applied.
  const state = await styledRead(`${tag} strip`, `({ strips: window.__qa.bottomStrips(),
    inFixed: [...document.querySelectorAll('body *')].filter((el) => getComputedStyle(el).position === 'fixed' && el.textContent.includes(${q(text)})).map((el) => window.__qa.describe(el)),
    onPage: document.body.innerText.includes(${q(text)}), dock: window.__qa.rect(window.__qa.dock()), innerWidth, innerHeight })`);
  check(logged && closed && state.strips.length === 0 && state.inFixed.length === 0 && (pageListsEvents || !state.onPage),
    `${tag}: no strip runs along the bottom; an event that reached the page is in the event log${pageListsEvents ? " and in no fixed element" : " and nowhere else on the page"}`, { logged, closed, ...state });
  if (shot) await windowShot(shot);
  return state;
}
report.phases.noStrip = { "desktop home": await noStrip("desktop home", DESKTOP, "desktop-home-no-strip.png") };

// ── 2. The phone: the same cards stacked, updating, opened by touch, and no strip ──
await setViewport(PHONE);
await navigate(`${BASE}/`);
ready = await until(TACTICAL_READY());
await evalJs("document.fonts.ready.then(() => true)");
await painted();
tactical = await styledRead("phone Tactical", READ_TACTICAL);
check(ready, "phone: Tactical shows every live run's section with its steps and model line", `${tactical.sections.length} sections`);
assertTactical("phone", tactical);
const stacked = tactical.panel && tactical.ops && (tactical.ops.top >= tactical.panel.bottom - 1 || tactical.panel.top >= tactical.ops.bottom - 1);
check(stacked && tactical.panel.width >= PHONE.width - 48, "phone: Tactical and Ops stack, Tactical close to the full width", `Tactical ${JSON.stringify(tactical.panel)}, Ops ${JSON.stringify(tactical.ops)}`);
const phoneToggles = await styledRead("phone show-all controls", `[...document.querySelectorAll('[data-tactical-live] button[aria-expanded]')].map((b) => Math.round(b.getBoundingClientRect().height))`);
check(phoneToggles.length > 0 && phoneToggles.every((h) => h >= 44), "phone: each section's show-all control is a 44 px tap target", phoneToggles);
report.phases.phoneTactical = tactical;
await still(PHONE, ["#station-taskboard"], "phone-tactical-live-cards.png");
await still(PHONE, [`[data-tactical-card="flight:${TASK.worker}"]`], "phone-worker-card.png");
await still(PHONE, [`[data-tactical-card="flight:${TASK.reviewed}"]`], "phone-reviewed-card-with-review-feed.png");
const PHONE_FRAMES = [
  { run: TASK.worker, changed: [step("w13", 13, "reasoning", "All tests pass; writing the summary for the review", "done")] },
  { run: REVIEW, changed: [{ id: "r6", status: "done" }, step("r7", 7, "tool", "Read schedule-slots.ts", "running")] },
];
for (const [i, frame] of PHONE_FRAMES.entries()) {
  stepFrame(frame.run, frame.changed);
  const want = shown(restingOf(sortedSteps(frame.run)));
  const ok = await until(`${showsSteps(frame.run, want)} && (document.querySelector('[data-tactical-live="${frame.run}"] button[aria-expanded]')?.innerText.trim() ?? null) === ${q(toggleText(frame.run))}`, 20_000);
  check(ok, `phone: frame ${i + 1} reaches its card (${frame.run === REVIEW ? "review" : "worker"} run): ${toggleText(frame.run)}`, want.map((s) => `${s.status}:${s.text}`).join(" | "));
}
await still(PHONE, [`[data-tactical-card="flight:${TASK.worker}"]`, `[data-tactical-card="flight:${TASK.reviewed}"]`], "phone-cards-after-frames.png");
const phoneTotal = recorded.get(TASK.worker).steps.size;
await press(PHONE, `document.querySelector('[data-tactical-live="${TASK.worker}"] button[aria-expanded]')`);
const phoneOpened = await until(`document.querySelector('[data-tactical-live="${TASK.worker}"]')?.dataset.open === 'true' && document.querySelectorAll('[data-tactical-live="${TASK.worker}"] [role="group"] li[data-step-status]').length === ${phoneTotal}`, 10_000);
await painted();
const phoneOpen = await styledRead("phone open section", `(() => { const box = document.querySelector('[data-tactical-live="${TASK.worker}"] [role="group"]'); const r = box?.getBoundingClientRect();
  return box ? { rows: box.querySelectorAll('li[data-step-status]').length, left: Math.round(r.left), right: Math.round(r.right), height: Math.round(r.height), scrolls: box.scrollHeight > box.clientHeight,
    followsNewest: box.scrollTop + box.clientHeight >= box.scrollHeight - 8, overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth, plain: ${OPEN_PLAIN(TASK.worker)} } : null; })()`);
check(phoneOpened && phoneOpen && phoneOpen.left >= 0 && phoneOpen.right <= PHONE.width && phoneOpen.overflowX <= 0 && phoneOpen.followsNewest,
  "phone: a tap opens every step in a scroll box inside the window that follows the newest", phoneOpen);
check(phoneOpen?.plain?.literal === true && phoneOpen.plain.markup === 0, "phone: in the open list the markup step shows its brackets as text and draws no element", phoneOpen?.plain);
await still(PHONE, [`[data-tactical-card="flight:${TASK.worker}"]`], "phone-worker-card-open.png");
await press(PHONE, `document.querySelector('[data-tactical-live="${TASK.worker}"] button[aria-expanded]')`);
check(await until(`document.querySelector('[data-tactical-live="${TASK.worker}"]')?.dataset.open === 'false'`, 10_000), "phone: a second tap closes it to the latest steps");
report.phases.noStrip["phone home"] = await noStrip("phone home", PHONE, "phone-home-no-strip.png");

// ── 3. The Activity page on the desktop: no strip, and the dock's alerts, event log and display size control ──
const READ_DOCK = `(() => { const d = window.__qa.dock(); if (!d) return null; const t = (el) => (el ? el.textContent.replace(/\\s+/g, ' ').trim() : null); const chip = d.querySelector('[data-status-alert]');
  return { alert: d.dataset.alert, connection: t(d.querySelector('[data-status-connection]')), label: t(chip), text: d.querySelector('[data-status-alert-text]')?.textContent ?? null,
    links: [...d.querySelectorAll('a')].map((a) => ({ text: t(a), href: a.getAttribute('href') })), chipClass: chip?.className ?? '', chipAnimation: chip ? getComputedStyle(chip).animationName : null,
    log: Boolean(d.querySelector('[aria-label="Open full event log"]')), size: Boolean(d.querySelector('[aria-label="Text and display size"]')), box: window.__qa.rect(d), innerWidth, innerHeight }; })()`;
/** The dock as READ_DOCK reads it, with the stylesheet applied (its box and the chip's animation are layout reads). */
const readDock = (tag) => styledRead(`${tag} dock`, READ_DOCK);
const LIVE = `document.querySelector('[data-status-dock] [data-status-connection]')?.textContent.trim() === 'Live'`;
await setViewport(DESKTOP);
await navigate(`${BASE}/activity`);
const activityLive = await until(LIVE, 30_000);
let dock = await readDock("desktop activity");
check(activityLive && dock?.alert === "none" && dock.log && dock.size, "desktop activity: the status dock is on the Activity page: Live, no alert, the event log and the display size control", dock);
report.phases.noStrip["desktop activity"] = await noStrip("desktop activity", DESKTOP, "desktop-activity-no-strip.png", { pageListsEvents: true });

// An ordinary request, as ask_robert files one: the inbox holds it and Praxis announces it.
fixture.hitl = [ASK];
emit("hitl.created", { request: ASK });
const askText = "live-feed-check: Answer the fixture question below.";
const amber = await until(`document.querySelector('[data-status-dock]')?.dataset.alert === 'amber' && document.querySelector('[data-status-alert-text]')?.textContent === ${q(askText)}`, 20_000);
dock = await readDock("desktop input needed");
check(amber && dock.label === "input needed" && dock.links.some((l) => l.href === `/inbox#${ASK.id}` && l.text === "Answer in Inbox →"),
  "desktop activity: a pending request turns the dock amber, says input needed, names the ask and links to it in the Inbox", dock);
report.phases.dockInputNeeded = dock;
await windowShot("desktop-activity-dock-input-needed.png");
await elementShot("[data-status-dock]", "desktop-dock-input-needed.png");

// A task failure: red for ten minutes, the task one tap away, and the request it outranks still linked.
const failError = "Build broke in the fixture";
emit("task.failed", { taskId: TASK.idle, error: failError });
const red = await until(`document.querySelector('[data-status-dock]')?.dataset.alert === 'red'`, 20_000);
dock = await readDock("desktop recent failure");
check(red && dock.label === "recent failure" && dock.text === `task ${TASK.idle} FAILED: ${failError}`
  && dock.links.some((l) => l.href === `/task/${TASK.idle}` && l.text === "Review current task status →") && dock.links.some((l) => l.href === `/inbox#${ASK.id}` && l.text === "Review pending input →"),
  "desktop activity: a task failure turns the dock red with a link to the task, and keeps the request it outranks one tap away", dock);
check(/motion-safe:animate-pulse/.test(dock.chipClass) && dock.chipAnimation !== "none", "desktop activity: the red chip pulses when motion is allowed", dock.chipAnimation);
await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
await painted();
// Bare HTML animates nothing, so this read would pass without the stylesheet: it is made with it applied.
const reducedChip = await styledRead("desktop red chip with reduced motion", `getComputedStyle(document.querySelector('[data-status-alert]')).animationName`);
await send("Emulation.setEmulatedMedia", { features: [] });
check(reducedChip === "none", "desktop activity: with reduced motion asked for, the red chip does not pulse", reducedChip);
report.phases.dockFailure = dock;
await windowShot("desktop-activity-dock-recent-failure.png");
await elementShot("[data-status-dock]", "desktop-dock-recent-failure.png");

// The event log: every event the page holds, newest first, each linked; an event with no task links somewhere too.
emit("council.update", { council: { sessionId: "fixture-council", topic: "Fixture plan", phase: "deliberation", seats: [], convenedAt: Date.now(), thesisCount: 0 } });
emit("something.new", {});
const logOpened = await openLog(DESKTOP);
const logFilled = logOpened && await until(`${LOG_ROWS}.some((li) => li.dataset.eventType === 'something.new')`, 20_000);
const rows = await evalJs(`${LOG_ROWS}.map((li) => ({ type: li.dataset.eventType, text: li.querySelector('a')?.textContent.replace(/\\s+/g, ' ').trim() ?? null, href: li.querySelector('a')?.getAttribute('href') ?? null }))`);
const subtitle = await evalJs(`${LOG_DIALOG}?.textContent.match(/(\\d+) events? in the live buffer, which keeps the latest (\\d+)/)?.slice(1, 3) ?? null`);
const wantRows = [
  { type: "something.new", text: "something.new", href: "/activity" },
  { type: "council.update", text: "council deliberation: Fixture plan", href: "/council?session=fixture-council" },
  { type: "task.failed", text: `task ${TASK.idle} FAILED: ${failError}`, href: `/task/${TASK.idle}` },
];
check(logFilled && JSON.stringify(rows.slice(0, 3)) === JSON.stringify(wantRows) && rows.some((r) => r.type === "hitl.created" && r.href === `/inbox#${ASK.id}`)
  && rows.some((r) => r.type === "task.created") && rows.every((r) => r.href), "desktop activity: the event log lists the page's events newest first, each linked (a council event to its session, an unknown type to the Activity page)", rows);
check(subtitle && Number(subtitle[0]) === rows.length, "desktop activity: the log says how many events it holds and how many the buffer keeps", subtitle);
report.phases.eventLog = { rows, subtitle };
await windowShot("desktop-event-log.png");
check(await closeLog(), "desktop activity: Escape closes the event log");

// The display size control, from the dock: it opens, changes the size, and resets.
await press(DESKTOP, `document.querySelector('[data-status-dock] [aria-label="Text and display size"]')`);
const SIZE_DIALOG = `document.querySelector('[role="dialog"][aria-label="Text & display size"]')`;
const sizeOpen = await until(`Boolean(${SIZE_DIALOG})`, 10_000);
const sizeControls = await evalJs(`[...(${SIZE_DIALOG}?.querySelectorAll('button, input') ?? [])].map((el) => el.getAttribute('aria-label') || el.textContent.replace(/\\s+/g, ' ').trim())`);
check(sizeOpen && ["Smaller dashboard text", "Larger dashboard text", "Reset display size"].every((label) => sizeControls.includes(label)), "desktop activity: the display size control opens its dialog from the dock", sizeControls);
await windowShot("desktop-display-size-dialog.png");
await press(DESKTOP, `${SIZE_DIALOG}?.querySelector('[aria-label="Larger dashboard text"]')`);
const larger = await until(`document.querySelector('[data-status-dock] [aria-label="Text and display size"]')?.textContent.trim() === '105%' && parseFloat(getComputedStyle(document.body).zoom) === 1.05`, 10_000);
await press(DESKTOP, `${SIZE_DIALOG}?.querySelector('[aria-label="Reset display size"]')`);
const reset = await until(`document.querySelector('[data-status-dock] [aria-label="Text and display size"]')?.textContent.trim() === '100%' && parseFloat(getComputedStyle(document.body).zoom) === 1`, 10_000);
check(larger && reset, "desktop activity: the control still sets the display size (105%, then back to 100%)", { larger, reset });
await key("Escape", "Escape", 27);
check(await until(`!${SIZE_DIALOG}`, 10_000), "desktop activity: Escape closes the display size dialog");

// ── 4. The Activity page on the phone: the dock's alerts by touch, and no strip ──
await setViewport(PHONE);
await navigate(`${BASE}/activity`);
// The inbox still holds the request, so the dock is amber as soon as it has read it.
const phoneAmber = await until(`${LIVE} && document.querySelector('[data-status-dock]')?.dataset.alert === 'amber'`, 30_000);
emit("task.failed", { taskId: TASK.idle, error: failError });
const phoneRed = await until(`document.querySelector('[data-status-dock]')?.dataset.alert === 'red'`, 20_000);
dock = await readDock("phone recent failure");
check(phoneAmber && phoneRed && dock.box.left >= 0 && dock.box.right <= PHONE.width && dock.box.bottom <= PHONE.height,
  "phone activity: the dock shows the request, then the failure, inside the window", dock);
const phoneTargets = await styledRead("phone dock targets", `[...window.__qa.dock().querySelectorAll('a, button')].map((el) => ({ label: el.getAttribute('aria-label') || el.textContent.replace(/\\s+/g, ' ').trim(), height: Math.round(el.getBoundingClientRect().height) }))`);
check(phoneTargets.length >= 4 && phoneTargets.every((t) => t.height >= 44), "phone activity: every link and button on the dock is a 44 px tap target", phoneTargets);
report.phases.phoneDock = { dock, targets: phoneTargets };
await windowShot("phone-activity-dock-recent-failure.png");
const phoneLog = await openLog(PHONE);
check(phoneLog && await until(`${LOG_ROWS}.some((li) => li.dataset.eventType === 'task.failed')`, 10_000), "phone activity: a tap opens the event log, which lists the failure");
await windowShot("phone-event-log.png");
check(await closeLog(), "phone activity: Escape closes the event log");
report.phases.noStrip["phone activity"] = await noStrip("phone activity", PHONE, "phone-activity-no-strip.png", { pageListsEvents: true });

// ── 5. The floating controls together: status dock, mini player, voice dock and the feedback launcher ──
const LAYOUT_SIGNATURE = `JSON.stringify([...['--nexus-floating-bottom', '--nexus-audio-bottom', '--nexus-audio-right', '--nexus-voice-bottom', '--nexus-voice-right', '--nexus-status-right', '--nexus-status-top']
  .map((name) => document.documentElement.style.getPropertyValue(name)), ...[window.__qa.dock(), window.__qa.audioPlayer(), window.__qa.voice(), window.__qa.launcher(), window.__qa.displays()].map((el) => JSON.stringify(window.__qa.rect(el)))])`;
/** The planner re-plans on resize and mutation: wait until its variables and the controls' boxes hold across two paints. */
async function settleLayout(frames = 120) {
  let last = null;
  for (let i = 0; i < frames; i += 1) {
    await painted();
    const signature = await evalJs(LAYOUT_SIGNATURE);
    if (signature === last) return true;
    last = signature;
  }
  return false;
}
/** Every link and button of every floating control is on top at its own points, at the top and at the foot of the page,
 *  no control leaves the window, and the page's last content scrolls clear above them. */
const FLOATING_STATE = `(() => {
  const qa = window.__qa;
  // The Displays button is there only in a display shell, so it is never listed as missing.
  const controls = { "status dock": qa.dock(), "audio player": qa.audioPlayer(), "voice dock": qa.voice(), "feedback launcher": qa.launcher(), ...(qa.displays() ? { "displays button": qa.displays() } : {}) };
  const hits = () => {
    const out = [];
    for (const [name, el] of Object.entries(controls)) {
      if (!el) continue;
      const items = name === "feedback launcher" || name === "displays button" ? [el] : [...el.querySelectorAll("a[href], button")].filter((x) => x.getClientRects().length && getComputedStyle(x).visibility !== "hidden");
      for (const x of items) out.push({ control: name, label: x.getAttribute("aria-label") || x.textContent.replace(/\\s+/g, " ").trim(), ...qa.hit(x) });
    }
    return out;
  };
  scrollTo(0, 0);
  const atTop = hits();
  scrollTo(0, document.documentElement.scrollHeight);
  const atFoot = hits();
  const boxes = Object.fromEntries(Object.entries(controls).map(([name, el]) => [name, qa.rect(el)]));
  const outside = Object.entries(boxes).filter(([, r]) => r && (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight)).map(([name]) => name);
  const wrap = [...document.querySelectorAll("div")].find((d) => d.style.paddingBottom.includes("--nexus-floating-bottom"));
  const contentBottom = wrap ? wrap.getBoundingClientRect().bottom - parseFloat(getComputedStyle(wrap).paddingBottom) : null;
  const highest = Math.min(...Object.values(boxes).filter(Boolean).map((r) => r.top));
  scrollTo(0, 0);
  return { boxes, overlaps: qa.overlaps(), outside, missing: Object.entries(controls).filter(([, el]) => !el).map(([name]) => name),
    misses: [...atTop, ...atFoot].filter((h) => !h.ok).map((h) => ({ control: h.control, label: h.label, misses: h.misses })), targets: atTop.length,
    contentBottom: contentBottom === null ? null : Math.round(contentBottom), highestControlTop: Math.round(highest), innerWidth, innerHeight };
})()`;
/** What a display shell sets before the page runs (the Windows desktop shell: desktop/src-tauri/src/presentation_wire.rs).
 *  Platform "android" looks for displays only when the button is tapped (it never is here), so the button renders with
 *  no native bridge behind it; "windows" would start looking through nexus-shell:// as the page mounts. */
const DISPLAY_SHELL = "window.__NEXUS_DISPLAYS__ = { version: 1, platform: 'android' };";
report.phases.floating = {};
for (const vp of [DESKTOP, PHONE]) {
  for (const [route, page, shell] of [["/", "home", false], ["/activity", "activity", false], ["/", "home", true]]) {
    const tag = `${vp.name} ${page}${shell ? " in the display shell" : ""}`;
    await setViewport(vp);
    const shellScript = shell ? (await send("Page.addScriptToEvaluateOnNewDocument", { source: DISPLAY_SHELL })).result.identifier : null;
    await navigate(`${BASE}${route}`);
    if (shellScript) await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: shellScript });
    const base = await until(`${LIVE} && Boolean(window.__qa.voice() && document.querySelector('main'))${shell ? " && Boolean(window.__qa.displays())" : ""}`, 30_000);
    await evalJs("window.__qa.mountLauncher()");
    const played = await evalJs("window.__qa.playAudio()");
    const onScreen = await until("Boolean(window.__qa.audioPlayer() && window.__qa.launcher())", 20_000);
    // On the Activity page the dock is at its widest: red, with the request it outranks.
    if (page === "activity") {
      emit("task.failed", { taskId: TASK.idle, error: failError });
      check(await until(`document.querySelector('[data-status-dock]')?.dataset.alert === 'red'`, 20_000), `${tag}: the dock is red, with the request it outranks, for the floating check`);
    }
    const settled = await settleLayout();
    const state = await styledRead(`${tag} floating controls`, FLOATING_STATE);
    report.phases.floating[tag] = { played, settled, ...state };
    check(base && played && onScreen && settled && state.missing.length === 0 && (!shell || Boolean(state.boxes["displays button"])),
      `${tag}: the status dock, mini player, voice dock and feedback launcher${shell ? ", and the Displays button above the status dock," : ""} are all on screen`, { played, settled, missing: state.missing, displays: state.boxes["displays button"] ?? null });
    check(state.overlaps.length === 0 && state.outside.length === 0, `${tag}: the floating controls do not overlap one another and stay inside the window`, { overlaps: state.overlaps, outside: state.outside, boxes: state.boxes });
    check(state.misses.length === 0, `${tag}: each of the ${state.targets} links and buttons on the floating controls is on top where it sits, at the top and at the foot of the page`, state.misses);
    check(state.contentBottom === null || state.contentBottom <= state.highestControlTop + 0.5, `${tag}: the page's last content scrolls clear above the floating controls`, { contentBottom: state.contentBottom, highestControlTop: state.highestControlTop });
    await windowShot(`${vp.name}-${page}${shell ? "-display-shell" : ""}-floating-controls.png`);
  }
}

// ── 6. Offline: the browser loses the network, gets it back, then the API stops; the dock follows and keeps its controls ──
const OFFLINE = `document.querySelector('[data-status-dock] [data-status-connection]')?.textContent.trim() === 'Offline'`;
const BANNER = `[...document.querySelectorAll('body *')].some((el) => el.children.length === 0 && /Nexus unreachable/.test(el.textContent))`;
const network = (offline) => send("Network.emulateNetworkConditions", { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
await setViewport(DESKTOP);
await navigate(`${BASE}/activity`);
const liveBeforeOffline = await until(LIVE, 30_000);
const pageExceptions = [...exceptions];
await network(true);
const netOffline = await until(OFFLINE, 20_000);
dock = await readDock("desktop offline network");
check(liveBeforeOffline && netOffline && dock.log && dock.size, "desktop activity: when the browser loses the network the dock says Offline and keeps the event log and the display size control", dock);
report.phases.offlineNetwork = dock;
await windowShot("desktop-activity-dock-offline-network.png");
await elementShot("[data-status-dock]", "desktop-dock-offline-network.png");
await network(false);
const liveAgain = await until(LIVE, 60_000);
check(liveAgain, "desktop activity: when the network comes back the dock says Live again", await readDock("desktop live again"));
// The API process stops. The socket drops, but the SSE stream through next dev's /api proxy still reads open: the
// dock must take the lifecycle's word (its probe of /api/health), the same word the connection banner shows.
await stopChild(api.entry);
const apiOffline = await until(OFFLINE, 60_000);
dock = await readDock("desktop API stopped");
const banner = await evalJs(BANNER);
check(apiOffline && dock.log && dock.size, "desktop activity: with the API stopped the dock says Offline and keeps the event log and the display size control", { ...dock, banner });
check(banner, "desktop activity: the connection banner says Nexus unreachable at the same time");
report.phases.offline = { ...dock, banner };
await windowShot("desktop-activity-dock-offline.png");
await elementShot("[data-status-dock]", "desktop-dock-offline.png");

check(styleLog.unstyled.length === 0, "every still and every layout read was made with the page's stylesheet applied (a still is taken again when the stylesheet changed while it was taken)",
  { retaken: styleLog.retaken, unstyled: styleLog.unstyled });
report.styles = { firstPage: firstPageCss, ...styleLog };
check(pageExceptions.length === 0, "no uncaught page exception while the network and the API were up", pageExceptions);
if (exceptions.length > pageExceptions.length) note(`after the network or the API went away the page raised: ${exceptions.slice(pageExceptions.length).join(" | ")}`);
report.exceptions = exceptions;
report.failures = failures;
report.files = fs.readdirSync(OUT).filter((name) => name !== "report.json").sort();
fs.writeFileSync(path.join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
await teardown();
console.log(`CHECK_RESULT ${failures.length ? "FAIL" : "PASS"}: ${failures.length} failed${failures.length ? ` (${failures.join(" | ")})` : ""}; evidence in ${path.relative(NEXUS, OUT) || OUT}`);
process.exit(failures.length ? 1 : 0);
