#!/usr/bin/env node
/**
 * Stand-in fidelity check (task f7c2a738, 2026-12-10). The browser check's stand-in Praxis
 * (dashboard/scripts/antigravity-parity-check-api.cjs) answers the Model Control ladder
 * (GET and PUT /api/models/ladder-settings), the Model Status board (GET /api/models/status), the usage reply
 * (GET /api/usage/state) and the council benches (GET /api/council/benches) from its own copy of Praxis's rules.
 * This runs that stand-in and Praxis's own code (praxis-side.mts: Praxis's ladder route itself, on a loopback port, and
 * the functions behind the other three replies) on the same registry, sends both the same ladder save, and compares
 * every field the dashboard reads from those replies. Cases:
 *   1. a ladder never saved: every position on the starting assignment, and marked so;
 *   2. Antigravity's gemini-4-neon as position 1's first choice, "auto" behind it;
 *   3. a registry whose Codex list has no GPT Luna, ladder never saved, so "auto" behind position 1 names no model;
 *   4. GPT Luna first at position 1, and Opus at position 3 with gemini-4-neon as its hand-picked fallback;
 *   5. a save that names only position 1, which both refuse whole, leaving the ladder never saved;
 *   6. gemini-4-neon first at position 4 with "auto" behind it, the save the browser check's step A4 makes.
 * A save sends all five positions, as the dashboard does (dashboard/src/components/model-ladder-settings.tsx): the
 * positions of the never-saved ladder with the case's changes. Both sides start from the stand-in's state: the last agy
 * quota read failed a minute ago and no reading is current, and OpenRouter's catalog, read a minute ago, names no free
 * model, so the council's best-free seat has none today (Praxis's side gets that catalog as data/openrouter-catalog.json,
 * one model priced "paid"; with no catalog read at all Praxis would name its hand-kept roster's first model).
 *
 *   node docs/reviews/2026-12-10-antigravity-parity-evidence/stand-in-fidelity/compare.mjs
 *
 * Env: PRAXIS_ROOT (default: the Praxis checkout beside this repo), CHECK_REGISTRY_SOURCE (default: Praxis's
 * data/model-registry.json, only read). Children run without variables whose names contain KEY, TOKEN, SECRET,
 * PASSWORD or CREDENTIAL. Everything is written under one temp dir, removed at the end. Exits 1 on any difference.
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const here = path.dirname(fileURLToPath(import.meta.url));
const NEXUS = path.resolve(here, "../../../..");
const PRAXIS = path.resolve(process.env.PRAXIS_ROOT || path.join(NEXUS, "..", "Praxis"));
const REGISTRY = process.env.CHECK_REGISTRY_SOURCE || "/Volumes/Projects/Praxis/data/model-registry.json";
const STAND_IN = path.join(NEXUS, "dashboard/scripts/antigravity-parity-check-api.cjs");
const TSX = path.join(PRAXIS, "node_modules/.bin/tsx");
const childEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i.test(name)));

const withoutLuna = (r) => ({ ...r, executors: { ...r.executors, codex: { ...r.executors.codex, models: r.executors.codex.models.filter((m) => !/luna/.test(m.id)) } } });
const NEON = "cli:antigravity/gemini-4-neon";
const CASES = [
    { name: "a ladder never saved" },
    { name: "gemini-4-neon first at position 1", edit: { 1: { model: NEON, fallback: "auto" } } },
    { name: "Codex lists no GPT Luna, ladder never saved", registry: withoutLuna },
    { name: "GPT Luna first at 1; Opus at 3 with gemini-4-neon as its fallback", edit: { 1: { model: "gpt-6-luna", fallback: "auto" }, 3: { model: "claude-opus-5-5", fallback: NEON } } },
    { name: "a save naming only position 1 is refused", partial: { 1: { model: NEON, fallback: "auto" } } },
    { name: "gemini-4-neon first at position 4, as step A4 saves it", edit: { 4: { model: NEON, fallback: "auto" } } },
];

const sortKeys = (o) => Object.fromEntries(Object.entries(o ?? {}).sort(([a], [b]) => a.localeCompare(b)));
// A field left out reads as "(absent)", not as null: the dashboard reads some of them differently (Automatic with no
// model named is plain "Automatic" when Praxis did not say, and "none" when Praxis said null).
const ABSENT = "(absent)";
const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o != null && Object.hasOwn(o, k) ? o[k] : ABSENT]));
/** A picked value for the summary lines: null when absent or null. */
const said = (v) => (v === ABSENT ? null : v ?? null);
/**
 * The fields the dashboard reads: the ladder card (dashboard/src/components/model-ladder-settings.tsx), Model Status
 * (dashboard/src/lib/model-status.ts types), the usage panel's Antigravity quota note
 * (dashboard/src/components/usage-routing-panel.tsx) and the council seat menus
 * (dashboard/src/components/council-bench-controls.tsx). Times are left out, except how long ago the last agy quota
 * read was tried, in whole minutes when the reply was read.
 */
