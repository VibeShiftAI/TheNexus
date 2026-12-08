#!/usr/bin/env node
/**
 * Real-browser check of the archived duplicate module design record (task
 * 472b1785, 2026-12-08, contract docs/contracts/document-review-deliverables.md
 * §16), on a sqlite3 `.backup` copy of the live database so it reads the real
 * records as they are and writes only to the copy:
 *
 *   - the check API of scripts/archive-check-api.cjs (the real documents
 *     router on CHECK_DB);
 *   - `next start` of a dist dir built against that API;
 *   - headless Chrome over the DevTools protocol, with every request to the
 *     live cockpit (:3000, :4000) refused and counted.
 *
 * Checks, in order: the archive as the API reports it (gone from the lists,
 * the stored revision and history kept, the record that stands names it); the
 * runtime route refuses Robert's instruction for any other record; the
 * archived record's page (desktop and 390x844 phone) says it is archived and
 * links the record that stands; that record's page lists it; Reviews leaves
 * it out; Restore on its page brings it back as it was (the copy only), into
 * Reviews again; and the instruction never archives it a second time.
 *
 *   sqlite3 /Volumes/Projects/TheNexus/nexus.db ".backup '/scratch/copy.db'"
 *   (cd dashboard && NEXT_DIST_DIR=.next-verify NEXT_PUBLIC_API_URL=http://127.0.0.1:4299 npm run build)
 *   CHECK_DB=/scratch/copy.db CHECK_DIST=.next-verify node scripts/archive-browser-check.mjs
 *
 * Env: CHECK_DB and CHECK_DIST (required); CHECK_WEB_DIR (the dashboard dir
 * holding CHECK_DIST; default this dashboard); CHECK_API_PORT (4299, must
 * match the build); CHECK_WEB_PORT (3299); CHECK_ARCHIVED, CHECK_STANDING,
 * CHECK_MESSAGE_REF, CHECK_QUOTE (default: the a9135272 archive);
 * CHECK_OUT (default a fresh temp dir); CHECK_CHROME. Writes <out>/*.png and
 * <out>/report.json; exits 1 on any failed check.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DASHBOARD = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WEB_DIR = resolve(process.env.CHECK_WEB_DIR || DASHBOARD);
const CHROME = [process.env.CHECK_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/usr/bin/google-chrome", "/usr/bin/chromium"]
    .filter(Boolean).find((p) => existsSync(p));
if (!CHROME) { console.error("No Chrome binary found; set CHECK_CHROME."); process.exit(2); }
if (!process.env.CHECK_DB) { console.error("CHECK_DB=<a sqlite3 .backup copy of the Nexus database> is required."); process.exit(2); }
const DIST = process.env.CHECK_DIST;
if (!DIST || !existsSync(join(WEB_DIR, DIST))) { console.error("CHECK_DIST=<dist dir built against the check API> is required."); process.exit(2); }
// 4299 and 3299: the ports this check's build and server use (free test ports; 4000 and 3000 are the live cockpit).
const API_PORT = Number(process.env.CHECK_API_PORT || 4299);
const WEB_PORT = Number(process.env.CHECK_WEB_PORT || 3299);
const API = `http://127.0.0.1:${API_PORT}`;
const BASE = `http://127.0.0.1:${WEB_PORT}`;
// The archive this task recorded (contract §16.5).
const ARCHIVED = process.env.CHECK_ARCHIVED || "a9135272-c9ed-406f-a748-2908a3708b89";
const STANDING = process.env.CHECK_STANDING || "5966f3d9-b4a1-49cf-b76d-7c060884ae98";
const MESSAGE_REF = process.env.CHECK_MESSAGE_REF || "nexus://conversation/13040ee4-c94c-45d6-a842-86c97003087a/message/b073a7c6-0e88-4030-b040-477c97be8322";
const QUOTE = process.env.CHECK_QUOTE || "yes archive and push please";
const OUT = resolve(process.env.CHECK_OUT || mkdtempSync(join(tmpdir(), "nexus-archive-check-")));
mkdirSync(OUT, { recursive: true });
/** Robert's phone class, as the other dashboard checks use it. */
const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, mobile: true };
const DESKTOP = { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false };
/**
 * Failure bounds, never waits: every wait below returns the moment its condition holds, and report.json records
 * how long each took (boots under step "boot"). They are set far above what this stack took on 2026-12-08 (the
 * kept run's report.json in docs/reviews/2026-12-08-archive-duplicate-record-evidence): the slowest page wait was
 * 165 ms and each boot (the check API on a 1.1 GB copy, `next start`, Chrome) under 300 ms, so reaching either
 * bound means something is broken, not slow.
 */
