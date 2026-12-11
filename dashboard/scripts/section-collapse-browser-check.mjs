#!/usr/bin/env node
/**
 * Real-browser check of the project page's shared section collapse (task
 * b2d04be9, 2026-12-10) at desktop and phone width, against the same page
 * built from the baseline commit.
 *
 * One foreground process owns the whole stack and stops it on exit:
 *   - the real API (server/server.js) on CHECK_API_PORT with a temporary SQLite
 *     database and project root, seeded through the real routes: one project
 *     that came through intake (accepted, initial backlog not recorded, so the
 *     header shows its amber attention signal), with a workspace holding a
 *     README and a git repository, a note, an open task and an archived task;
 *     and a second plain project to show the stored choice is per project;
 *   - `next start` of this dashboard's CHECK_DIST, and, when given, of
 *     CHECK_BASELINE_DASHBOARD's CHECK_BASELINE_DIST (both built against
 *     CHECK_API_PORT);
 *   - headless Chrome over the DevTools protocol, barred from the live API on
 *     :4000 (the shell's socket client targets it from any local origin).
 *
 * The page is read once it is settled: no request to the page origin in
 * flight, no running animation (reduced motion is emulated, which turns the
 * hud-boot fade off) and the same layout for 10 animation frames in a row.
 * Widths are compared with the viewport this script sets, because a phone
 * browser widens its window to fit content that overflows.
 *
 *   NEXT_DIST_DIR=.next-collapse NEXT_PUBLIC_API_URL=http://127.0.0.1:4299 npm run build
 *   CHECK_DIST=.next-collapse CHECK_OUT=/path/out \
 *     [CHECK_BASELINE_DASHBOARD=/abs/baseline/dashboard CHECK_BASELINE_DIST=.next-collapse] \
 *     node scripts/section-collapse-browser-check.mjs
 *
 * Env: CHECK_DIST (required), CHECK_API_PORT (4299, must match the builds),
 * CHECK_WEB_PORT (3299), CHECK_BASELINE_WEB_PORT (3298), CHECK_OUT (a fresh
 * temp dir), CHECK_CHROME. Writes <out>/*.png and <out>/report.json; exits 1
 * on a failed check.
 */
