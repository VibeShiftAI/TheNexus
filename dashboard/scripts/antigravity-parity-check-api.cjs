#!/usr/bin/env node
/**
 * Isolated API and stand-in Praxis for scripts/antigravity-parity-browser-check.mjs
 * (task f7c2a738, 2026-12-10): Antigravity (the agy CLI) is offered wherever
 * Claude Code and Codex are offered as executors or models.
 *
 * One process, two servers on ports the OS assigns (listen(0)):
 *   - the check API: the real Nexus routers the checked pages call
 *     (/api/model-control, /api/praxis, /api/usage-monitor, /api/dispatches,
 *     /api/dispatch-insight (reads only), /api/task-evidence,
 *     /api/task-progress, /api/documents, /api/health, /api/projects (with
 *     the pulse router), /api/calendar, /api/tasks, /api/activity and
 *     /api/pins), built as server/server.js builds them, on the db facade
 *     over a temporary SQLite database; a stand-in GET /api/settings/env (the
 *     real one reads the repo's .env and its keys); /__check/* test endpoints;
 *     every other path answers a quiet 404 that is counted (GET /__check/unknown);
 *   - a stand-in Praxis (PRAXIS_URL points at it) answering the Praxis routes
 *     those routers relay to, in the shapes Praxis serves (the source of each
 *     shape is named beside its handler), and recording every request
 *     (GET /__log). Its council benches: council-default (Codex Astra and
 *     Claude Opus seats, Claude Opus aggregating) and council-problem, saved
 *     with the best-free seat as its aggregator (the case the dashboard flags).
 *
 * Model registry: a copy of Praxis's data/model-registry.json (CHECK_REGISTRY_SOURCE)
 * read once at start, written to the temp dir (PRAXIS_MODEL_REGISTRY_PATH) with
 * generatedAt stamped now so it reads fresh, and the home directory in its
 * source fields written as "~". POST /__check/registry/stale marks the
 * Antigravity list stale (a synthetic `agy models` failure, the shape Praxis
 * writes: src/models/registry.ts keeps the earlier list and sets `stale`);
 * POST /__check/registry/fresh writes the fresh copy again.
 *
 * Operator seam: server/services/task-dispatch-proof.js is the one module
 * replaced. Its real factory runs with a synthetic authorize (an access_user
 * actor) and a synthetic sign (header x-check-operator-proof: synthetic),
 * because the check has no Cloudflare Access session and no operator key.
 * Everything after it (the key-aware dispatch gate in server/routes/praxis-stream.js
 * and the relay to Praxis) is the real code.
 *
 * Outbound guard: fetch, http(s).request and http(s).get may reach only the
 * stand-in Praxis and this API; anything else is refused and listed at
 * GET /__check/outbound, with every child process started (the CLIs claude,
 * codex, agy, gemini and lms, and osascript, are refused).
 *
 * CHECK_SERVER_ROOT picks the repo whose db/ and server/ are loaded (default:
 * this checkout). Prints one line `CHECK_READY {json}` once serving, and
 * serves until it is signalled.
 */
"use strict";
const childProcess = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const util = require("node:util");

const ROOT = path.resolve(process.env.CHECK_SERVER_ROOT || path.join(__dirname, "..", ".."));
const fromRoot = (id) => require(require.resolve(id, { paths: [ROOT] }));
const REGISTRY_SOURCE = process.env.CHECK_REGISTRY_SOURCE || "/Volumes/Projects/Praxis/data/model-registry.json";
const STALE_REASON = "`agy models` failed: synthetic failure written by the antigravity parity browser check";
// Praxis's one API seat (src/council/free-seat.ts BEST_FREE_SEAT), described as bench-config.ts describeSeat does
// when OpenRouter's catalog names no free model today, the state this stand-in serves. (With no catalog read at all,
// Praxis names its hand-kept roster's first model instead: src/llm/openrouter-free.ts freeLaneModels.)
const BEST_FREE_SEAT = { id: "openrouter:best-free", kind: "openrouter", label: "Best free model (none free today)" };
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

// ── outbound guard (installed before any server module loads) ──
const allowedPorts = new Set();
const blockedOutbound = [];
const childProcesses = [];
let refusePort = null;
function permitted(target, via) {
    let host = "";
    let port = "";
    try {
        const url = new URL(target);
        host = url.hostname;
        port = url.port || (url.protocol === "https:" ? "443" : "80");
    } catch {
        host = String(target);
    }
    const ok = LOOPBACK.has(host) && allowedPorts.has(Number(port));
    if (!ok) blockedOutbound.push({ at: new Date().toISOString(), via, target: `${host}:${port}` });
    return ok;
}
function requestTarget(defaultProtocol, args) {
    const [first] = args;
    if (typeof first === "string" || first instanceof URL) return String(first);
    const o = first || {};
    const protocol = o.protocol || defaultProtocol;
    const host = o.hostname || (o.host ? String(o.host).replace(/:\d+$/, "") : "localhost");
    const port = o.port || (protocol === "https:" ? 443 : 80);
    return `${protocol}//${host.includes(":") && !host.startsWith("[") ? `[${host}]` : host}:${port}${o.path || "/"}`;
}
const httpRequest = http.request;
for (const [mod, protocol] of [[http, "http:"], [https, "https:"]]) {
    const original = mod.request;
    mod.request = function guardedRequest(...args) {
        if (permitted(requestTarget(protocol, args), `${protocol.slice(0, -1)}.request`)) return original.apply(this, args);
        // A refused request fails the way an unreachable host does: a connection error on a closed loopback port.
        const callback = typeof args[args.length - 1] === "function" ? args[args.length - 1] : undefined;
        return httpRequest(`http://127.0.0.1:${refusePort}/refused-by-check-api-guard`, callback);
    };
    mod.get = function guardedGet(...args) {
        const req = mod.request(...args);
        req.end();
        return req;
    };
}
const originalFetch = globalThis.fetch;
globalThis.fetch = function guardedFetch(input, init) {
    const target = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url;
    if (permitted(target, "fetch")) return originalFetch(input, init);
    return Promise.reject(new TypeError(`fetch to ${target} refused by the check API's outbound guard`));
};
// osascript too: the operator confirmation dialog (Option A) must never open on the desktop during a check.
const REFUSED_CLIS = new Set(["claude", "codex", "agy", "gemini", "lms", "osascript"]);
for (const name of ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"]) {
    const original = childProcess[name];
    const guarded = function guardedChild(command, ...rest) {
        const base = path.basename(String(command).trim().split(/\s+/)[0] || "");
        const refused = REFUSED_CLIS.has(base);
        childProcesses.push({ at: new Date().toISOString(), via: `child_process.${name}`, command: base, refused });
        if (refused) throw new Error(`${base} is refused by the check API's child-process guard`);
        return original.call(this, command, ...rest);
    };
    if (name === "execFile" || name === "exec") {
        // What util.promisify gives the originals: resolve { stdout, stderr }, reject with them attached.
        guarded[util.promisify.custom] = (...args) => new Promise((resolve, reject) => {
            guarded(...args, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stdout, stderr })) : resolve({ stdout, stderr })));
        });
    }
    childProcess[name] = guarded;
}

const closedPort = () => new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});
const listen = (app) => new Promise((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
    server.on("error", reject);
});

// ── model registry copy ──
const baseRegistry = JSON.parse(fs.readFileSync(REGISTRY_SOURCE, "utf8"));
const HOME = os.homedir();
for (const entry of Object.values(baseRegistry.executors || {})) {
    if (typeof entry.source === "string" && entry.source.startsWith(HOME)) entry.source = `~${entry.source.slice(HOME.length)}`;
}
const registryWrites = [];
function registryVariant(variant) {
    const copy = JSON.parse(JSON.stringify(baseRegistry));
    const now = new Date().toISOString();
    copy.generatedAt = now;
    // Fresh means fresh for every CLI: no failure carried over from the copied file.
    for (const entry of Object.values(copy.executors || {})) { delete entry.stale; delete entry.checkedAt; }
    if (variant === "stale") {
        // Praxis keeps the earlier list and its fetchedAt, and names the failure (src/models/registry.ts, buildModelRegistry).
        Object.assign(copy.executors.antigravity, { checkedAt: now, stale: STALE_REASON });
    }
    return copy;
}

