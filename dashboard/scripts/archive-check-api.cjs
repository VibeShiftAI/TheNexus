#!/usr/bin/env node
/**
 * Isolated API for scripts/archive-browser-check.mjs (task 472b1785,
 * 2026-12-08, contract docs/contracts/document-review-deliverables.md §16):
 * the real documents router over a sqlite3 `.backup` copy of the live
 * database, so the check reads the archived duplicate module design record
 * and the record that stands exactly as they are, and Restore writes only to
 * the copy.
 *
 *   sqlite3 /Volumes/Projects/TheNexus/nexus.db ".backup '/path/to/copy.db'"
 *   CHECK_DB=/path/to/copy.db node scripts/archive-check-api.cjs
 *
 * One Express app on 127.0.0.1:CHECK_API_PORT (default 4299, the port the
 * check's dashboard build bakes into its /api proxy):
 *   - /api/documents/*  the real documents router on CHECK_DB;
 *   - /api/health       answers ok, for the shell's connection probe;
 *   - any other /api/*  answers 404 and is logged (the review page needs only
 *     the documents routes; GET /check/requests lists what else was asked).
 *
 * Isolation: CHECK_DB must not be the live database (refused by real path);
 * new review blobs go to a fresh temp dir; Praxis points at a closed port;
 * operator confirmations are refused without a dialog. The operator and
 * runtime keys are random per run. A POST to /api/documents/:id/restore gets
 * the synthetic operator credential added, standing in for Robert's session
 * on the copy. Prints `CHECK_READY {json}` once serving; serves until
 * signalled. CHECK_SERVER_ROOT picks the repo whose db/ and server/ load
 * (default: this checkout).
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.resolve(process.env.CHECK_SERVER_ROOT || path.join(__dirname, "..", ".."));
const fromRoot = (id) => require(require.resolve(id, { paths: [ROOT] }));
/** The live API's database (TheNexus/.env NEXUS_DB_PATH, and db/index.js's default beside the shared checkout). */
const LIVE_DATABASES = ["/Volumes/Projects/TheNexus/nexus.db", path.join(ROOT, "nexus.db")];
/** 4000 is the live API; 4199 is held by an ad-hoc server on the live database. */
const RESERVED_PORTS = new Set([4000, 4199]);

/** A loopback port nothing listens on: the OS hands one out, and it is closed again before use. */
const closedPort = () => new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});
const realpath = (p) => { try { return fs.realpathSync.native(p); } catch { return null; } };

(async () => {
    const configured = process.env.CHECK_DB;
    if (!configured || !fs.existsSync(configured)) throw new Error("Set CHECK_DB to a sqlite3 .backup copy of the Nexus database.");
    const dbPath = realpath(configured);
    if (LIVE_DATABASES.map(realpath).filter(Boolean).includes(dbPath)) throw new Error(`CHECK_DB is the live database (${dbPath}); make a .backup copy.`);
    // Default 4299: the port the check's dashboard build was built against (NEXT_PUBLIC_API_URL).
    const port = Number(process.env.CHECK_API_PORT || 4299);
    if (!Number.isInteger(port) || port <= 0 || RESERVED_PORTS.has(port)) throw new Error(`CHECK_API_PORT ${process.env.CHECK_API_PORT} is not a free test port.`);

    // 32 random bytes each: the stakeholder keys must be at least 32 characters and distinct (server/services/stakeholder-authority.js).
    const operatorKey = `archive-check-operator-${crypto.randomBytes(32).toString("hex")}`;
    const runtimeKey = `archive-check-runtime-${crypto.randomBytes(32).toString("hex")}`;
    process.env.NEXUS_DB_PATH = dbPath;
    process.env.NEXUS_REVIEW_BLOB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-archive-check-blobs-"));
    process.env.PRAXIS_URL = `http://127.0.0.1:${await closedPort()}`;
    process.env.NEXUS_OPERATOR_APPROVAL_KEY = operatorKey;
    process.env.NEXUS_STAKEHOLDER_RUNTIME_KEY = runtimeKey;

    const express = fromRoot("express");
    const db = require(path.join(ROOT, "db"));
    const createDocumentsRouter = require(path.join(ROOT, "server", "routes", "documents"));
    const refuseDialogs = { confirm: async () => { throw new Error("operator confirmation is not available in the archive check API"); } };

    const requests = [];
    const app = express();
    app.use((req, _res, next) => { requests.push({ method: req.method, path: req.path, at: new Date().toISOString() }); next(); });
    app.get("/check/requests", (_req, res) => res.json({ requests }));
    // The shell's connection probe (dashboard/src/lib/connection-lifecycle.ts PROBE_PATH): this API is up, so the
    // page is not covered by a "Nexus unreachable" banner that the isolated stack alone would cause.
    app.get("/api/health", (_req, res) => res.json({ status: "ok", served_by: "archive-check-api" }));
    app.use("/api/documents", express.json(), (req, _res, next) => {
        req.user = { id: "local_user", role: "admin", is_service: false };
        if (req.method === "POST" && /^\/[^/]+\/restore$/.test(req.path) && !req.headers.authorization) req.headers.authorization = `Bearer ${operatorKey}`;
        next();
    }, createDocumentsRouter({ db, delivery: null, confirmations: refuseDialogs }));
    app.use("/api", (req, res) => res.status(404).json({ error: `not served by the archive check API: ${req.method} ${req.originalUrl}` }));

    const server = app.listen(port, "127.0.0.1", () => {
        console.log(`CHECK_READY ${JSON.stringify({ api: `http://127.0.0.1:${port}`, db: dbPath, serverRoot: ROOT, runtimeKey })}`);
    });
    server.on("error", (err) => { console.error(err); process.exit(1); });
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