function project({ saveError, ladder: v, status: s, usage: u, benches: b, readAt }) {
    const agy = u?.families?.antigravity;
    return {
        saveError: saveError ?? null,
        positions: v.positions.map((p) => ({ position: Number(p.position), ...pick(p, ["model", "fallback", "resolvedFallback", "fallbackGap", "thinkingLevel", "starting"]) })),
        models: [...v.models].sort(),
        modelsByPosition: sortKeys(v.modelsByPosition),
        labels: sortKeys(v.labels),
        providers: sortKeys(v.providers),
        classes: sortKeys(v.classes),
        automaticFallbacks: sortKeys(v.automaticFallbacks),
        automaticFallbackGaps: sortKeys(v.automaticFallbackGaps),
        antigravityAutomaticFallbacks: sortKeys(v.antigravityAutomaticFallbacks),
        notices: v.notices,
        statusModels: s.models.map((r) => pick(r, ["model", "family", "executor", "tiers", "state", "reason", "releasesAt", "lastHitAt", "releaseTarget", "releaseIsFamilyWide", "isScorer", "todayEvents", "todayTokens"])),
        statusFamilies: s.families.map((f) => pick(f, ["family", "executor", "available", "reason", "suspendedUntil", "allModelsCooling", "usedPercent", "windowMinutes", "quotaResetsAt", "releaseTarget"])),
        statusLadder: s.ladder.map((r) => pick(r, ["tier", "executor", "model", "thinkingLevel", "nominal", "substituted", "dispatchable"])),
        statusAntigravity: s.antigravity ? {
            ...pick(s.antigravity, ["executor", "available", "reason", "suspendedUntil", "releaseTarget", "quotaRereadSeconds"]),
            models: s.antigravity.models.map((m) => pick(m, ["model", "label", "tiers", "quotaHeld", "reason", "resumesAt", "quotaNote"])),
        } : null,
        statusScorer: pick(s.scorer, ["model", "mode", "reachable"]),
        anySuspended: s.anySuspended,
        usageAntigravity: {
            ...pick(agy, ["rateLimits", "meterStatus", "probeStatus", "nearestSignal", "meterNote", "lastObservedAt"]),
            lastAttemptMinutesAgo: typeof agy?.lastAttemptAt === "number" ? Math.round((readAt - agy.lastAttemptAt) / 60_000) : null,
        },
        councilSeats: b.catalog.cli.map((seat) => pick(seat, ["id", "kind", "label", "model"])),
        councilApiSeats: b.catalog.openrouter.map((seat) => pick(seat, ["id", "kind", "label", "model"])),
    };
}

/** Starts the stand-in, sends the case's save (built from its never-saved ladder), reads every reply, stops it. */
async function standIn(registryFile, tmp, c) {
    const child = spawn(process.execPath, [STAND_IN], { env: { ...childEnv, TMPDIR: tmp, CHECK_REGISTRY_SOURCE: registryFile }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stderr.on("data", (d) => { err += d; });
    try {
        const ready = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`the stand-in did not start in 60 s: ${err.slice(-600)}`)), 60_000);
            child.stdout.on("data", (d) => {
                out += d;
                const m = /CHECK_READY (\{.*\})\n/.exec(out);
                if (m) { clearTimeout(timer); resolve(JSON.parse(m[1])); }
            });
            child.on("exit", (code) => { clearTimeout(timer); reject(new Error(`the stand-in exited (${code}): ${err.slice(-600)}`)); });
        });
        const call = async (method, route, body, allow = []) => {
            const res = await fetch(`${ready.praxis}${route}`, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) });
            if (!res.ok && !allow.includes(res.status)) throw new Error(`${method} ${route}: ${res.status} ${await res.text()}`);
            return { status: res.status, body: await res.json() };
        };
        let body = null;
        let saveError = null;
        if (c.edit) {
            const fresh = (await call("GET", "/api/models/ladder-settings")).body;
            body = { positions: { ...Object.fromEntries(fresh.positions.map((p) => [String(p.position), { model: p.model, fallback: p.fallback }])), ...c.edit } };
            await call("PUT", "/api/models/ladder-settings", body);
        } else if (c.partial) {
            body = { positions: c.partial };
            const refused = await call("PUT", "/api/models/ladder-settings", body, [400]);
            if (refused.status !== 400) throw new Error(`the stand-in took a save naming only ${Object.keys(c.partial).join(", ")}: ${refused.status}`);
            saveError = refused.body.error;
        }
        const reply = {
            saveError,
            ladder: (await call("GET", "/api/models/ladder-settings")).body,
            status: (await call("GET", "/api/models/status")).body,
            usage: (await call("GET", "/api/usage/state")).body,
            benches: (await call("GET", "/api/council/benches")).body,
            readAt: Date.now(),
        };
        return { body, reply };
    } finally {
        child.removeAllListeners("exit");
        if (child.exitCode === null && child.signalCode === null) {
            const exited = new Promise((resolve) => child.once("exit", resolve));
            child.kill("SIGTERM");
            await exited;
        }
    }
}