// ── stand-in Praxis state ──
const ctx = { taskId: null, taskName: null, projectName: null, workspace: null };
const fakeLog = [];
let fakeSeq = 0;
const LADDER_EXECUTORS = ["claude-code", "codex", "antigravity"];
const PROVIDER = { "claude-code": "Claude Code", codex: "Codex", antigravity: "Antigravity" };
const CLASS_WEIGHT = { flagship: 0, mid: 1, light: 2 };
const EFFORT_ORDER = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
// The level each position runs at (Praxis src/routing/model-router.ts LADDER; the dashboard fixture
// components/__tests__/model-ladder-settings.test.mjs VIEW shows the same levels).
const POSITION_LEVEL = { 1: "medium", 2: "medium", 3: "high", 4: "xhigh", 5: "max" };
// fake.ladder is the saved ladder file: null until a save, as on a Praxis that has none (src/routing/ladder-settings.ts
// readLadderFile), so every position runs and is marked as running the starting assignment (resolveLadder). A save
// writes all five positions (saveLadderSettings), so after one no position is marked starting.
const fake = { ladder: null, arbiter: "auto", benches: null, hitl: [] };

function currentRegistry() {
    return JSON.parse(fs.readFileSync(process.env.PRAXIS_MODEL_REGISTRY_PATH, "utf8"));
}
/** A Claude, GPT or Gemini id's vendor, line, version and whether it carries a date (Praxis src/models/registry.ts modelLine). */
function modelLine(id) {
    const claude = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(-\d{8})?$/.exec(id);
    if (claude) return { vendor: "claude", line: claude[1], version: [Number(claude[2]), Number(claude[3] ?? 0)], dated: !!claude[4] };
    const gpt = /^gpt-(\d+(?:\.\d+)*)(?:-([a-z][a-z-]*))?$/.exec(id);
    if (gpt) return { vendor: "gpt", line: gpt[2] ?? "base", version: gpt[1].split(".").map(Number), dated: false };
    const gemini = /^gemini-(\d+(?:\.\d+)*)-([a-z][a-z-]*)$/.exec(id);
    if (gemini) return { vendor: "gemini", line: gemini[2], version: gemini[1].split(".").map(Number), dated: false };
    return null;
}
const AGY_PREFIX = "cli:antigravity/";
/** A ladder value's CLI (Praxis ladderModelExecutor): the agy prefix, else a bare claude- or gpt- id. */
function ladderExecutorOf(key) {
    if (key.startsWith(AGY_PREFIX)) return key.length > AGY_PREFIX.length ? "antigravity" : undefined;
    if (/^claude-/.test(key)) return "claude-code";
    if (/^gpt-/.test(key)) return "codex";
    return undefined;
}
const ladderModelId = (key) => (key.startsWith(AGY_PREFIX) ? key.slice(AGY_PREFIX.length) : key);
/** The oldest version of a line a position may hold (Praxis src/routing/ladder-settings.ts VERSION_FLOORS). */
const LADDER_VERSION_FLOORS = { "claude-code": { "*": [5, 0], fable: [5, 1] }, codex: { "*": [6] } };
/**
 * Whether a position may hold a ladder value (Praxis isLadderEligibleModel with a position): an agy model on agy's
 * list by its exact id, or an undated Claude Code or Codex line at or above its version floor that its CLI names (an
 * exact id or the same line and version; any model when the CLI has no list); never Fable.
 */
function positionEligible(registry, key) {
    const executor = ladderExecutorOf(key);
    if (!executor) return false;
    const id = ladderModelId(key);
    const line = modelLine(id);
    if (line?.line === "fable") return false;
    const models = registry.executors?.[executor]?.models || [];
    if (executor === "antigravity") return !line?.dated && models.some((m) => m.listed && m.id === id);
    if (!line || line.dated) return false;
    const floors = LADDER_VERSION_FLOORS[executor];
    if (compareVersions(line.version, floors[line.line] ?? floors["*"]) < 0) return false;
    if (!models.length) return true;
    return models.some((m) => {
        const other = modelLine(m.id);
        return m.id === id || (!!other && other.vendor === line.vendor && other.line === line.line && compareVersions(other.version, line.version) === 0);
    });
}
/** A position's fallback choice (Praxis isValidFallback): a model a position may hold, on another CLI than the first choice. */
function validFallback(registry, primary, choice) {
    return typeof choice === "string" && choice !== "auto" && positionEligible(registry, choice) && ladderExecutorOf(choice) !== ladderExecutorOf(primary);
}
/**
 * A model's weight class, by its model line, as Praxis places it (src/models/registry.ts modelLine and modelWeight;
 * src/routing/ladder-settings.ts ladderWeight): Claude Sonnet and GPT Terra are mid; Claude Haiku, GPT Luna and any
 * line named mini, nano, micro, lite, flash or small are light; everything else, and an id with no version line
 * (an agy Orchestrator), is flagship.
 */
function classOf(id) {
    const claude = /^claude-([a-z]+)-\d+/.exec(id);
    const gpt = /^gpt-\d+(?:\.\d+)*(?:-([a-z][a-z-]*))?$/.exec(id);
    const gemini = /^gemini-\d+(?:\.\d+)*-([a-z][a-z-]*)$/.exec(id);
    const vendor = claude ? "claude" : gpt ? "gpt" : gemini ? "gemini" : null;
    const line = claude ? claude[1] : gpt ? gpt[1] || "base" : gemini ? gemini[1] : null;
    if (!vendor) return "flagship";
    if ((vendor === "claude" && line === "sonnet") || (vendor === "gpt" && line === "terra")) return "mid";
    if ((vendor === "claude" && line === "haiku") || (vendor === "gpt" && line === "luna") || /(^|-)(mini|nano|micro|lite|flash|small)(-|$)/.test(line)) return "light";
    return "flagship";
}
/**
 * What each position offers (Praxis src/routing/ladder-settings.ts): the current Claude Code models
 * except Fable, the newest Codex model of each line from GPT-6 on, and every model agy lists, saved as
 * cli:antigravity/<id>; grouped by CLI, flagship first.
 */
function ladderPool(registry) {
    const ex = registry.executors || {};
    const claude = (ex["claude-code"]?.models || []).filter((m) => m.current && m.listed !== false && !/fable/.test(m.id));
    const lines = new Map();
    for (const m of (ex.codex?.models || []).filter((x) => x.current && x.listed !== false)) {
        const match = /^gpt-(\d+(?:\.\d+)?)-([a-z]+)$/.exec(m.id);
        if (!match || Number(match[1]) < 6) continue;
        const prev = lines.get(match[2]);
        if (!prev || Number(match[1]) > prev.version) lines.set(match[2], { version: Number(match[1]), model: m });
    }
    const codex = [...lines.values()].map((v) => v.model);
    const agy = (ex.antigravity?.models || []).filter((m) => m.listed !== false);
    const entries = [
        ...claude.map((m) => ({ key: m.id, executor: "claude-code", model: m })),
        ...codex.map((m) => ({ key: m.id, executor: "codex", model: m })),
        ...agy.map((m) => ({ key: `cli:antigravity/${m.id}`, executor: "antigravity", model: m })),
    ];
    return entries
        .map((e, i) => ({ ...e, cls: classOf(e.model.id), i }))
        .sort((a, b) => LADDER_EXECUTORS.indexOf(a.executor) - LADDER_EXECUTORS.indexOf(b.executor) || CLASS_WEIGHT[a.cls] - CLASS_WEIGHT[b.cls] || a.i - b.i);
}
/** The level a position runs a model at: its own level when the model lists it, else the nearest lower one, else the lowest; "default" for a model with no levels. */
function fitThinking(level, efforts) {
    if (!efforts || !efforts.length) return "default";
    const want = EFFORT_ORDER.indexOf(level);
    const ranked = efforts.filter((e) => EFFORT_ORDER.includes(e)).sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b));
    const below = ranked.filter((e) => EFFORT_ORDER.indexOf(e) <= want);
    return below.length ? below[below.length - 1] : ranked[0];
}
/** The line "auto" prefers on the CLI it runs on, by the first choice's class (Praxis src/routing/ladder-settings.ts AUTO_FALLBACK_LINE). */
const AUTO_LINE = {
    "claude-code": { flagship: "opus", mid: "sonnet", light: "haiku" },
    codex: { flagship: "astra", mid: "terra", light: "luna" },
};
/** Each CLI's fixed model of each class, for a CLI with no list (Praxis src/routing/ladder-settings.ts STATIC_LINE_MODELS). */
const STATIC_LINE = {
    "claude-code": { flagship: "claude-opus-5-5", mid: "claude-sonnet-5-5", light: "claude-haiku-5-5" },
    codex: { flagship: "gpt-6-astra", mid: "gpt-6.1-terra", light: "gpt-6-luna" },
};
const otherCli = (executor) => (executor === "codex" ? "claude-code" : "codex");
/** A Claude or GPT id's line and version, as Praxis src/models/registry.ts modelLine reads them ("gpt-6.2-astra": astra, 6.2). */
function lineAndVersion(id) {
    const claude = /^claude-([a-z]+)-(\d+(?:-\d+)?)/.exec(id);
    if (claude) return { line: claude[1], version: claude[2].split("-").map(Number) };
    const gpt = /^gpt-(\d+(?:\.\d+)*)-([a-z]+)$/.exec(id);
    return gpt ? { line: gpt[2], version: gpt[1].split(".").map(Number) } : null;
}
/** Compares two versions part by part ([6, 2] is newer than [6]). */
function compareVersions(x, y) {
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
        if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
    }
    return 0;
}
const newerFirst = (a, b) => compareVersions(lineAndVersion(b.key)?.version ?? [], lineAndVersion(a.key)?.version ?? []);
/** The newest version of one line a CLI lists (Praxis newestInLadderLine). */
function newestInLine(pool, executor, line) {
    return pool.filter((p) => p.executor === executor && lineAndVersion(p.key)?.line === line).sort(newerFirst)[0]?.key;
}
/** The newest model of one class a CLI lists: its first line of that class in its own order, at that line's newest version (Praxis newestOfWeight). */
function newestOfClass(pool, executor, cls) {
    const first = pool.find((p) => p.executor === executor && p.cls === cls);
    const line = first && lineAndVersion(first.key)?.line;
    return line ? newestInLine(pool, executor, line) : first?.key;
}
/**
 * "auto" behind a Claude Code or Codex first choice (Praxis src/routing/ladder-settings.ts automaticLadderFallback): a
 * model of the same class on the other CLI, the class's usual line first (GPT Luna, Terra, Astra; Claude Haiku,
 * Sonnet, Opus), then any line of that class there. A light or mid first choice never moves to another class: when
 * the other CLI lists models but none of that class, null, and automaticFallbackGap says why. A flagship with no
 * flagship to move to, or any class when the other CLI has no list, takes that CLI's fixed model of the class.
 */