import { spawn, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DASHBOARD = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = resolve(DASHBOARD, "..");
const CHROME = [process.env.CHECK_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/usr/bin/google-chrome", "/usr/bin/chromium"]
    .filter(Boolean).find((p) => existsSync(p));
if (!CHROME) { console.error("No Chrome binary found; set CHECK_CHROME."); process.exit(2); }
const DIST = process.env.CHECK_DIST;
if (!DIST || !existsSync(join(DASHBOARD, DIST))) { console.error("CHECK_DIST=<dist dir built against the check API> is required."); process.exit(2); }
const BASELINE_DASHBOARD = process.env.CHECK_BASELINE_DASHBOARD ? resolve(process.env.CHECK_BASELINE_DASHBOARD) : null;
const BASELINE_DIST = process.env.CHECK_BASELINE_DIST || DIST;
if (BASELINE_DASHBOARD && !existsSync(join(BASELINE_DASHBOARD, BASELINE_DIST))) { console.error(`No baseline dist at ${join(BASELINE_DASHBOARD, BASELINE_DIST)}.`); process.exit(2); }
// Ports: the pair the other checks in this folder use, so a build made for one serves all.
const API_PORT = Number(process.env.CHECK_API_PORT || 4299);
const WEB_PORT = Number(process.env.CHECK_WEB_PORT || 3299);
const BASELINE_PORT = Number(process.env.CHECK_BASELINE_WEB_PORT || 3298);
const API = `http://127.0.0.1:${API_PORT}`;
const BASE = `http://127.0.0.1:${WEB_PORT}`;
const BASELINE = `http://127.0.0.1:${BASELINE_PORT}`;
const OUT = resolve(process.env.CHECK_OUT || mkdtempSync(join(tmpdir(), "nexus-section-collapse-check-")));
mkdirSync(OUT, { recursive: true });
const TMP = mkdtempSync(join(tmpdir(), "nexus-section-collapse-"));
// Viewports: 1440 is the desktop width the responsive audit uses; 390x844 is the
// iPhone 12-15 CSS viewport, the phone the Android/iOS webview shell is checked at.
const DESKTOP = { name: "desktop", width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false };
const PHONE = { name: "phone", width: 390, height: 844, deviceScaleFactor: 2, mobile: true };
// The control is h-6 (24px); a text-sm title's line box is 20px (line-height
// 1.25rem), so a header row may grow by at most 4px where the control sits.
const CONTROL_GROWTH_PX = 24 - 20;
const STABLE_FRAMES = 10;     // consecutive animation frames with an unchanged layout
const TIMEOUT_MS = 45_000;    // bound on any one wait; the stack is local
const POLL_MS = 100;          // how often a wait re-reads its condition
const STABLE_POLLS = 10;      // consecutive polls (one second at POLL_MS) with unchanged HUD panel markup
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const children = [];
const signalChild = ({ child, group }) => { try { if (group) process.kill(-child.pid, "SIGTERM"); else child.kill("SIGTERM"); } catch { /* already gone */ } };
const removeTmp = () => { try { rmSync(TMP, { recursive: true, force: true }); return true; } catch { return false; } };
let stopped = false;
function stopAll() {
    if (stopped) return;
    stopped = true;
    for (const entry of children) signalChild(entry);
    removeTmp();
}
async function shutdown() {
    for (const entry of [...children].reverse()) {
        if (entry.child.exitCode !== null || entry.child.signalCode !== null) continue;
        const gone = new Promise((done) => entry.child.once("exit", done));
        signalChild(entry);
        await Promise.race([gone, sleep(TIMEOUT_MS)]);
    }
    removeTmp();
    stopped = true;
}
process.on("exit", stopAll);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { stopAll(); process.exit(130); });
process.on("unhandledRejection", (error) => { console.error(error); stopAll(); process.exit(2); });

const failures = [];
const passes = [];
let step = "start";
const check = (ok, message) => {
    (ok ? passes : failures).push(`${step}: ${message}`);
    console.log(`  ${ok ? "ok  " : "FAIL"} ${step}: ${message}`);
    return ok;
};

// 1. The real API on a temporary database, with an environment built here so no
//    live endpoint or key from this shell reaches it.
const PROJECTS = join(TMP, "projects");
mkdirSync(PROJECTS, { recursive: true });
mkdirSync(join(TMP, "vault"), { recursive: true });
writeFileSync(join(TMP, "empty-fleet-env"), "");
const apiLog = [];
const api = spawn(process.execPath, ["server/server.js"], {
    cwd: REPO,
    env: {
        PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", PORT: String(API_PORT), NEXUS_DB_PATH: join(TMP, "nexus.db"),
        PROJECT_ROOT: PROJECTS, NEXUS_REVIEW_BLOB_DIR: join(TMP, "review-blobs"), NEXUS_PRESENTATION_RECEIVER_PORT: "",
        PRAXIS_URL: "http://127.0.0.1:9", FLEET_ENV_PATH: join(TMP, "empty-fleet-env"),
        NEXUS_VAULT_ROOT: join(TMP, "vault"), PRAXIS_MIND_LEDGER_DB: join(TMP, "no-ledger.sqlite"), CORTEX_GATEWAY_URL: "http://127.0.0.1:9",
    },
    stdio: ["ignore", "pipe", "pipe"],
});
children.push({ child: api, group: false });
api.stdout.on("data", (chunk) => apiLog.push(String(chunk)));
api.stderr.on("data", (chunk) => apiLog.push(String(chunk)));
async function waitForHttp(url, label, child) {
    for (let waited = 0; waited < TIMEOUT_MS * 2; waited += POLL_MS) {
        if (child.exitCode !== null) throw new Error(`${label} exited early (code ${child.exitCode})\n${apiLog.join("").split("\n").slice(-20).join("\n")}`);
        try { if ((await fetch(url)).ok) return; } catch { /* not listening yet */ }
        await sleep(POLL_MS);
    }
    throw new Error(`${label} did not answer on ${url}`);
}
await waitForHttp(`${API}/api/health`, "the check API", api);

// 2. Seed through the real routes.
const call = async (method, path, body) => {
    const response = await fetch(`${API}${path}`, { method, headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json().catch(() => null) };
};
const expectOk = (result, what) => {
    if (result.status >= 300) throw new Error(`${what} failed (${result.status}): ${JSON.stringify(result.body)}`);
    return result.body;
};
step = "seed";
const operate = async (snapshot, action, rest = {}) => expectOk(
    await call("POST", `/api/projects/${snapshot.project.id}/intake/operations`, { operation_id: randomUUID(), expected_revision: snapshot.intake.revision, action, ...rest }), action);
const created = expectOk(await call("POST", "/api/projects/intake", { operation_id: randomUUID(), name: "Collapse check garden", problem: "Help neighbors share garden tools", source_ref: "chat:check-original" }), "create intake");
const prepared = await operate(created, "prepare", {
    brief: { purpose: "Share garden tools", outcome: "Neighbors borrow tools", beneficiary: "The street", scope: "Tool lending pilot", success_criteria: ["A neighbor completes a loan"], decision_owner: "Robert" },
    needs: [{ id: "owner", kind: "information", description: "Choose the pilot owner", knowledge: { question: "Who owns the pilot?", purpose: "Identify authority", satisfaction_test: "Owner confirms", resolution: { method: "human", owner: "Robert", next_action: "Ask Robert" } } }],
});
const accepted = await operate(prepared, "accept", { source_ref: "chat:check-accept", next_step: "Plan the pilot", brief_revision: prepared.intake.brief_revision });
const projectId = accepted.project.id;
const workspace = join(PROJECTS, "collapse-check-garden");
mkdirSync(workspace, { recursive: true });
writeFileSync(join(workspace, "README.md"), "# Garden tools\n\nA tool lending pilot for the street.\n\n- Borrow\n- Return\n");
const git = (...args) => execFileSync("git", ["-C", workspace, "-c", "user.name=check", "-c", "user.email=check@example.invalid", ...args], { stdio: "ignore" });
git("init", "-q", "-b", "main");
git("add", "README.md");
git("commit", "-q", "-m", "Start the garden pilot");
await operate(accepted, "attach_workspace", { existing_path: workspace, source_ref: "chat:check-folder" });
expectOk(await call("POST", `/api/projects/${projectId}/notes`, { content: "Ask about the shed key", category: "reminder" }), "add a note");
expectOk(await call("POST", "/api/tasks/batch", { project_id: projectId, tasks: [
    { name: "Draft the lending rules", description: "Open task for the Task Manager.", status: "idea" },
    { name: "Count the tools", description: "Finished task for the archive.", status: "completed" },
] }), "file tasks");
const other = expectOk(await call("POST", "/api/projects", { name: "collapse-check-other", type: "tool" }), "create the second project");
const otherId = other.id ?? other.project?.id;
const seeded = expectOk(await call("GET", `/api/projects/${projectId}`), "read the seeded project");
check(seeded.intake?.state === "handed_off" && seeded.path === workspace, "the intake project is accepted and has its workspace");
check(Boolean(otherId), "the second project exists");

// 3. Dashboards.
const startWeb = async (dir, dist, port, label) => {
    const web = spawn(process.execPath, [join(dir, "node_modules", "next", "dist", "bin", "next"), "start", "-p", String(port)], {
        cwd: dir, env: { ...process.env, NEXT_DIST_DIR: dist, NEXT_TELEMETRY_DISABLED: "1" }, stdio: "ignore", detached: true,
    });
    children.push({ child: web, group: true });
    await waitForHttp(`http://127.0.0.1:${port}/project/${projectId}`, label, web);
};
await startWeb(DASHBOARD, DIST, WEB_PORT, "the dashboard under test");
if (BASELINE_DASHBOARD) await startWeb(BASELINE_DASHBOARD, BASELINE_DIST, BASELINE_PORT, "the baseline dashboard");

// 4. Headless Chrome.
const debugPort = 9800 + Math.floor(Math.random() * 150);
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${debugPort}`, `--user-data-dir=${join(TMP, "chrome-profile")}`, "--no-first-run", "--disable-gpu", "--hide-scrollbars", `--window-size=${DESKTOP.width},${DESKTOP.height}`, "about:blank"], { stdio: "ignore" });
children.push({ child: chrome, group: false });
let version = null;
for (let waited = 0; waited < TIMEOUT_MS && !version; waited += POLL_MS) {
    try { version = await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json(); } catch { await sleep(POLL_MS); }
}
if (!version) { console.error("Chrome did not expose its debugging port."); process.exit(2); }
const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: "PUT" })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let nextId = 0;
const pending = new Map();
const inFlight = new Map(); // requestId -> url, for requests to a dashboard origin
const traffic = [];
const exceptions = [];
const ORIGINS = [new URL(BASE).origin, new URL(BASELINE).origin];
const dialogs = [];
/** Requests the page waits on. Praxis is not part of this stack, and the dashboard's /api proxy
 *  holds a request to an /api/praxis/* route open until its proxyTimeout (next.config.ts, the
 *  Praxis chat timeout plus a minute), so those never finish here and are not waited for. */
const awaited = (params) => ORIGINS.some((origin) => params.request.url.startsWith(origin))
    && !new URL(params.request.url).pathname.startsWith("/api/praxis/")
    && params.type !== "EventSource" && params.type !== "WebSocket";
ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); }
    const params = message.params ?? {};
    if (message.method === "Network.requestWillBeSent") {
        traffic.push({ step, method: params.request.method, url: params.request.url, id: params.requestId, blocked: false });
        if (awaited(params)) inFlight.set(params.requestId, params.request.url);
    }
    // A dialog would block every later evaluation; nothing on this page should open one.
    if (message.method === "Page.javascriptDialogOpening") {
        dialogs.push(`${step}: ${params.type} "${params.message}"`);
        ws.send(JSON.stringify({ id: ++nextId, method: "Page.handleJavaScriptDialog", params: { accept: false } }));
    }
    if (message.method === "Network.loadingFinished" || message.method === "Network.loadingFailed") inFlight.delete(params.requestId);
    if (message.method === "Network.loadingFailed" && params.blockedReason === "inspector") {
        const entry = traffic.find((t) => t.id === params.requestId);
        if (entry) entry.blocked = true;
    }
    if (message.method === "Runtime.exceptionThrown") exceptions.push(`${step}: ${params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text}`);
};
const send = (method, params = {}) => new Promise((resolveSend, rejectSend) => {
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); rejectSend(new Error(`${method} got no answer in ${step}`)); }, TIMEOUT_MS);
    pending.set(id, (message) => { clearTimeout(timer); resolveSend(message); });
    ws.send(JSON.stringify({ id, method, params }));
});
await send("Page.enable");
await send("Runtime.enable");
await send("Network.enable");
await send("Network.setBlockedURLs", { urls: ["*://localhost:4000/*", "*://127.0.0.1:4000/*"] });
await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
const evalJs = async (expression) => {
    const reply = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (reply.result?.exceptionDetails) throw new Error(`page evaluation failed in ${step}: ${reply.result.exceptionDetails.exception?.description ?? reply.result.exceptionDetails.text}`);
    return reply.result?.result?.value;
};
async function waitFor(expression, label) {
    for (let waited = 0; waited < TIMEOUT_MS; waited += POLL_MS) {
        if (await evalJs(expression)) return true;
        await sleep(POLL_MS);
    }
    return check(false, `timed out waiting for ${label}`);
}
/** Settled: no dashboard request in flight, no running animation, layout unchanged for STABLE_FRAMES frames. */
async function settle(label) {
    for (let waited = 0; waited < TIMEOUT_MS; waited += POLL_MS) {
        if (inFlight.size === 0) {
            const stable = await evalJs(`new Promise((done) => {
                setTimeout(() => done(false), ${TIMEOUT_MS});
                const signature = () => document.documentElement.scrollHeight + ':' + document.querySelectorAll('*').length + ':' + document.body.innerText.length;
                let last = signature(), same = 0;
                const tick = () => {
                    const now = signature();
                    same = now === last ? same + 1 : 0; last = now;
                    if (same >= ${STABLE_FRAMES}) return done(document.getAnimations().every((a) => a.playState !== 'running'));
                    requestAnimationFrame(tick);
                };
                requestAnimationFrame(tick);
            })`);
            if (stable && inFlight.size === 0) return true;
        }
        await sleep(POLL_MS);
    }
    return check(false, `the page did not settle (${label}); in flight: ${[...inFlight.values()].join(", ")}`);
}
const setViewport = (viewport) => send("Emulation.setDeviceMetricsOverride", { width: viewport.width, height: viewport.height, deviceScaleFactor: viewport.deviceScaleFactor, mobile: viewport.mobile });
/** Full-page still, taken only once the page's stylesheet is applied. */
async function shot(name, viewport) {
    const styled = await evalJs(`(() => {
        const probe = document.createElement('span');
        probe.className = 'bg-slate-950';
        document.body.append(probe);
        const color = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent';
    })()`);
    check(styled, `${name}: the stylesheet is applied before the still is taken`);
    // A full-page capture draws the sticky top bar where the viewport sits, so start from the top.
    await evalJs("window.scrollTo(0, 0); window.scrollY === 0");
    const height = await evalJs("document.documentElement.scrollHeight");
    const capture = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: viewport.width, height, scale: 1 } });
    if (capture.result?.data) writeFileSync(join(OUT, `${name}.png`), Buffer.from(capture.result.data, "base64"));
    return `${name}.png`;
}
async function open(url, ready, label) {
    inFlight.clear(); // a navigation abandons the previous page's requests
    await send("Page.navigate", { url });
    if (!(await waitFor(ready, label))) return false;
    return settle(label);
}
const STORAGE_KEY = (id) => `nexus.projectSections.${id}`;
const READY_AFTER = `!!document.querySelector('[data-section-collapse="intake"]') && !!document.querySelector('[data-section-collapse="notes"]') && !document.body.innerText.includes('compiling project brief')`;
const READY_BASELINE = `!!document.querySelector('section[aria-label="Project intake"]') && [...document.querySelectorAll('h3')].some((h) => h.textContent.trim() === 'Project Notes') && !document.body.innerText.includes('compiling project brief')`;

/** Section geometry by its visible title, the same reading on the baseline and on this build. */
const GEOMETRY = `(() => {
    const titles = ['Project intake', 'Deliverables', 'Checkpoints', 'Endpoint & evidence', 'Needs & knowledge', 'Operations Report', 'Repository', 'Artifacts In Review', 'Task Manager', 'Archive', 'Members', 'Requests awaiting decision', 'Client Access', 'Project Notes', 'Communication', 'Maintenance mode', 'Project Configuration', 'README.md'];
    const out = {};
    const heading = (title) => [...document.querySelectorAll('h1, h2, h3, span')].find((el) => el.childElementCount === 0 ? el.textContent.trim() === title : [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim() === title));
    const frame = (el) => el.closest('section, .hud-scanlines, .rounded-xl, .rounded-lg');
    // The header is the frame's child that holds the title; its lines are the distinct tops of its
    // rendered children: a child that starts below the bottom of the line so far opens a new line
    // (items of different heights centred on one line have different tops), so a header that wraps
    // onto a second line reads as one more line.
    const lines = (header) => {
        const rects = [...header.children].map((c) => c.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0).sort((a, b) => a.top - b.top);
        let count = 0, bottom = -Infinity;
        for (const r of rects) { if (r.top >= bottom - 0.5) { count += 1; bottom = r.bottom; } else bottom = Math.max(bottom, r.bottom); }
        return count || 1;
    };
    for (const title of titles) {
        const h = heading(title);
        const f = h && frame(h);
        if (!f) continue;
        const r = f.getBoundingClientRect();
        const header = [...f.children].find((c) => c.contains(h));
        const headerHeight = header ? Math.round(header.getBoundingClientRect().height) : null;
        out[title] = { height: Math.round(r.height), width: Math.round(r.width), headerHeight, headerLines: header ? lines(header) : null, belowHeader: header ? Math.round(r.height) - headerHeight : null };
    }
    const brief = document.querySelector('h1.truncate');
    const briefFrame = brief && brief.closest('section');
    if (briefFrame) out['Mission brief'] = { height: Math.round(briefFrame.getBoundingClientRect().height), width: Math.round(briefFrame.getBoundingClientRect().width) };
    return out;
})()`;
/** Every collapse control on the page and what it controls. */
const CONTROLS = `(() => [...document.querySelectorAll('[data-section-collapse]')].map((button) => {
    const body = document.getElementById(button.getAttribute('aria-controls'));
    const frame = button.closest('section, .hud-scanlines, .rounded-xl, .rounded-lg');
    const r = button.getBoundingClientRect();
    const f = frame ? frame.getBoundingClientRect() : null;
    return {
        id: button.dataset.sectionCollapse, tag: button.tagName, type: button.type, tabIndex: button.tabIndex,
        expanded: button.getAttribute('aria-expanded'), name: button.getAttribute('aria-label') || button.textContent.trim().replace(/\\s+/g, ' '),
        bodyFound: !!body, bodyHidden: body ? body.hidden : null, bodyRendered: body ? body.getClientRects().length > 0 : null,
        visible: r.width > 0 && r.height > 0, rect: { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), height: Math.round(r.height) },
        insideFrame: f ? r.left >= f.left - 0.5 && r.right <= f.right + 0.5 : false,
        // The row holding the control must not overflow. The frame's own scrollWidth is not used:
        // decorative absolute glows (Mission brief's 36rem one) overflow every frame by design and
        // are clipped. Instead, list in-flow content that reaches past the frame's right edge.
        // Measured from the row's in-flow children, not scrollWidth, which also counts the
        // control's absolute ::after tap area (8px past the 24px button on each side, inside the
        // frame's padding).
        rowOverflow: (() => {
            const row = button.parentElement;
            const rr = row.getBoundingClientRect();
            const past = [...row.children].filter((c) => getComputedStyle(c).position !== 'absolute').map((c) => c.getBoundingClientRect()).filter((cr) => cr.width > 0).map((cr) => Math.max(cr.right - rr.right, rr.left - cr.left));
            return Math.round(Math.max(0, ...past));
        })(),
        pastFrame: frame ? [...frame.querySelectorAll('*')].filter((el) => {
            const er = el.getBoundingClientRect();
            if (!er.width || !er.height || er.right <= f.right + 0.5) return false;
            for (let n = el; n && n !== frame; n = n.parentElement) {
                const s = getComputedStyle(n);
                if (s.position === 'absolute' || s.position === 'fixed') return false;
                if (n !== el && s.overflowX !== 'visible') return false; // inside its own scroller or clip
            }
            return true;
        }).map((el) => el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).join('.') : '')) : [],
    };
}))()`;
const PAGE_WIDTH = "({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth })";

const report = { observed: [] };
let exitCode = 0;
try {
    const geometry = {};
    for (const viewport of [DESKTOP, PHONE]) {
        await setViewport(viewport);
        const v = viewport.name;

        // A. Nothing stored: baseline and this build, the same data.
        if (BASELINE_DASHBOARD) {
            step = `${v}-baseline`;
            if (await open(`${BASELINE}/project/${projectId}`, READY_BASELINE, "the baseline project page")) {
                geometry[`${v}-baseline`] = await evalJs(GEOMETRY);
                report.observed.push({ step, screenshot: await shot(`${v}-01-baseline-expanded`, viewport) });
            }
        }
        step = `${v}-nothing-stored`;
        await open(`${BASE}/project/${projectId}`, READY_AFTER, "the project page");
        await evalJs(`localStorage.removeItem(${JSON.stringify(STORAGE_KEY(projectId))}); localStorage.removeItem(${JSON.stringify(STORAGE_KEY(otherId))}); true`);
        inFlight.clear();
        await send("Page.reload", { ignoreCache: true });
        await waitFor(READY_AFTER, "the project page after clearing storage");
        await settle("nothing stored");
        const fresh = await evalJs(CONTROLS);
        geometry[`${v}-after`] = await evalJs(GEOMETRY);
        report.observed.push({ step, controls: fresh, screenshot: await shot(`${v}-02-nothing-stored`, viewport) });
        const expectedIds = ["intake", "mission-brief", "deliverables", "checkpoints", "endpoint", "needs", "operations-report", "repository", "artifacts", "task-manager", "task-archive", "members", "requests", "client-access", "notes", "communication", "maintenance", "configuration", "readme"];
        check(JSON.stringify(fresh.map((c) => c.id).sort()) === JSON.stringify([...expectedIds].sort()), `all ${expectedIds.length} sections have the control (${fresh.map((c) => c.id).join(", ")})`);
        const startCollapsed = new Set(["task-archive", "readme"]);
        check(fresh.every((c) => c.expanded === String(!startCollapsed.has(c.id))), "with nothing stored every section is expanded except README and Archive, which started collapsed before this change too");
        check(fresh.every((c) => c.tag === "BUTTON" && c.type === "button" && c.tabIndex === 0), "every control is a native button in the tab order");
        check(fresh.every((c) => c.bodyFound), "every control's aria-controls names its body");
        check(fresh.every((c) => /intake|brief|Deliverables|Checkpoints|Endpoint|Needs|Operations|Repository|Artifacts|Task Manager|Archive|Members|Requests|Client Access|Notes|Communication|Maintenance|Configuration|README/.test(c.name)), `every control is named after its section (${fresh.map((c) => c.name).join(" | ")})`);
        if (BASELINE_DASHBOARD) {
            const before = geometry[`${v}-baseline`] ?? {};
            const after = geometry[`${v}-after`] ?? {};
            const titles = Object.keys(before);
            const deltas = titles.map((t) => ({
                title: t, before: before[t], after: after[t],
                delta: (after[t]?.height ?? NaN) - before[t]?.height,
                headerDelta: (after[t]?.headerHeight ?? NaN) - before[t]?.headerHeight,
                belowHeaderDelta: (after[t]?.belowHeader ?? NaN) - before[t]?.belowHeader,
                wrapped: (after[t]?.headerLines ?? 0) > (before[t]?.headerLines ?? 0),
            }));
            report.observed.push({ step: `${v}-geometry`, deltas });
            check(titles.length >= expectedIds.length - 1 && titles.every((t) => t in after), `the baseline and this build show the same ${titles.length} sections`);
            // Mission brief has no single header row (its title sits inside a grid column), so only its total height is read.
            const headed = deltas.filter((d) => d.before?.headerHeight != null);
            check(headed.length === titles.length - 1, `every section but Mission brief has a header row to measure (${headed.length} of ${titles.length})`);
            check(headed.every((d) => d.belowHeaderDelta === 0), `everything below each header is the same height as on the baseline: ${headed.filter((d) => d.belowHeaderDelta !== 0).map((d) => `${d.title} ${d.belowHeaderDelta > 0 ? "+" : ""}${d.belowHeaderDelta}`).join(", ") || "all identical"}`);
            const grownInRow = headed.filter((d) => !d.wrapped);
            check(grownInRow.every((d) => d.headerDelta >= 0 && d.headerDelta <= CONTROL_GROWTH_PX), `headers that keep their lines grow by at most the control's ${CONTROL_GROWTH_PX}px: ${grownInRow.filter((d) => d.headerDelta !== 0).map((d) => `${d.title} +${d.headerDelta}`).join(", ") || "all identical"}`);
            const wrapped = headed.filter((d) => d.wrapped);
            check(wrapped.every((d) => d.after.headerLines === d.before.headerLines + 1), `a header that has no room for the control on its line wraps onto exactly one more line (flex-wrap) instead of overflowing: ${wrapped.map((d) => `${d.title} ${d.before.headerLines}->${d.after.headerLines} lines, +${d.headerDelta}px`).join(", ") || "none wrapped"}`);
            const brief = deltas.find((d) => d.title === "Mission brief");
            check(brief && brief.delta >= 0 && brief.delta <= CONTROL_GROWTH_PX, `Mission brief changes height by at most the control's ${CONTROL_GROWTH_PX}px (+${brief?.delta})`);
        }

        // B. Keyboard: Enter collapses Intake, Space expands it.
        step = `${v}-keyboard`;
        await evalJs(`document.querySelector('[data-section-collapse="intake"]').focus(); document.activeElement === document.querySelector('[data-section-collapse="intake"]')`);
        await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
        await waitFor(`document.querySelector('[data-section-collapse="intake"]').getAttribute('aria-expanded') === 'false'`, "Enter to collapse Intake");
        const intakeCollapsed = await evalJs(`(() => {
            const header = document.querySelector('section[aria-label="Project intake"] header');
            const signal = header.querySelector('[data-intake-backlog]');
            return { body: document.querySelector('[data-section-body="intake"]').getClientRects().length, header: header.innerText,
                signal: signal ? { state: signal.dataset.intakeBacklog, visible: signal.getClientRects().length > 0, color: getComputedStyle(signal).color } : null };
        })()`);
        check(intakeCollapsed.body === 0, "Enter on the focused Intake control collapses Intake to its header");
        check(/Project intake/.test(intakeCollapsed.header) && /Accepted for planning/.test(intakeCollapsed.header), "the collapsed Intake header keeps its title and state line");
        check(intakeCollapsed.signal?.state === "not-recorded" && intakeCollapsed.signal.visible, `the "backlog: not recorded" attention signal stays visible while collapsed (colour ${intakeCollapsed.signal?.color})`);
        report.observed.push({ step, intakeCollapsed, screenshot: await shot(`${v}-03-intake-collapsed-by-keyboard`, viewport) });
        await send("Input.dispatchKeyEvent", { type: "keyDown", key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " });
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: " ", code: "Space", windowsVirtualKeyCode: 32 });
        await waitFor(`document.querySelector('[data-section-collapse="intake"]').getAttribute('aria-expanded') === 'true'`, "Space to expand Intake");
        check(await evalJs(`document.querySelector('[data-section-body="intake"]').getClientRects().length > 0`), "Space on the same control expands it again");

        // C. Typed text survives a collapse: a draft note.
        step = `${v}-draft`;
        const draft = `Draft at ${v} width, not saved`;
        await evalJs(`document.querySelector('[title="Add Note"]').click(); true`);
        await waitFor(`!!document.querySelector('[data-section-body="notes"] textarea')`, "the note composer");
        await evalJs(`document.querySelector('[data-section-body="notes"] textarea').focus(); true`);
        await send("Input.insertText", { text: draft });
        await evalJs(`document.querySelector('[data-section-collapse="notes"]').click(); true`);
        await waitFor(`document.querySelector('[data-section-body="notes"]').hidden`, "Notes to collapse");
        await evalJs(`document.querySelector('[data-section-collapse="notes"]').click(); true`);
        await waitFor(`!document.querySelector('[data-section-body="notes"]').hidden`, "Notes to expand");
        const kept = await evalJs(`document.querySelector('[data-section-body="notes"] textarea')?.value`);
        check(kept === draft, `the draft note reads "${kept}" after collapsing and expanding Notes`);
        await evalJs(`[...document.querySelectorAll('[data-section-body="notes"] button')].find((b) => b.textContent.trim() === 'Cancel')?.click(); true`);

        // D. Collapse everything: headers only, nothing overflows.
        step = `${v}-all-collapsed`;
        await evalJs(`[...document.querySelectorAll('[data-section-collapse]')].filter((b) => b.getAttribute('aria-expanded') === 'true').forEach((b) => b.click()); true`);
        await waitFor(`[...document.querySelectorAll('[data-section-collapse]')].every((b) => b.getAttribute('aria-expanded') === 'false')`, "every section to collapse");
        await settle("all collapsed");
        const folded = await evalJs(CONTROLS);
        const foldedWidth = await evalJs(PAGE_WIDTH);
        check(folded.every((c) => c.bodyHidden && !c.bodyRendered), "every body is hidden");
        check(folded.every((c) => c.visible && c.insideFrame), "every control stays on screen inside its section frame");
        check(folded.every((c) => c.rect.right <= viewport.width), `no control reaches past the ${viewport.width}px viewport`);
        check(folded.every((c) => c.rowOverflow <= 0), `no collapsed header row overflows (${folded.filter((c) => c.rowOverflow > 0).map((c) => `${c.id} ${c.rowOverflow}px`).join(", ") || "none"})`);
        check(folded.every((c) => c.pastFrame.length === 0), `no collapsed header content reaches past its section's edge (${folded.filter((c) => c.pastFrame.length).map((c) => `${c.id}: ${c.pastFrame.join(" ")}`).join("; ") || "none"})`);
        check(foldedWidth.scrollWidth <= viewport.width, `the page does not scroll sideways (document ${foldedWidth.scrollWidth}px in a ${viewport.width}px viewport)`);
        report.observed.push({ step, controls: folded, width: foldedWidth, screenshot: await shot(`${v}-04-all-collapsed`, viewport) });

        // E. Reload: still collapsed, stored per section; the other project is untouched.
        step = `${v}-reload`;
        inFlight.clear();
        await send("Page.reload", { ignoreCache: true });
        await waitFor(READY_AFTER, "the project page after reload");
        await settle("after reload");
        const reloaded = await evalJs(CONTROLS);
        const stored = JSON.parse(await evalJs(`localStorage.getItem(${JSON.stringify(STORAGE_KEY(projectId))})`) ?? "{}");
        check(reloaded.every((c) => c.expanded === "false" && c.bodyHidden), "after a reload every section is still collapsed");
        // README and Archive start collapsed, so collapsing everything never had to write them.
        check(expectedIds.every((id) => stored[id] === true || (startCollapsed.has(id) && stored[id] === undefined)), `the browser holds the collapsed choice per section under ${STORAGE_KEY(projectId)}: ${JSON.stringify(stored)}`);
        report.observed.push({ step, stored, screenshot: await shot(`${v}-05-reloaded-collapsed`, viewport) });
        step = `${v}-other-project`;
        await open(`${BASE}/project/${otherId}`, `!!document.querySelector('[data-section-collapse="mission-brief"]')`, "the second project");
        const otherControls = await evalJs(CONTROLS);
        check(otherControls.length > 0 && otherControls.filter((c) => !startCollapsed.has(c.id)).every((c) => c.expanded === "true"), `the second project's sections stay expanded (${otherControls.length} controls), so the choice is per project`);

        // F. Expand everything again: the page is back as it started, still without overflow.
        step = `${v}-all-expanded`;
        await open(`${BASE}/project/${projectId}`, READY_AFTER, "the project page");
        step = `${v}-expand-clicks`;
        await evalJs(`[...document.querySelectorAll('[data-section-collapse]')].filter((b) => b.getAttribute('aria-expanded') === 'false').forEach((b) => b.click()); true`);
        await waitFor(`[...document.querySelectorAll('[data-section-collapse]')].every((b) => b.getAttribute('aria-expanded') === 'true')`, "every section to expand");
        await settle("all expanded");
        const unfolded = await evalJs(CONTROLS);
        const unfoldedWidth = await evalJs(PAGE_WIDTH);
        check(unfolded.every((c) => !c.bodyHidden && c.visible && c.insideFrame && c.rect.right <= viewport.width), "expanded again, every body shows and every control is on screen in its frame");
        check(unfolded.every((c) => c.rowOverflow <= 0), `expanded, no header row holding a control overflows (${unfolded.filter((c) => c.rowOverflow > 0).map((c) => `${c.id} ${c.rowOverflow}px`).join(", ") || "none"})`);
        check(unfoldedWidth.scrollWidth <= viewport.width, `expanded, the page does not scroll sideways (document ${unfoldedWidth.scrollWidth}px)`);
        report.observed.push({ step, width: unfoldedWidth, screenshot: await shot(`${v}-06-all-expanded`, viewport) });
        await evalJs(`localStorage.removeItem(${JSON.stringify(STORAGE_KEY(projectId))}); localStorage.removeItem(${JSON.stringify(STORAGE_KEY(otherId))}); true`);

        // G. The home page's bridge stations are HudPanels without a collapse prop: no control, and
        // the panel and header markup match the baseline's. The home page keeps ambient animations
        // and live polls running, so it is read once its panel markup repeats across polls rather
        // than through settle().
        step = `${v}-home-page`;
        const HUD_SIGNATURE = `[...document.querySelectorAll('.hud-scanlines')].map((p) => p.className + ' > ' + [...p.children].map((c) => c.tagName + '.' + c.className).join(' | ') + ' :: ' + [...p.querySelectorAll(':scope > div:first-child, :scope > div:first-child > *')].map((c) => c.tagName + '.' + c.className).join(' | '))`;
        const readHome = async (url, label) => {
            inFlight.clear();
            await send("Page.navigate", { url });
            await waitFor(`document.querySelectorAll('.hud-scanlines').length > 0`, label);
            let last = null, same = 0;
            for (let waited = 0; waited < TIMEOUT_MS; waited += POLL_MS) {
                const now = JSON.stringify(await evalJs(HUD_SIGNATURE));
                same = now === last ? same + 1 : 0; last = now;
                if (same >= STABLE_POLLS) return JSON.parse(now);
                await sleep(POLL_MS);
            }
            check(false, `the HUD panels on ${label} kept changing`);
            return JSON.parse(last);
        };
        const homeAfter = { panels: await readHome(`${BASE}/`, "the home page") };
        homeAfter.controls = await evalJs("document.querySelectorAll('[data-section-collapse], [data-section-body]').length");
        check(homeAfter.panels.length > 0 && homeAfter.controls === 0, `the home page's ${homeAfter.panels.length} HUD panels show no collapse control or body wrapper`);
        report.observed.push({ step, homeAfter, screenshot: await shot(`${v}-07-home-page`, viewport) });
        if (BASELINE_DASHBOARD) {
            const homeBefore = await readHome(`${BASELINE}/`, "the baseline home page");
            const differing = homeBefore.filter((p, i) => p !== homeAfter.panels[i]);
            report.observed.push({ step: `${v}-home-baseline`, homeBefore, differing });
            check(homeBefore.length === homeAfter.panels.length && differing.length === 0, `the home page's ${homeAfter.panels.length} HUD panels have the same panel and header markup as the baseline (${differing.length} differ)`);
        }
    }

    step = "traffic";
    const live = traffic.filter((t) => /^https?:\/\/(localhost|127\.0\.0\.1):4000\//.test(t.url));
    const apiWrites = traffic.filter((t) => t.method !== "GET" && t.method !== "HEAD" && !t.blocked && ORIGINS.some((o) => t.url.startsWith(o)) && new URL(t.url).pathname.startsWith("/api/"));
    // Toggle windows: steps whose only actions are pressing collapse controls (and, in the draft
    // step, typing a note that is never saved). Page loads also POST: Project Configuration syncs
    // its context files on mount (project-context-manager.tsx) and any input sends the throttled
    // presence heartbeat (lib/active-client.ts reportClientActivity). The heartbeat is not caused by
    // a section; a context sync inside a toggle window would mean a body remounted.
    const TOGGLE_STEPS = /-(keyboard|draft|all-collapsed|expand-clicks)$/;
    const HEARTBEAT = "/api/presence/client-activity";
    const writes = apiWrites.filter((t) => TOGGLE_STEPS.test(t.step) && new URL(t.url).pathname !== HEARTBEAT);
    const pageLoadWrites = apiWrites.filter((t) => !writes.includes(t)).map((t) => `${t.step}: ${t.method} ${new URL(t.url).pathname}`);
    check(live.every((t) => t.blocked), `the browser never reached the live API: ${live.length} attempts on :4000, all blocked`);
    check(writes.length === 0, `collapsing and expanding sent nothing to the API (${writes.map((t) => `${t.step}: ${t.method} ${new URL(t.url).pathname}`).join(", ") || "no writes in the toggle windows"}; ${pageLoadWrites.length} writes outside them, listed in report.json)`);
    check(exceptions.length === 0, `no uncaught page error${exceptions.length ? `: ${exceptions[0]}` : ""}`);
    check(dialogs.length === 0, `no page dialog opened${dialogs.length ? `: ${dialogs.join("; ")}` : ""}`);

    writeFileSync(join(OUT, "report.json"), `${JSON.stringify({
        task: "b2d04be9-60a0-4919-92b1-6f97b81096ee",
        script: "dashboard/scripts/section-collapse-browser-check.mjs",
        ran_at: new Date().toISOString(),
        stack: {
            api: `server/server.js on ${API} with a temporary database`, dashboard: `next start of ${DIST} on ${BASE}`,
            baseline: BASELINE_DASHBOARD ? `next start of ${BASELINE_DASHBOARD}/${BASELINE_DIST} on ${BASELINE}` : null,
            browser: version.Browser, viewports: [DESKTOP, PHONE], reduced_motion: true,
        },
        passed: passes.length, failed: failures.length, failures, passes, observed: report.observed,
        traffic: { requests: traffic.length, attempts_on_live_4000_all_blocked: live.length, api_writes_in_toggle_windows: writes.length, api_writes_outside_toggle_windows: pageLoadWrites },
        page_errors: exceptions,
    }, null, 2)}\n`);
} catch (error) {
    console.error(error);
    exitCode = 2;
} finally {
    try { ws.close(); } catch { /* already closed */ }
    await shutdown();
}
console.log(`\n${passes.length} passed, ${failures.length} failed. Output: ${OUT}`);
console.log(`stack stopped; temp dir removed: ${!existsSync(TMP)}`);
process.exit(exitCode || (failures.length ? 1 : 0));