function praxis(dataDir, body) {
    const out = execFileSync(TSX, [path.join(here, "praxis-side.mts")], {
        env: { ...childEnv, PRAXIS_ROOT: PRAXIS, PRAXIS_DATA_DIR: dataDir, ...(body ? { PRAXIS_LADDER_SAVE: JSON.stringify(body) } : {}) },
        encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
    });
    const line = out.split("\n").reverse().find((l) => l.startsWith('{"saveError"'));
    if (!line) throw new Error(`praxis-side.mts printed no result: ${out.slice(-600)}`);
    return { ...JSON.parse(line), readAt: Date.now() };
}

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "agy-stand-in-fidelity-")));
let same = 0;
try {
    const source = JSON.parse(fs.readFileSync(REGISTRY, "utf8"));
    const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
    const changed = (cwd, ...paths) => git(cwd, "status", "--porcelain", "--", ...paths).split("\n").filter(Boolean).length;
    const blob = (file) => {
        const rel = path.relative(NEXUS, file);
        return `${rel}, git blob ${git(NEXUS, "hash-object", rel)} (${changed(NEXUS, rel) ? "not committed" : "as committed at the Nexus head"})`;
    };
    const praxisChanges = changed(PRAXIS);
    console.log(`Praxis: ${PRAXIS} (${git(PRAXIS, "log", "-1", "--format=%h %s")}; ${praxisChanges ? `${praxisChanges} paths not committed` : "no uncommitted changes"})`);
    console.log(`Nexus: ${NEXUS} (${git(NEXUS, "log", "-1", "--format=%h %s")})`);
    console.log(`Stand-in: ${blob(STAND_IN)}`);
    console.log(`Praxis side: ${blob(path.join(here, "praxis-side.mts"))}`);
    console.log(`This script: ${blob(fileURLToPath(import.meta.url))}`);
    console.log(`Registry: ${REGISTRY}, generated ${source.generatedAt}`);
    for (const [i, c] of CASES.entries()) {
        const dir = path.join(root, `case-${i + 1}`);
        const tmp = path.join(dir, "tmp");
        const data = path.join(dir, "praxis-data");
        fs.mkdirSync(tmp, { recursive: true });
        fs.mkdirSync(data, { recursive: true });
        const registryFile = path.join(data, "model-registry.json");
        fs.writeFileSync(registryFile, JSON.stringify((c.registry ?? ((r) => r))(source), null, 2));
        // The shape src/llm/openrouter-free.ts writeDiskCatalog writes and readDiskCatalog reads.
        fs.writeFileSync(path.join(data, "openrouter-catalog.json"), JSON.stringify({ fetchedAt: Date.now() - 60_000, verdicts: { "stand-in/paid-model": "paid" }, prices: {}, contexts: {}, freeLane: [] }, null, 2));
        const fromStandIn = await standIn(registryFile, tmp, c);
        const b = project(fromStandIn.reply);
        const a = project(praxis(data, fromStandIn.body));
        const differing = Object.keys(a).filter((k) => !isDeepStrictEqual(a[k], b[k]));
        console.log(`\nCase ${i + 1}, ${c.name}: ${differing.length ? `DIFFERS in ${differing.join(", ")}` : `identical in all ${Object.keys(a).length} fields`}`);
        if (fromStandIn.body) console.log(`  save sent to both: ${JSON.stringify(fromStandIn.body)}`);
        if (a.saveError) console.log(`  refused: ${a.saveError}`);
        for (const p of a.positions) console.log(`  position ${p.position}: ${p.model}${p.starting ? " (starting assignment)" : ""}, fallback ${p.fallback} -> ${p.resolvedFallback}${said(p.fallbackGap) ? ` (${p.fallbackGap})` : ""}, ${p.thinkingLevel}`);
        console.log(`  "auto" behind an Antigravity pick: ${JSON.stringify(a.antigravityAutomaticFallbacks)}`);
        console.log(`  Model Status rows: ${a.statusModels.map((r) => `${r.model}[${r.tiers.join(",")}]`).join(" ")}${a.statusAntigravity ? `; Antigravity ${a.statusAntigravity.models.map((m) => `${m.model}[${m.tiers.join(",")}] quota note: ${said(m.quotaNote) ?? "none"}`).join(" ")}` : ""}`);
        console.log(`  usage, Antigravity: probe ${a.usageAntigravity.probeStatus}, meter ${a.usageAntigravity.meterStatus}, last read tried ${a.usageAntigravity.lastAttemptMinutesAgo} min ago`);
        console.log(`  council seats: ${a.councilSeats.map((s) => s.id).join(" ")}`);
        if (a.notices.length) console.log(`  notices: ${a.notices.join(" | ")}`);
        for (const k of differing) console.log(`  ${k}\n    Praxis:   ${JSON.stringify(a[k])}\n    stand-in: ${JSON.stringify(b[k])}`);
        if (!differing.length) same++;
    }
    console.log(`\nRESULT: the stand-in matches Praxis in ${same} of ${CASES.length} cases`);
} finally {
    fs.rmSync(root, { recursive: true, force: true });
}
process.exit(same === CASES.length ? 0 : 1);