function automaticFallback(pool, registry, entry) {
    const to = otherCli(entry.executor);
    const pick = newestInLine(pool, to, AUTO_LINE[to][entry.cls]) ?? newestOfClass(pool, to, entry.cls);
    if (pick) return pick;
    const listed = (registry.executors?.[to]?.models || []).some((m) => m.listed !== false);
    return entry.cls === "flagship" || !listed ? STATIC_LINE[to][entry.cls] : null;
}
/** Why "auto" names no model behind a Claude Code or Codex first choice, in Model Control's words (Praxis automaticFallbackGap). */
const automaticFallbackGap = (entry) => `${PROVIDER[otherCli(entry.executor)]} lists no ${entry.cls} model`;
/**
 * A ladder value's entry: the pool's, else the registry's model of that id on Claude Code or Codex. A model "auto"
 * runs can be missing from the menus: a CLI's fixed model of a class, which "auto" names when no CLI lists one, or an
 * older version a Claude model stands in with on the Model Status board.
 */
function ladderEntry(pool, registry, key) {
    if (!key) return null;
    const found = pool.find((p) => p.key === key);
    if (found) return found;
    for (const executor of ["claude-code", "codex"]) {
        const model = (registry.executors?.[executor]?.models || []).find((m) => m.id === key);
        if (model) return { key, executor, model, cls: classOf(model.id) };
    }
    return null;
}
/**
 * What "auto" runs behind an Antigravity first choice at each position, which Praxis serves as
 * antigravityAutomaticFallbacks (src/routing/ladder-settings.ts automaticLadderFallback and currentStartingModel): the
 * newest version of the model the position starts on. Position 1 starts on the newest light model and position 2 on
 * the newest mid one (Claude Code first, then Codex, then the next heavier class; startingLadderSettings). Positions 3
 * to 5 start on fixed models, so here they read as the newest version of that model's line on its own CLI, else that
 * CLI's newest flagship, else the other CLI's (its GPT Astra or Opus line first), and the fixed model only when
 * neither CLI lists a flagship.
 */
const STARTING_WEIGHT = { 1: "light", 2: "mid", 3: "flagship", 4: "flagship", 5: "flagship" };
const STARTING_FLAGSHIPS = { 3: "claude-opus-5-5", 4: "claude-opus-5-5", 5: "gpt-6-astra" };
function automaticBehindAntigravity(pool) {
    // Praxis classAndHeavier: a class and every heavier one, nearest first.
    const heavier = { light: ["light", "mid", "flagship"], mid: ["mid", "flagship"] };
    return Object.fromEntries([1, 2, 3, 4, 5].map((n) => {
        const fixed = STARTING_FLAGSHIPS[n];
        const weight = STARTING_WEIGHT[n];
        if (!fixed) return [String(n), heavier[weight].flatMap((w) => ["claude-code", "codex"].map((ex) => newestOfClass(pool, ex, w))).find(Boolean) ?? STATIC_LINE["claude-code"][weight]];
        const cli = fixed.startsWith("gpt-") ? "codex" : "claude-code";
        const other = otherCli(cli);
        return [String(n), newestInLine(pool, cli, lineAndVersion(fixed).line) ?? newestOfClass(pool, cli, "flagship") ?? newestInLine(pool, other, AUTO_LINE[other].flagship) ?? newestOfClass(pool, other, "flagship") ?? fixed];
    }));
}
/**
 * The starting assignment (Praxis src/routing/ladder-settings.ts startingLadderSettings): positions 1 and 2 the newest
 * light and mid model a CLI lists, as "auto" behind an Antigravity pick names there, and positions 3 to 5 their fixed
 * models (Opus 5.5, Opus 5.5, GPT-6 Astra), which the menus offer while the CLI still lists them.
 */
function startingLadder(pool) {
    const behind = automaticBehindAntigravity(pool);
    return Object.fromEntries([1, 2, 3, 4, 5].map((n) => [n, STARTING_FLAGSHIPS[n] ?? behind[String(n)]]));
}
/**
 * Praxis src/routes/ops.ts GET /api/models/ladder-settings, built as resolveLadder and ladderModelsByPosition build it:
 * each position's saved pick while a position may still hold it, else its starting assignment, marked starting; its
 * menu is every line the CLIs offer plus its current pick and hand-picked fallback, by CLI and class.
 */