const BOOT_BOUND_MS = 60_000;
const PAGE_BOUND_MS = 30_000;

const children = [];
async function stopAll() {
    await Promise.all(children.map((child) => new Promise((done) => {
        if (child.exitCode !== null || child.signalCode !== null) return done();
        child.once("close", done);
        try { process.kill(-child.pid, "SIGTERM"); } catch { try { child.kill("SIGTERM"); } catch { done(); } }
    })));
}

const failures = [];
const passes = [];
const waits = [];
let step = "start";
const check = (ok, message) => {
    (ok ? passes : failures).push(`${step}: ${message}`);
    console.log(`  ${ok ? "ok  " : "FAIL"} ${step}: ${message}`);
    return ok;
};

/** Start a child in its own process group and resolve with the first output line matching `ready`; a child that exits first fails the run. */
function startChild(label, command, args, options, ready) {
    const child = spawn(command, args, { ...options, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    const started = Date.now();
    return new Promise((resolveReady, reject) => {
        let out = "";
        let isReady = false;
        const timer = setTimeout(() => reject(new Error(`${label} did not report ready within ${BOOT_BOUND_MS} ms:\n${out.slice(-2000)}`)), BOOT_BOUND_MS);
        const onData = (chunk) => {
            if (isReady) return;
            out += chunk;
            const match = out.match(ready);
            if (match) { isReady = true; clearTimeout(timer); waits.push({ step: "boot", label, ms: Date.now() - started }); resolveReady(match); }
        };
        child.stdout.on("data", onData);
        child.stderr.on("data", onData);
        child.on("exit", (code) => { clearTimeout(timer); reject(new Error(`${label} exited (${code}) before it was ready:\n${out.slice(-2000)}`)); });
    });
}

let ws = null;
let exitCode = 0;
const blocked = [];
const exceptions = [];
const browserWrites = [];
try {
    // 1. The check API on the copy.
    step = "boot";
    const apiReady = await startChild("the check API", process.execPath, [join(DASHBOARD, "scripts", "archive-check-api.cjs")],
        { cwd: DASHBOARD, env: { ...process.env, CHECK_DB: process.env.CHECK_DB, CHECK_API_PORT: String(API_PORT) } }, /^CHECK_READY (\{.*\})$/m);
    const runtimeKey = JSON.parse(apiReady[1]).runtimeKey;
    // 2. The dashboard from the dist dir built against that API.
    await startChild("next start", process.execPath, [join(WEB_DIR, "node_modules", "next", "dist", "bin", "next"), "start", "-p", String(WEB_PORT), "-H", "127.0.0.1"],
        { cwd: WEB_DIR, env: { ...process.env, NEXT_DIST_DIR: DIST } }, /Ready in/);
    // 3. Headless Chrome; it prints its DevTools endpoint once listening.
    const profile = mkdtempSync(join(tmpdir(), "nexus-archive-check-profile-"));
    const chromeReady = await startChild("Chrome", CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--disable-gpu", "--hide-scrollbars", `--window-size=${DESKTOP.width},${DESKTOP.height}`, "about:blank"],
        {}, /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
    const target = await (await fetch(`http://127.0.0.1:${chromeReady[1]}/json/new?about:blank`, { method: "PUT" })).json();
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r, reject) => { ws.onopen = r; ws.onerror = reject; });

    let nextId = 0;
    const pending = new Map();
    const methods = new Map();
    let restoreRequestId = null;
    const send = (method, params = {}) => new Promise((r) => { const id = ++nextId; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
    ws.onmessage = (event) => {
        const m = JSON.parse(event.data);
        if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
        if (m.method === "Fetch.requestPaused") {
            // The live cockpit is never reached from this check.
            blocked.push({ step, url: m.params.request.url.replace(/\?.*$/, "") });
            send("Fetch.failRequest", { requestId: m.params.requestId, errorReason: "BlockedByClient" });
        }
        if (m.method === "Network.requestWillBeSent") {
            const { method, url } = m.params.request;
            methods.set(m.params.requestId, method);
            if (method !== "GET" && url.includes("/api/")) browserWrites.push({ step, method, path: new URL(url).pathname });
            if (method === "POST" && new URL(url).pathname === `/api/documents/${ARCHIVED}/restore`) restoreRequestId = m.params.requestId;
        }
        if (m.method === "Runtime.exceptionThrown") exceptions.push(`${step}: ${m.params.exceptionDetails?.exception?.description?.slice(0, 300) || m.params.exceptionDetails?.text}`);
    };
    await send("Page.enable");
    await send("Runtime.enable");
    await send("Network.enable");
    await send("Fetch.enable", { patterns: ["http://localhost:4000/*", "http://127.0.0.1:4000/*", "http://localhost:3000/*", "http://127.0.0.1:3000/*", "ws://localhost:4000/*", "ws://127.0.0.1:4000/*"].map((urlPattern) => ({ urlPattern })) });
    await send("Emulation.setDeviceMetricsOverride", DESKTOP);

    const evalJs = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.result?.value;
    /** Wait in the page, frame by frame, until `predicate` holds (bounded by PAGE_BOUND_MS); records how long it took. */
    async function waitFor(predicate, label, boundMs = PAGE_BOUND_MS) {
        const ms = await evalJs(`new Promise((done) => { const start = performance.now(); const tick = () => { let ok = false; try { ok = !!(${predicate}); } catch { ok = false; }
            if (ok) return done(Math.round(performance.now() - start)); if (performance.now() - start > ${boundMs}) return done(-1); requestAnimationFrame(tick); }; tick(); })`);
        waits.push({ step, label, ms });
        return ms >= 0 ? true : check(false, `timed out after ${boundMs} ms waiting for ${label}`);
    }
    /** Two painted frames after the condition: what a still captures is what was rendered. */
    const painted = () => evalJs("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))");
    const STYLED = "[...document.querySelectorAll('link[rel=stylesheet]')].every((l) => l.sheet) && getComputedStyle(document.body).backgroundColor !== 'rgba(0, 0, 0, 0)'";
    async function shot(name) {
        await waitFor(STYLED, "every stylesheet applied before the still");
        await painted();
        const s = await send("Page.captureScreenshot", { format: "png" });
        if (s.result?.data) writeFileSync(join(OUT, `${name}.png`), Buffer.from(s.result.data, "base64"));
        check(Boolean(s.result?.data) && await evalJs(STYLED), `still ${name}.png captured with styles applied`);
        check(!(await evalJs("/Nexus unreachable/.test(document.body.innerText)")), `still ${name}.png has no connection banner over the page`);
    }
    async function navigate(path) {
        await send("Page.navigate", { url: `${BASE}${path}` });
        await waitFor(`location.pathname === ${JSON.stringify(path.replace(/\?.*$/, ""))} && document.readyState === 'complete'`, `${path} loaded`);
    }
    async function viewport(metrics) {
        await send("Emulation.setDeviceMetricsOverride", metrics);
        await waitFor(`window.innerWidth === ${metrics.width}`, `a ${metrics.width}px viewport`);
        await painted();
    }
    const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
    const text = (sel) => evalJs(`${q(sel)}?.textContent ?? null`);
    const apiJson = async (path, init) => { const res = await fetch(`${API}${path}`, init); return { status: res.status, json: await res.json() }; };
    const runtimeArchive = (id, standing) => apiJson(`/api/documents/${id}/archive`, {
        method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${runtimeKey}` },
        body: JSON.stringify({ standing_document_id: standing, instruction: { message_ref: MESSAGE_REF, quote: QUOTE }, task_id: "472b1785-7ba8-4d5e-a503-a7f5a423bef3" }),
    });
    /** Every listed id for a query, paged with the server's own total (no row cap). */
    async function listedIds(query) {
        const ids = [];
        let total = null;
        // 200: the largest page the documents list accepts (server/routes/documents.js PAGE.max).
        for (let offset = 0; total === null || offset < total; offset += 200) {
            const page = (await apiJson(`/api/documents?limit=200&offset=${offset}&${query}`)).json;
            total = page.total;
            ids.push(...page.documents.map((d) => d.id));
            if (!page.documents.length) break;
        }
        return { ids, total };
    }

    // The archive as the API reports it.
    step = "01-api-archived";
    const archived = (await apiJson(`/api/documents/${ARCHIVED}`)).json;
    const title = archived.document?.title;
    check(archived.archive?.in_force === true && archived.archive?.standing?.document_id === STANDING, `GET ${ARCHIVED.slice(0, 8)} reports the archive in force with ${STANDING.slice(0, 8)} standing`);
    check(archived.archive?.instruction?.message_ref === MESSAGE_REF && archived.archive?.instruction?.quote === QUOTE, "the archive keeps Robert's cited instruction");
    check(archived.file_state === "archived" && archived.reviewable?.reason === "archived", "the record is frozen: file not read, not reviewable");
    check(Boolean(archived.revision?.id) && archived.revision.id === archived.archive?.previous?.current_revision_id, `its stored revision ${archived.revision?.id?.slice(0, 8)} is the one the archive recorded`);
    const history = (await apiJson(`/api/documents/${ARCHIVED}/history`)).json;
    check(history.revisions?.length === archived.archive?.previous?.revision_count && history.registrations?.length >= 1, `history kept: ${history.revisions?.length} revision(s), ${history.registrations?.length} registration(s)`);
    const all = await listedIds("status=all");
    check(!all.ids.includes(ARCHIVED) && all.ids.includes(STANDING) && all.ids.length === all.total, `the full list (${all.total} documents, every page read) leaves it out and keeps the record that stands`);
    const byTitle = await listedIds(`status=all&q=${encodeURIComponent(title)}`);
    check(!byTitle.ids.includes(ARCHIVED) && byTitle.ids.includes(STANDING), `a search for its title finds only the record that stands (${byTitle.total} result(s))`);
    const standing = (await apiJson(`/api/documents/${STANDING}`)).json;
    check(standing.archive === null && standing.archived_records?.some((r) => r.document_id === ARCHIVED), "the record that stands is not archived and lists the archived record");

    // The runtime route acts only on what Robert's instruction names.
    step = "02-api-instruction-scope";
    const swap = await runtimeArchive(STANDING, ARCHIVED);
    check(swap.status >= 400, `archiving the record that stands with his instruction is refused: ${swap.status} ${swap.json.code}`);
    const other = all.ids.find((id) => id !== STANDING && id !== ARCHIVED);
    const otherTry = await runtimeArchive(other, STANDING);
    check(otherTry.status === 403 && otherTry.json.code === "record_not_named", `archiving another record (${other?.slice(0, 8)}) with it is refused: ${otherTry.status} ${otherTry.json.code}`);
    check((await apiJson(`/api/documents/${STANDING}`)).json.archive === null && (await apiJson(`/api/documents/${other}`)).json.archive === null, "neither was archived");

    // The archived record's page.
    step = "03-archived-page";
    await navigate(`/documents/${ARCHIVED}`);
    await waitFor(`!!${q("[data-archive-banner]")}`, "the archive banner");
    const banner = await text("[data-archive-banner]");
    check(/This record is archived/.test(banner || "") && /Nothing was deleted/.test(banner || ""), "the banner says it is archived and nothing was deleted");
    check((await evalJs(`${q(`[data-archive-standing-link="${STANDING}"]`)}?.getAttribute('href')`)) === `/documents/${STANDING}`, "the record that stands is a link to its page");
    check((await text("[data-archive-instruction]"))?.includes(`“${QUOTE}”`), "the banner quotes Robert's instruction");
    check(Boolean(await text('[data-review-closed="archived"]')), "the review panel says no review can start on it");
    check(!(await text("main"))?.includes("Move to review queue"), "no Move to review queue action");
    await shot("03-archived-desktop");
    await viewport(PHONE);
    await evalJs("window.scrollTo(0, 0)");
    const fits = await evalJs(`(() => { const b = ${q("[data-archive-banner]")}.getBoundingClientRect(); const l = ${q(`[data-archive-standing-link="${STANDING}"]`)}.getBoundingClientRect();
        return { banner: [Math.round(b.left), Math.round(b.right)], link: [Math.round(l.left), Math.round(l.right)], overflow: document.documentElement.scrollWidth - window.innerWidth }; })()`);
    check(fits && fits.banner[0] >= 0 && fits.banner[1] <= PHONE.width && fits.link[1] <= PHONE.width && fits.overflow <= 0, `phone: the banner and link fit the ${PHONE.width}px width (${JSON.stringify(fits)})`);
    await evalJs(`${q("[data-archive-banner]")}.scrollIntoView({ block: 'start' })`);
    await painted();
    for (const [sel, label] of [[`[data-archive-standing-link="${STANDING}"]`, "the link to the record that stands"], ["[data-archive-restore]", "Restore"]]) {
        const seen = await evalJs(`(() => { const el = ${q(sel)}; const r = el.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return { top: Math.round(r.top), bottom: Math.round(r.bottom), topmost: !!top && (top === el || el.contains(top)) }; })()`);
        check(seen && seen.top >= 0 && seen.bottom <= PHONE.height && seen.topmost, `phone: ${label} is on screen and topmost at its centre (${JSON.stringify(seen)})`);
    }
    check(!(await evalJs("/Nexus unreachable/.test(document.body.innerText)")), "phone: no connection banner covers the page");
    await shot("03-archived-phone");
    await viewport(DESKTOP);

    // The record that stands lists it.
    step = "04-standing-page";
    await navigate(`/documents/${STANDING}`);
    await waitFor(`!!${q("[data-archived-records]")}`, "the archived-records notice");
    check((await evalJs(`${q(`[data-archived-record-link="${ARCHIVED}"]`)}?.getAttribute('href')`)) === `/documents/${ARCHIVED}`, "it links the archived record");
    check(!(await evalJs(`!!${q("[data-archive-banner]")}`)), "it carries no archive banner");
    await shot("04-standing-desktop");

    // Reviews leaves it out.
    step = "05-reviews-archived";
    const reviews = `/documents?status=all&q=${encodeURIComponent(title)}`;
    await navigate(reviews);
    await waitFor(`!!${q(`[data-document-id="${STANDING}"]`)}`, "the record that stands in Reviews");
    check(!(await evalJs(`!!${q(`[data-document-id="${ARCHIVED}"]`)}`)), "Reviews does not list the archived record");
    await shot("05-reviews-while-archived");

    // Restore from its page (writes to the copy only).
    step = "06-restore";
    const before = (await apiJson(`/api/documents/${ARCHIVED}`)).json;
    await navigate(`/documents/${ARCHIVED}`);
    await waitFor(`!!${q("[data-archive-restore]")}`, "the Restore button");
    const hit = await evalJs(`(() => { const el = ${q("[data-archive-restore]")}; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect();
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); const ok = !!top && (top === el || el.contains(top)); if (ok) el.click(); return ok; })()`);
    check(hit, "Restore is the topmost element at its centre and was clicked");
    await waitFor(`!${q("[data-archive-banner]")} && !!document.querySelector('article')`, "the page without the banner");
    const response = restoreRequestId ? JSON.parse((await send("Network.getResponseBody", { requestId: restoreRequestId })).result?.body || "null") : null;
    check(response?.restored_as_it_was === true && Array.isArray(response?.changed_since_archive) && response.changed_since_archive.length === 0, "the restore response says it is back as it was");
    check(response?.archive?.restored_authority === "operator_credential", `restored on the operator proof (${response?.archive?.restored_authority})`);
    const after = (await apiJson(`/api/documents/${ARCHIVED}`)).json;
    check(after.archive === null && after.archive_history?.[0]?.restored_at, "the record is no longer archived; its archive history shows the restore");
    check(JSON.stringify(after.document) === JSON.stringify(before.document) && after.revision?.id === before.revision?.id, "the document row and its current revision are exactly as before");
    await shot("06-restored-desktop");

    step = "07-reviews-restored";
    await navigate(reviews);
    await waitFor(`!!${q(`[data-document-id="${ARCHIVED}"]`)} && !!${q(`[data-document-id="${STANDING}"]`)}`, "both records in Reviews");
    check(true, "Reviews lists the restored record again beside the record that stands");
    check((await listedIds("status=all")).ids.includes(ARCHIVED), "the API list includes it again");
    await shot("07-reviews-after-restore");

    step = "08-instruction-used";
    const again = await runtimeArchive(ARCHIVED, STANDING);
    check(again.status === 409 && again.json.code === "instruction_used", `the same instruction does not archive it again after the restore: ${again.status} ${again.json.code}`);

    step = "09-isolation";
    check(exceptions.length === 0, `no uncaught page exceptions${exceptions.length ? `: ${exceptions.join(" | ")}` : ""}`);
    check(browserWrites.every((w) => w.path === `/api/documents/${ARCHIVED}/restore`), `the browser's only write was the restore (${browserWrites.length})`);
    const asked = (await apiJson("/check/requests")).json.requests.filter((r) => r.path.startsWith("/api/") && !r.path.startsWith("/api/documents") && r.path !== "/api/health");
    console.log(`  info: other /api paths the page asked the check API for (answered 404): ${[...new Set(asked.map((r) => `${r.method} ${r.path}`))].join(", ") || "none"}`);
    console.log(`  info: requests to the live cockpit refused in the browser: ${blocked.length}`);
    writeFileSync(join(OUT, "requests.json"), `${JSON.stringify({ other_api_paths: asked, live_cockpit_refused: blocked }, null, 2)}\n`);
} catch (err) {
    check(false, `unexpected error: ${err?.stack || err}`);
} finally {
    if (failures.length) exitCode = 1;
    writeFileSync(join(OUT, "report.json"), `${JSON.stringify({
        checked_at: new Date().toISOString(), base: BASE, api: API, archived: ARCHIVED, standing: STANDING, message_ref: MESSAGE_REF,
        passes, failures, waits, browser_writes: browserWrites, live_cockpit_refused: blocked.length, exceptions,
    }, null, 2)}\n`);
    console.log(`\n${passes.length} passed, ${failures.length} failed. Report: ${join(OUT, "report.json")}`);
    try { ws?.close(); } catch { /* already closed */ }
    await stopAll();
    process.exit(exitCode);
}