function ladderView() {
    const registry = currentRegistry();
    const pool = ladderPool(registry);
    const byKey = new Map(pool.map((p) => [p.key, p]));
    // A model no list names (a CLI's fixed model of a class) still has a CLI and a class, read from its id.
    const entryFor = (key) => byKey.get(key) ?? ladderEntry(pool, registry, key)
        ?? { key, executor: ladderExecutorOf(key) ?? "claude-code", model: { id: ladderModelId(key) }, cls: classOf(ladderModelId(key)) };
    const start = startingLadder(pool);
    const settings = {};
    const fallbacks = {};
    const starting = [];
    const notices = [];
    for (const n of [1, 2, 3, 4, 5]) {
        const pick = fake.ladder?.[n]?.model;
        if (typeof pick === "string" && positionEligible(registry, pick)) {
            settings[n] = pick;
        } else {
            settings[n] = start[n];
            starting.push(n);
            if (pick !== undefined) notices.push(`Position ${n}'s saved pick ${String(pick)} is not a ladder choice now (not offered by its CLI, Fable, or not a Claude Code, Codex or Antigravity model), so it runs ${start[n]} until you choose again.`);
        }
        const choice = fake.ladder?.[n]?.fallback;
        fallbacks[n] = validFallback(registry, settings[n], choice) ? choice : "auto";
    }
    const rank = (key) => LADDER_EXECUTORS.indexOf(ladderExecutorOf(key)) * 3 + CLASS_WEIGHT[classOf(ladderModelId(key))];
    const modelsByPosition = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [String(n),
        [...new Set([...pool.map((p) => p.key), settings[n], ...(fallbacks[n] === "auto" ? [] : [fallbacks[n]])])]
            .filter((key) => positionEligible(registry, key)).sort((a, b) => rank(a) - rank(b))]));
    const behindAntigravity = automaticBehindAntigravity(pool);
    const autoBehind = (n, key) => (ladderExecutorOf(key) === "antigravity" ? behindAntigravity[String(n)] : automaticFallback(pool, registry, entryFor(key)));
    const resolvedFallbacks = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [n, fallbacks[n] === "auto" ? autoBehind(n, settings[n]) : fallbacks[n]]));
    const offered = [...new Set([...Object.values(modelsByPosition).flat(), ...Object.values(resolvedFallbacks).filter(Boolean)])];
    // Antigravity models are left out: "auto" behind one depends on the position (Praxis src/routes/ops.ts).
    const cliKeys = offered.filter((key) => ladderExecutorOf(key) !== "antigravity");
    const automaticFallbacks = Object.fromEntries(cliKeys.map((key) => [key, automaticFallback(pool, registry, entryFor(key))]));
    const automaticFallbackGaps = Object.fromEntries(cliKeys.filter((key) => automaticFallbacks[key] === null).map((key) => [key, automaticFallbackGap(entryFor(key))]));
    // Praxis names each model "auto" can run too (src/routes/ops.ts), so one the menus do not offer still has a
    // label, CLI and class.
    const models = [...new Set([...offered, ...Object.values(automaticFallbacks).filter(Boolean), ...Object.values(behindAntigravity)])];
    const named = models.map(entryFor);
    const positions = [1, 2, 3, 4, 5].map((n) => {
        const entry = entryFor(settings[n]);
        const resolvedFallback = resolvedFallbacks[n];
        // Praxis src/routing/ladder-settings.ts resolveLadder: a position whose "auto" names no model says why.
        const fallbackGap = resolvedFallback === null && entry && entry.executor !== "antigravity" ? automaticFallbackGap(entry) : null;
        if (fallbackGap) {
            notices.push(`Position ${n} has no automatic fallback: ${fallbackGap}, and "Automatic" never moves a ${entry.cls} pick to another class. When ${PROVIDER[entry.executor]} cannot take a position ${n} task, the task waits for it. Choose a fallback for position ${n} to change that.`);
        }
        return {
            position: n,
            model: settings[n],
            fallback: fallbacks[n],
            resolvedFallback,
            ...(fallbackGap ? { fallbackGap } : {}),
            thinkingLevel: fitThinking(POSITION_LEVEL[n], entry?.model.efforts),
            starting: starting.includes(n),
        };
    });
    return {
        positions,
        models,
        modelsByPosition,
        labels: Object.fromEntries(named.map((p) => [p.key, p.model.label || p.model.id])),
        providers: Object.fromEntries(named.map((p) => [p.key, PROVIDER[p.executor]])),
        classes: Object.fromEntries(named.map((p) => [p.key, p.cls])),
        automaticFallbacks,
        automaticFallbackGaps,
        antigravityAutomaticFallbacks: behindAntigravity,
        notices,
    };
}
/** The complexity scorer's model (Praxis src/routing/model-router.ts DEFAULT_SCORER_MODEL). */
const SCORER = "claude-opus-5-5";
/** A Claude id with a version line and no date ("claude-sonnet-5", not "claude-haiku-4-5-20251001"). */
const VERSIONED_CLAUDE = /^claude-[a-z]+-\d+(?:-\d+)?$/;
/**
 * A Claude ladder model's in-family stand-ins, newest first (Praxis src/routing/ladder-settings.ts ladderStandIns):
 * the older listed versions of its own line from Claude 5 on (Sonnet 5 behind Sonnet 5.5), or every listed Opus from
 * Claude 5 on behind another flagship; never Fable, never a dated id. Codex models have none.
 */
function claudeStandIns(registry, key) {
    const own = /^claude-/.test(key) ? lineAndVersion(key) : null;
    if (!own) return [];
    const line = classOf(key) === "flagship" ? "opus" : own.line;
    return (registry.executors?.["claude-code"]?.models || [])
        .filter((m) => {
            const l = VERSIONED_CLAUDE.test(m.id) ? lineAndVersion(m.id) : null;
            return m.listed !== false && m.id !== key && l?.line === line && compareVersions(l.version, [5]) >= 0
                && (own.line !== line || compareVersions(l.version, own.version) < 0);
        })
        .map((m) => ({ key: m.id })).sort(newerFirst).map((m) => m.key);
}
/** The newest listed Fable from 5.1 on, the board's pick-only row (Praxis newestDiscretionaryModels); Fable 5.1 when the registry lists none. */
function newestFable(registry) {
    const fables = (registry.executors?.["claude-code"]?.models || [])
        .filter((m) => m.listed !== false && VERSIONED_CLAUDE.test(m.id) && lineAndVersion(m.id).line === "fable" && compareVersions(lineAndVersion(m.id).version, [5, 1]) >= 0);
    return fables.map((m) => ({ key: m.id })).sort(newerFirst)[0]?.key ?? "claude-fable-5-1";
}
/** Praxis src/routes/ops.ts GET /api/models/status, built from the ladder (shape: dashboard lib/model-status.ts; fixture components/__tests__/model-status-antigravity.test.mjs). */
function modelsStatus() {
    const view = ladderView();
    const registry = currentRegistry();
    const pool = ladderPool(registry);
    const bare = (key) => key.replace(/^cli:antigravity\//, "");
    // A ladder value's CLI, read from its id as Praxis src/routing/ladder-settings.ts ladderExecutor reads it.
    const executorOf = (key) => (key.startsWith("cli:antigravity/") ? "antigravity" : /^gpt-/.test(key) ? "codex" : "claude-code");
    const slot = (key) => (executorOf(key) === "codex" ? "codex" : "claude");
    const ladder = view.positions.map((p) => {
        // Praxis src/routing/model-router.ts ladderForTier: at a position with an Antigravity model the Claude Code and
        // Codex slots come from its one Claude Code or Codex model and that model's own "auto" on the other CLI.
        const values = [p.resolvedFallback, p.model].filter(Boolean);
        const anchor = values.some((key) => executorOf(key) === "antigravity") ? values.find((key) => executorOf(key) !== "antigravity") : null;
        const nominal = { claude: null, codex: null };
        for (const key of anchor ? [automaticFallback(pool, registry, { executor: executorOf(anchor), cls: classOf(anchor) }), ...values] : values) {
            if (!key) continue;
            if (executorOf(key) === "antigravity") nominal.antigravity = bare(key);
            else nominal[slot(key)] = key;
        }
        return {
            tier: p.position, executor: executorOf(p.model), model: bare(p.model), thinkingLevel: p.thinkingLevel,
            nominal, substituted: false, dispatchable: true,
        };
    });
    // Praxis model-router.ts ladderTiersForModel: the positions whose slots name the model, on its own CLI.
    const tiersOf = (key) => ladder.filter((r) => (executorOf(key) === "antigravity" ? r.nominal.antigravity === bare(key) : r.nominal[slot(key)] === key)).map((r) => r.tier);
    const row = (key) => ({
        model: key, family: slot(key), executor: executorOf(key), tiers: tiersOf(key),
        state: "ready", reason: null, releasesAt: null, lastHitAt: null, releaseTarget: null, releaseIsFamilyWide: false,
        isScorer: key === SCORER, todayEvents: 0, todayTokens: 0,
    });
    // Praxis src/usage/model-status.ts boardModels, Claude then Codex: the models the ladder's Claude Code and Codex
    // slots name (src/routing/model-router.ts ladderModelsInUse), each Claude one followed by its in-family stand-ins,
    // top tier first; then the newest Fable, a pick-only row with no tiers; then the scorer. Models that ran today
    // come last there; this stand-in's usage records no runs (usageState), so it has none.
    const inUse = [...new Set(ladder.flatMap((r) => [r.nominal.claude, r.nominal.codex].filter(Boolean).flatMap((key) => [key, ...claudeStandIns(registry, key)])))];
    const topTier = (key) => Math.max(0, ...tiersOf(key));
    const boardKeys = ["claude", "codex"].flatMap((name) => {
        const ordered = inUse.filter((key) => slot(key) === name).map((key, i) => ({ key, i })).sort((a, b) => topTier(b.key) - topTier(a.key) || a.i - b.i).map(({ key }) => key);
        return [...new Set([...ordered, ...[newestFable(registry), SCORER].filter((key) => slot(key) === name)])];
    });
    const family = (name) => ({
        family: name, executor: name === "claude" ? "claude-code" : "codex", available: true, reason: null, suspendedUntil: null,
        allModelsCooling: false, usedPercent: null, windowMinutes: null, quotaResetsAt: null, releaseTarget: name,
    });
    const agyOnLadder = pool.filter((p) => p.executor === "antigravity" && view.positions.some((pos) => pos.model === p.key || pos.fallback === p.key));
    return {
        generatedAt: new Date().toISOString(),
        models: boardKeys.map(row),
        families: [family("claude"), family("codex")],
        ladder,
        scorer: { model: SCORER, mode: "cli", reachable: true },
        anySuspended: false,
        ...(agyOnLadder.length ? {
            antigravity: {
                executor: "antigravity", available: true, reason: null, suspendedUntil: null, releaseTarget: "antigravity", quotaRereadSeconds: 30,
                // Admitted, with the note the failed quota read leaves (AGY_QUOTA_STATE).
                models: agyOnLadder.map((p) => ({ model: bare(p.key), label: p.model.label || bare(p.key), tiers: tiersOf(p.key), quotaHeld: false, reason: null, resumesAt: null, quotaNote: AGY_QUOTA_STATE.note(bare(p.key)) })),
            },
        } : {}),
    };
}
/**
 * Council seat policy (Praxis src/council/bench-config.ts COUNCIL_LINES): Codex's GPT Astra line from 6, Claude's Opus
 * from 5 and Fable from 5.1, and Antigravity's Gemini lines from 4 except Flash and Lite; undated ids only.
 */
const COUNCIL_LINES = {
    codex: { vendor: "gpt", minimum: (line) => (line === "astra" ? [6] : undefined) },
    "claude-code": { vendor: "claude", minimum: (line) => (line === "opus" ? [5, 0] : line === "fable" ? [5, 1] : undefined) },
    antigravity: { vendor: "gemini", minimum: (line) => (/^(flash|flash-lite|lite)$/.test(line) ? undefined : [4]) },
};
/** The order the seat menu lists the CLIs in (bench-config.ts MENU_ORDER). */
const SEAT_MENU_ORDER = ["codex", "claude-code", "antigravity"];
/**
 * Praxis src/routes/council.ts GET /api/council/benches catalog (bench-config.ts readBenches and cliSeatMenu): each
 * CLI's listed models, current ones first, then the seats the saved benches use, kept when the policy above admits
 * them; labelled "<CLI> · <registry label>". The best-free seat is the one API choice.
 */
function benchCatalog() {
    const ex = currentRegistry().executors || {};
    const listed = (executor) => {
        const models = (ex[executor]?.models || []).filter((m) => m.listed);
        return [...models.filter((m) => m.current !== false), ...models.filter((m) => m.current === false)];
    };
    const eligible = (id) => {
        const match = /^cli:([a-z-]+)\/(.+)$/.exec(id);
        const policy = match && SEAT_MENU_ORDER.includes(match[1]) ? COUNCIL_LINES[match[1]] : null;
        const line = policy ? modelLine(match[2]) : null;
        const minimum = line && !line.dated ? policy.minimum(line.line) : undefined;
        if (!line || !minimum || compareVersions(line.version, minimum) < 0 || line.vendor !== policy.vendor) return false;
        const models = ex[match[1]]?.models || [];
        return !models.length || models.some((m) => m.id === match[2]);
    };
    const offered = SEAT_MENU_ORDER.flatMap((executor) => listed(executor).map((m) => `cli:${executor}/${m.id}`));
    const saved = (fake.benches || []).flatMap((b) => [...b.references, b.aggregator]).map((s) => s.id).filter((id) => id.startsWith("cli:"));
    const cli = [...new Set([...offered, ...saved])].filter(eligible).map((id) => {
        const [, executor, model] = /^cli:([a-z-]+)\/(.+)$/.exec(id);
        const entry = (ex[executor]?.models || []).find((m) => m.id === model);
        return { id, kind: "cli", label: `${PROVIDER[executor]} · ${entry?.label || model}`, model };
    });
    // readBenches always lists the best-free seat as the one API choice (bench-config.ts, catalog.openrouter).
    return { cli, openrouter: [BEST_FREE_SEAT] };
}
/**
 * Praxis's two benches (src/council/moa.ts DEFAULT_MOA_PRESETS). council-problem stands for one saved with the
 * best-free seat as its aggregator before Praxis refused that (bench-config.ts assertSeatIsReachable, role
 * "Aggregator"): readBenches still describes it, and the dashboard has to name it.
 */
function initialBenches() {
    const catalog = benchCatalog();
    const find = (id) => catalog.cli.find((s) => s.id === id);
    const opus = find("cli:claude-code/claude-opus-5-5");
    const astra = find("cli:codex/gpt-6.2-astra");
    return [
        { name: "council-default", isDefault: true, references: [astra, opus].filter(Boolean), aggregator: opus },
        { name: "council-problem", isDefault: false, references: [astra, opus].filter(Boolean), aggregator: BEST_FREE_SEAT },
    ];
}
function benchState(extra = {}) {
    return { ...extra, benches: fake.benches, catalog: benchCatalog(), defaultPreset: "council-default" };
}
const ARBITER_SEATS = ["cli:claude-code", "cli:codex", "cli:antigravity"];
const ARBITER_AUTO = ["cli:claude-code", "cli:codex"];
/** Praxis src/routes/council.ts /api/council/arbiter (src/council/arbiter.ts). */
function arbiterState() {
    return { preference: fake.arbiter, next: fake.arbiter === "auto" ? "cli:claude-code" : fake.arbiter, seats: ARBITER_SEATS, autoSeats: ARBITER_AUTO };
}
/** A day-schedule request as Praxis's morning plan raises it (shape: @praxis/contract HITLRequestSchema; slots: dashboard components/schedule-hitl-card.tsx ScheduleSlotMeta). */
function dayScheduleRequest() {
    const now = new Date();
    const date = now.toISOString().slice(0, 10);
    const at = (h) => new Date(Date.parse(`${date}T00:00:00.000Z`) + h * 3600_000).toISOString();
    const slot = (slotNumber, nexusTaskId, title, executor) => ({
        slotNumber, nexusTaskId, title, workspace: ctx.projectName, estimatedMinutes: 45, startTime: at(13 + slotNumber), executor,
        modelOverride: null, executorSource: "default", modelSource: null, routing: null,
        objective: "Verification fixture: nothing runs.", complexity: 3, instructions: null, taskDescription: "verification fixture",
        risk: { tier: "standard", signals: [] }, approvalSource: null,
    });
    return {
        id: `day-schedule-${date}-${crypto.randomUUID()}`,
        workspace: ctx.projectName,
        reason: "explicit_request",
        priority: "high",
        question: `Approve the plan for ${date}? (synthetic plan for the antigravity parity check)`,
        options: ["approve", "reject"],
        requestedAt: now.toISOString(),
        ttlSeconds: 43200,
        originalPayload: { prompt: `DAY_SCHEDULE_APPROVAL:${date}`, workspace: ctx.projectName },
        metadata: {
            kind: "day-schedule", date, nightlySummary: "Synthetic plan for the antigravity parity check.",
            slots: [
                slot(1, ctx.taskId, ctx.taskName, "claude-code"),
                slot(2, "00000000-0000-4000-8000-000000000002", "Synthetic second slot (verification fixture)", "codex"),
            ],
            healthRepairs: [],
        },
        resolution: null,
    };
}
function resetFake() {
    fake.ladder = null;
    fake.arbiter = "auto";
    fake.benches = initialBenches();
    fake.hitl = [...fake.hitl.filter((r) => r.resolution), dayScheduleRequest()];
}
/** The dispatch snapshot (Praxis src/routes/dispatch.ts GET /api/dispatch/state; shape as scripts/ops-graphic-browser-check.mjs serves it). */
function dispatchState() {
    const now = Date.now();
    const iso = (minutesAgo) => new Date(now - minutesAgo * 60_000).toISOString();
    const runs = [
        {
            taskId: ctx.taskId, executor: "antigravity", title: ctx.taskName, workspace: ctx.workspace, kind: "task", phase: "completed", status: "completed",
            startedAt: iso(30), updatedAt: iso(25), lastActivityAt: iso(25),
            model: "Gemini 4 Neon (High)", requestedModel: "Gemini 4 Neon (High)", servedModel: "gemini-4-neon-high",
        },
        {
            taskId: "00000000-0000-4000-8000-0000000000c1", executor: "codex", title: "Synthetic Codex run (verification fixture)", workspace: ctx.workspace, kind: "task",
            phase: "completed", status: "completed", startedAt: iso(120), updatedAt: iso(100), lastActivityAt: iso(100), model: "gpt-6.2-astra", requestedModel: "gpt-6.2-astra",
        },
    ];
    const occupancy = Object.fromEntries(["claude-code", "codex", "antigravity", "openrouter"].map((e) => [e, { active: 0, slots: null, free: 10 }]));
    return {
        antigravity: { bridge: null, active: 0, pending: 0, queue: [] }, dispatchLog: [], cron: [],
        executors: {
            runs, sessions: [], history: [], cliQueue: [], workers: { available: true, workers: [] },
            cliConcurrency: { limit: 10, burst: false, reason: "fixture state for the antigravity parity check", slots: {}, active: 0, free: 10, occupancy, queued: 0 },
            dispatchedToday: { total: 2, failed: 0 },
            posture: { mode: "nominal", available: ["claude-code", "codex", "antigravity"], suspended: [], crossExecutorQaPossible: true, summary: "fixture", since: iso(600) },
        },
        localLlm: { worker: { paused: false }, counts: {}, jobs: [] },
        lmStudio: { reachable: false, models: [], loadedCount: 0, lastActivityAt: null },
        system: { memory: { totalBytes: 64 * 1024 ** 3, availBytes: 40 * 1024 ** 3, availPct: 62 } },
    };
}
/**
 * The agy quota state this stand-in serves: the last `agy usage --json` read failed a minute ago and no reading is
 * current, as Praxis records a failed read (src/usage/provider-meters.ts recordAntigravityProbeFailure). The usage
 * reply then says the read is unavailable (usageState), and Praxis still admits each agy model, with the note Model
 * Status shows on its row (evaluateAntigravityQuota, src/usage/model-status.ts).
 */
const AGY_QUOTA_STATE = {
    failedMsAgo: 60_000,
    note: (model) => `Last quota check unavailable. No current quota meter reported for ${model}`,
};
/** Praxis src/usage/usage-monitor.ts GET /api/usage/state (fixture: dashboard components/__tests__/usage-antigravity-quota.test.mjs). */
function usageState() {
    const family = { today: { events: 0, inputTokens: 0, outputTokens: 0, byModel: {} }, window: null, rateLimits: [], limit: { coolingDown: false } };
    return {
        generatedAt: Date.now(),
        families: {
            claude: family,
            codex: family,
            // No reading is on record, so Praxis sends lastObservedAt as null (getUsageReport familyMeters).
            antigravity: {
                rateLimits: [], meterStatus: "no_meter", probeStatus: "unavailable", lastAttemptAt: Date.now() - AGY_QUOTA_STATE.failedMsAgo, lastObservedAt: null,
                nearestSignal: "Antigravity's AGY_ERROR quota-exhausted message",
                meterNote: "No current provider percentage or used-and-limit figure. No early warning is available.",
            },
        },
        recentDecisions: [],
    };
}

function buildFakePraxis(express) {
    const app = express();
    app.use(express.json({ limit: "5mb" }));
    app.use((req, _res, next) => {
        if (!req.path.startsWith("/__")) {
            fakeLog.push({
                seq: ++fakeSeq, at: new Date().toISOString(), method: req.method, path: req.path,
                query: Object.keys(req.query || {}).length ? req.query : undefined,
                body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
                ...(req.path === "/api/dispatch/task" ? { operatorProof: req.get("x-check-operator-proof") || null } : {}),
            });
        }
        next();
    });
    // Presence snapshot the relay bootstraps from (shape: @praxis/contract PresenceStateSchema, nexus-shared/src/entities/presence.ts).
    app.get("/presence", (_req, res) => res.json({ activity: "idle", summary: "Stand-in Praxis for the antigravity parity check: idle.", lastHeartbeatAt: new Date().toISOString() }));
    // Praxis's event stream: open, quiet.
    app.get("/stream", (req, res) => {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
        res.write(": connected\n\n");
        req.on("close", () => res.end());
    });
    // HITL (Praxis src/hitl routes; dashboard hooks/use-hitl-inbox.ts reads { requests }).
    app.get("/hitl/pending", (_req, res) => res.json({ requests: fake.hitl.filter((r) => !r.resolution) }));
    app.get("/hitl/recent", (_req, res) => res.json({ requests: fake.hitl.filter((r) => r.resolution) }));
    app.get("/hitl/:id", (req, res) => {
        const found = fake.hitl.find((r) => r.id === req.params.id);
        return found ? res.json(found) : res.status(404).json({ error: "not_found" });
    });
    app.post("/hitl/:id/resolve", (req, res) => {
        const found = fake.hitl.find((r) => r.id === req.params.id);
        if (!found) return res.status(404).json({ error: "not_found" });
        if (found.resolution) return res.status(409).json({ error: "already_resolved", request: found });
        const body = req.body || {};
        found.resolution = { resolvedAt: new Date().toISOString(), resolvedBy: body.resolvedBy || "check-operator", ...(body.choice ? { choice: body.choice } : {}), ...(body.freeText ? { freeText: body.freeText } : {}), ...(body.payload ? { payload: body.payload } : {}) };
        return res.json({ status: "resolved", request: found });
    });
    // Ladder (Praxis src/routes/ops.ts GET/PUT /api/models/ladder-settings, src/routing/ladder-settings.ts).
    app.get("/api/models/ladder-settings", (_req, res) => res.json(ladderView()));
    // A save names all five positions (src/routing/ladder-settings.ts saveLadderSettings, validateLadderSettings): a
    // body missing a position, or naming a model no position may hold, is refused whole with Praxis's words. A position
    // that leaves out its fallback keeps the saved one while it fits the new first choice, else "auto".
    app.put("/api/models/ladder-settings", (req, res) => {
        const registry = currentRegistry();
        const body = req.body;
        const given = body && typeof body === "object" && !Array.isArray(body) && body.positions && typeof body.positions === "object" && !Array.isArray(body.positions) ? body.positions : {};
        const inputs = Object.fromEntries([1, 2, 3, 4, 5].map((n) => {
            const entry = given[String(n)];
            if (entry && typeof entry === "object" && !Array.isArray(entry)) return [n, { model: entry.model, fallback: entry.fallback, given: entry.fallback !== undefined }];
            return [n, { model: entry, given: false }];
        }));
        const bad = [1, 2, 3, 4, 5].filter((n) => typeof inputs[n].model !== "string" || !positionEligible(registry, inputs[n].model));
        if (bad.length) {
            return res.status(400).json({ error: `Choose a Claude Code, Codex or Antigravity model for every position (complexity 1 to 5) from the models your CLIs offer (Opus, Sonnet, Haiku, GPT Sol, Astra, Terra, Luna or a newer line; Claude 5 or GPT-6 and newer; or a model the Antigravity CLI lists, saved as ${AGY_PREFIX}<model id>). Fable is not a ladder choice: it runs only when you pick it for a task. Not allowed: ${bad.map((n) => `position ${n} ${String(inputs[n].model ?? "missing")}`).join(", ")}.` });
        }
        const next = {};
        const badFallbacks = [];
        for (const n of [1, 2, 3, 4, 5]) {
            const { model, given: named, fallback } = inputs[n];
            const choice = named ? fallback : fake.ladder?.[n]?.fallback;
            if (choice === undefined || choice === null || choice === "auto") next[n] = { model, fallback: "auto" };
            else if (validFallback(registry, model, choice)) next[n] = { model, fallback: choice };
            else if (!named) next[n] = { model, fallback: "auto" };
            else badFallbacks.push(`position ${n} ${String(choice)}`);
        }
        if (badFallbacks.length) {
            return res.status(400).json({ error: `Each position's fallback must be Automatic or a model on another CLI than its first choice, from the models that CLI offers (never Fable). Not allowed: ${badFallbacks.join(", ")}.` });
        }
        fake.ladder = next;
        return res.json(ladderView());
    });
    app.get("/api/models/status", (_req, res) => res.json(modelsStatus()));
    app.get("/api/usage/state", (_req, res) => res.json(usageState()));
    // Council (Praxis src/routes/council.ts).
    app.get("/api/council/arbiter", (_req, res) => res.json(arbiterState()));
    app.post("/api/council/arbiter", (req, res) => {
        const preference = req.body?.preference;
        if (preference !== "auto" && !ARBITER_SEATS.includes(preference)) return res.status(400).json({ error: `preference must be "auto" or one of: ${ARBITER_SEATS.join(", ")}` });
        fake.arbiter = preference;
        return res.json(arbiterState());
    });
    app.get("/api/council/benches", (_req, res) => res.json(benchState()));
    app.post("/api/council/benches/:name", (req, res) => {
        const bench = fake.benches.find((b) => b.name === req.params.name);
        if (!bench) return res.status(404).json({ error: `No council bench named ${req.params.name}` });
        const { references, aggregator } = req.body || {};
        const catalog = benchCatalog();
        const offered = new Map([...catalog.cli, ...catalog.openrouter].map((s) => [s.id, s]));
        if (!Array.isArray(references) || references.length === 0) return res.status(400).json({ error: "A bench needs at least one reference seat." });
        if (new Set(references).size !== references.length) return res.status(400).json({ error: "A seat can sit on a bench only once." });
        const missing = [...references, aggregator].filter((id) => !offered.has(id));
        if (missing.length) return res.status(400).json({ error: `Not on the council seat list: ${missing.join(", ")}` });
        // bench-config.ts assertSeatIsReachable on the best-free seat, with no free model ranked today.
        if (aggregator === BEST_FREE_SEAT.id) return res.status(400).json({ error: "The aggregator must be a subscription CLI seat, not the best-free seat." });
        if (references.includes(BEST_FREE_SEAT.id)) return res.status(400).json({ error: "No free OpenRouter model is available today, so the best-free seat cannot be filled." });
        bench.references = references.map((id) => offered.get(id));
        bench.aggregator = offered.get(aggregator);
        return res.json(benchState({ bench }));
    });
    app.get("/api/council/sessions", (_req, res) => res.json({ sessions: [] }));
    // Dispatch (Praxis src/routes/dispatch.ts).
    app.get("/api/dispatch/state", (_req, res) => res.json(dispatchState()));
    app.get("/api/dispatch/run-steps", (_req, res) => res.json({ epoch: 1, runs: [] }));
    app.post("/api/dispatch/task", (req, res) => {
        const body = req.body || {};
        if (!body.taskId) return res.status(400).json({ error: "taskId is required" });
        // Praxis answers { ok, taskId, reply } (src/routes/dispatch.ts:264); this stand-in says that nothing ran.
        return res.json({ ok: true, taskId: body.taskId, reply: `Stand-in Praxis (antigravity parity check): recorded a dispatch of task ${body.taskId} to ${body.executor || "the default executor"} (${body.model || "default model"}). Nothing ran.` });
    });
    app.get("/api/autonomy", (_req, res) => res.json({ paused: false, flag: null, inFlight: [] }));
    app.post("/api/state-doc/refresh", (_req, res) => res.status(202).json({ queued: true }));
    // Test endpoints.
    app.get("/__seq", (_req, res) => res.json({ seq: fakeSeq }));
    app.get("/__log", (req, res) => {
        const since = Number(req.query.since || 0);
        res.json({ seq: fakeSeq, entries: fakeLog.filter((e) => e.seq > since) });
    });
    app.post("/__reset", (_req, res) => { resetFake(); res.json({ ok: true, hitl: fake.hitl.filter((r) => !r.resolution).map((r) => r.id) }); });
    app.get("/__state", (_req, res) => res.json({ ladder: fake.ladder, arbiter: fake.arbiter, benches: fake.benches, hitl: fake.hitl }));
    app.use((req, res) => res.status(404).json({ error: `stand-in Praxis: ${req.method} ${req.path} is not part of the antigravity parity check` }));
    return app;
}

(async () => {
    refusePort = await closedPort();
    const express = fromRoot("express");
    const praxisServer = await listen(buildFakePraxis(express));
    const praxisPort = praxisServer.address().port;
    allowedPorts.add(praxisPort);
    const praxis = `http://127.0.0.1:${praxisPort}`;

    // realpath: routers compare project roots lexically, and macOS /tmp is a symlink to /private/tmp.
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nexus-agy-parity-")));
    const praxisData = path.join(dir, "praxis-data");
    // Empty, not missing: the task screen then says there are no council sessions or detached runs, not that it can't read them.
    for (const sub of ["council-sessions", "detached-runs"]) fs.mkdirSync(path.join(praxisData, sub), { recursive: true });
    const registryPath = path.join(dir, "model-registry.json");
    Object.assign(process.env, {
        NEXUS_DB_PATH: path.join(dir, "nexus.db"),
        PRAXIS_URL: praxis,
        PRAXIS_MODEL_REGISTRY_PATH: registryPath,
        PRAXIS_OPENROUTER_CATALOG_PATH: path.join(ROOT, "server", "__tests__", "fixtures", "openrouter-catalog.json"),
        PRAXIS_DATA_DIR: praxisData,
        PRAXIS_EXECUTION_LOG_DB: path.join(praxisData, "cost_ledger.sqlite"),
        PRAXIS_DETACHED_RUNS_DIR: path.join(praxisData, "detached-runs"),
        PRAXIS_COUNCIL_SESSIONS_DIR: path.join(praxisData, "council-sessions"),
        PRAXIS_USAGE_RESUME_FILE: path.join(praxisData, "usage-limit-resumes.json"),
        PRAXIS_SCHEDULE_FILE: path.join(praxisData, "schedule.json"),
        PROJECT_ROOT: dir,
        NEXUS_REVIEW_BLOB_DIR: path.join(dir, "review-blobs"),
        NEXUS_CHAT_FILES_DIR: path.join(dir, "chat-files"),
    });
    const writeRegistry = (variant) => {
        const body = registryVariant(variant);
        fs.writeFileSync(registryPath, JSON.stringify(body, null, 2) + "\n");
        registryWrites.push({ at: body.generatedAt, variant });
        return body;
    };
    writeRegistry("fresh");

    const db = require(path.join(ROOT, "db"));
    const modelRegistry = require(path.join(ROOT, "server", "services", "model-registry"));
    // The operator seam (see the header): the real factory with a synthetic authority and signer.
    const proofPath = require.resolve(path.join(ROOT, "server", "services", "task-dispatch-proof"));
    const realProof = require(proofPath);
    require.cache[proofPath].exports = function checkTaskDispatchProof() {
        return realProof({
            authorize: async () => ({ ok: true, actor: { authority: "access_user" } }),
            sign: () => ({ "x-check-operator-proof": "synthetic" }),
        });
    };

    const projectName = "antigravity-parity-check";
    const project = await db.upsertProject({ name: projectName, description: "throwaway project for scripts/antigravity-parity-browser-check.mjs", type: "tool", path: dir, tasks_list: [] });
    if (!project?.id) throw new Error("could not create the throwaway project");
    const taskName = "Synthetic task for the antigravity parity check";
    const task = await db.createTask({ project_id: project.id, name: taskName, description: "verification fixture: nothing runs", status: "todo" });
    if (!task?.id) throw new Error("could not create the throwaway task");
    Object.assign(ctx, { taskId: task.id, taskName, projectName, workspace: dir });
    resetFake();

    const unavailable = async () => { throw new Error("not available in the antigravity parity check API"); };
    const ioStub = { emit() {}, on() {}, to() { return this; }, of() { return this; }, in() { return this; } };
    const localModelsUnavailable = async () => ({ status: 503, body: { error: "stand-in: LM Studio is not part of the antigravity parity check" } });
    const localModels = {
        panel: async () => ({
            active: null, selection: null, waiting: null,
            praxis: { reachable: false, error: "stand-in: the check API has no LM Studio or Praxis local-model state" },
            options: [], hidden: [], listing: { ok: false, url: "(not part of this check)", error: "stand-in: LM Studio is not part of this check" },
            restore: null, history: [], machine: { memoryBytes: 0 }, praxisResyncSeconds: 60,
        }),
        current: async () => ({ active: null, activeLabel: null, selected: null, selectionId: null, requestedAt: null, surface: null, waiting: false }),
        select: localModelsUnavailable, restore: localModelsUnavailable, apply: localModelsUnavailable,
    };
    const stampUser = (req, _res, next) => { req.user = { id: "local_user", role: "admin", is_service: false }; next(); };
    const served = [];
    const unknown = new Map();
    const unmounted = [];
    const mount = (label, build) => {
        try { return build(); } catch (err) { unmounted.push({ label, error: String(err.message || err) }); return null; }
    };

    const app = express();
    app.use(express.json({ limit: "50mb" }));
    app.use(stampUser);
    app.use((req, res, next) => {
        res.on("finish", () => { if (!req.path.startsWith("/__check")) served.push({ at: new Date().toISOString(), method: req.method, path: req.path, status: res.statusCode }); });
        next();
    });

    const check = express.Router();
    check.post("/registry/:variant", (req, res) => {
        if (!["fresh", "stale"].includes(req.params.variant)) return res.status(400).json({ error: "variant must be fresh or stale" });
        const body = writeRegistry(req.params.variant);
        modelRegistry.resetModelRegistryCache();
        return res.json({ variant: req.params.variant, generatedAt: body.generatedAt, antigravity: { stale: body.executors.antigravity.stale ?? null, fetchedAt: body.executors.antigravity.fetchedAt ?? null } });
    });
    check.get("/outbound", (_req, res) => res.json({ blocked: blockedOutbound, childProcesses }));
    check.get("/unknown", (_req, res) => res.json({ paths: [...unknown.entries()].map(([key, count]) => ({ key, count })) }));
    check.get("/served", (_req, res) => res.json({ served }));
    check.get("/registry-writes", (_req, res) => res.json({ writes: registryWrites }));
    app.use("/__check", check);

    app.use("/api/model-control", createRouter("model-control", () => require(path.join(ROOT, "server", "routes", "model-control"))({
        db, io: ioStub, syncModelSources: async () => ({ synced: 0, note: "stand-in: model sources are not synced in the antigravity parity check" }), callAI: unavailable, localModels,
    })));
    app.use("/api/praxis", createRouter("praxis-stream", () => require(path.join(ROOT, "server", "routes", "praxis-stream"))({ io: ioStub, pushService: null, db })));
    app.use("/api/usage-monitor", createRouter("usage-monitor", () => require(path.join(ROOT, "server", "routes", "usage-monitor"))()));
    const dispatchesRouter = mount("dispatches", () => require(path.join(ROOT, "server", "routes", "dispatches"))());
    if (dispatchesRouter) app.use("/api/dispatches", dispatchesRouter);
    const insight = mount("dispatch-insight", () => require(path.join(ROOT, "server", "routes", "dispatch-insight"))());
    // Reads only: the kill relay and other writes are not part of this check.
    if (insight) app.use("/api/dispatch-insight", (req, res, next) => (req.method === "GET" ? insight(req, res, next) : res.status(405).json({ error: "the antigravity parity check API serves dispatch-insight reads only" })));
    app.use("/api/task-evidence", createRouter("task-evidence", () => require(path.join(ROOT, "server", "routes", "task-evidence"))()));
    app.use("/api/task-progress", createRouter("task-progress", () => require(path.join(ROOT, "server", "routes", "task-progress"))()));
    app.use("/api/documents", createRouter("documents", () => require(path.join(ROOT, "server", "routes", "documents"))({ db, delivery: null })));
    const getProjectById = async (a, b) => ((b ?? a) === project.id ? project : null);
    const getAllProjects = async () => [project];
    // The shell's reachability probe and the home page's pulse, calendar and pins reads, as server/server.js mounts
    // them (pulse before the projects router, whose GET /:id would otherwise take /pulse).
    const healthRouter = mount("health", () => require(path.join(ROOT, "server", "routes", "health"))());
    if (healthRouter) app.use("/api/health", healthRouter);
    const pulseRouter = mount("project-pulse", () => require(path.join(ROOT, "server", "routes", "project-pulse"))({ PROJECT_ROOT: dir, getAllProjects, getProjectById }));
    if (pulseRouter) app.use("/api/projects", pulseRouter);
    const calendarRouter = mount("calendar", () => require(path.join(ROOT, "server", "routes", "calendar"))({ db }));
    if (calendarRouter) app.use("/api/calendar", calendarRouter);
    const projectsRouter = mount("projects", () => require(path.join(ROOT, "server", "routes", "projects"))({
        db, PROJECT_ROOT: dir, getProjectById, getAllProjects, scanProjects: async () => {}, callAI: unavailable,
        contextWindowFor: () => null, contextSync: { pullAndSyncFromGit: unavailable, verifyContextSync: unavailable },
        getRecentDispatches: dispatchesRouter?.listRecentDispatches,
    }));
    if (projectsRouter) {
        app.use("/api/projects", projectsRouter);
        app.get("/api/activity", projectsRouter.getActivityHandler);
        if (projectsRouter.getPinsHandler) app.get("/api/pins", projectsRouter.getPinsHandler);
    }
    const tasksRouter = mount("tasks", () => require(path.join(ROOT, "server", "routes", "tasks"))({
        db, PROJECT_ROOT: dir, getProjectById, getAllProjects, callAI: unavailable, validateInitiativeRequest: unavailable, pushService: null,
    }));
    if (tasksRouter) {
        app.use("/api/tasks", tasksRouter);
        app.use("/api/projects", tasksRouter);
    }
    // Stand-in for server/routes/settings.js GET /env, which reads the repo's .env (API keys): empty values here.
    app.get("/api/settings/env", (_req, res) => res.json({ PROJECT_ROOT: dir, GOOGLE_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", XAI_API_KEY: "", NEXUS_SERVICE_KEY: "" }));
    app.post("/api/settings/env", (_req, res) => res.status(405).json({ error: "the antigravity parity check API does not write settings" }));
    app.use((req, res) => {
        const key = `${req.method} ${req.path}`;
        unknown.set(key, (unknown.get(key) || 0) + 1);
        res.status(404).json({ error: `not served by the antigravity parity check API: ${key}` });
    });
    app.use((err, _req, res, _next) => {
        console.error("[check-api] route error:", err);
        if (!res.headersSent) res.status(500).json({ error: String(err.message || err) });
    });

    function createRouter(label, build) {
        const router = mount(label, build);
        return router || ((req, res) => res.status(503).json({ error: `${label} router could not be built in the check API` }));
    }

    const server = await listen(app);
    const apiPort = server.address().port;
    allowedPorts.add(apiPort);
    const api = `http://127.0.0.1:${apiPort}`;
    try {
        const call = async (method, p, body) => {
            const res = await fetch(`${api}${p}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(`${method} ${p} -> ${res.status} ${JSON.stringify(json)}`);
            return json;
        };
        const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
        const seed = async (row, completion) => {
            const { id } = await call("POST", "/api/dispatches", row);
            await call("PATCH", `/api/dispatches/${encodeURIComponent(id)}`, completion);
            return id;
        };
        // All three finished successfully: the key-aware dispatch gate counts only recent failures.
        const codexId = await seed(
            { task_id: task.id, project_id: project.id, kind: "dispatch", executor: "codex", model: "gpt-6.2-astra", session_id: "fixture-codex-session-0001", workspace: dir, started_at: ago(120) },
            { outcome: "success", output: "Synthetic Codex run (verification fixture).", completed_at: ago(100) },
        );
        const agyId = await seed(
            { task_id: task.id, project_id: project.id, kind: "dispatch", executor: "antigravity", model: "Gemini 4 Neon (High)", session_id: "fixture-agy-session-0001", workspace: dir, started_at: ago(30) },
            { outcome: "success", output: "Synthetic Antigravity run (verification fixture).", completed_at: ago(25) },
        );
        const qaId = await seed(
            { task_id: `qa--${task.id}`, project_id: project.id, kind: "dispatch", executor: "antigravity", model: "Claude Opus 5.5 (High)", session_id: "fixture-agy-qa-session-0001", workspace: dir, started_at: ago(20) },
            { outcome: "success", output: "QA pass: synthetic review written for the antigravity parity check.", completed_at: ago(15) },
        );
        console.log(`CHECK_READY ${JSON.stringify({
            api, praxis, apiPort, praxisPort, dir, dbPath: process.env.NEXUS_DB_PATH, registryPath, registrySource: REGISTRY_SOURCE,
            serverRoot: ROOT, projectId: project.id, projectName, taskId: task.id, taskName,
            dispatchIds: { codex: codexId, antigravity: agyId, qa: qaId }, staleReason: STALE_REASON, bestFreeSeat: BEST_FREE_SEAT, unmounted,
        })}`);
    } catch (err) {
        console.error(err);
        server.close();
        process.exit(1);
    }
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
