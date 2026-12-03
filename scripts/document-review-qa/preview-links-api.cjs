// Isolated Nexus document API for scripts/document-review-qa/preview-links-browser-check.mjs (task a2bbf765).
//
// Serves a COPY of the live database (the check makes it with sqlite3 .backup; nothing is written back) through
// the real documents router, behind the same /api guard server/server.js mounts, and logs every request that
// reaches it. /api/qa-sentinel stands for any API route that acts: a request that reaches it is a Nexus API call.
//
//   PREVIEW_QA_DIR    folder under /Volumes/Projects/.scratch-* holding nexus.db and probe-project/*.html
//   PREVIEW_QA_PORT   port on 127.0.0.1 (4299 after, 4298 before)
//   PREVIEW_QA_ROOT   checkout whose db/ and server/ to load (a git archive of the QA baseline for "before")
//   PREVIEW_QA_GUARD  "0" leaves the cross-site guard out (the baseline server had none)
//
// Prints one `PREVIEW_QA_READY {...}` line with the probe documents' ids once it listens, then a
// `PREVIEW_QA_REQUEST {...}` line for each answered request and a `PREVIEW_QA_SENTINEL {...}` line for each sentinel hit.
const fs = require('node:fs');
const path = require('node:path');

const QA_DIR = fs.realpathSync.native(process.env.PREVIEW_QA_DIR || '.');
if (!/^\/Volumes\/Projects\/\.scratch-[^/]+\//.test(`${QA_DIR}/`)) throw new Error('PREVIEW_QA_DIR must be a folder under /Volumes/Projects/.scratch-*');
const DB_PATH = path.join(QA_DIR, 'nexus.db');
if (!fs.existsSync(DB_PATH)) throw new Error(`no database copy at ${DB_PATH}`);
const PORT = Number(process.env.PREVIEW_QA_PORT || 4299);
const ROOT = path.resolve(process.env.PREVIEW_QA_ROOT || path.join(__dirname, '../..'));
const GUARD = process.env.PREVIEW_QA_GUARD !== '0';
process.env.NEXUS_DB_PATH = DB_PATH;
process.env.NEXUS_REVIEW_BLOB_DIR = path.join(QA_DIR, 'blobs');
// Nothing here may reach the live Praxis: port 9 is the Discard service's port (RFC 863), where nothing listens here.
process.env.PRAXIS_URL = 'http://127.0.0.1:9';

const express = require(path.join(__dirname, '../../node_modules/express'));
const db = require(path.join(ROOT, 'db'));
const createDocumentsRouter = require(path.join(ROOT, 'server/routes/documents'));

const PROJECT_ID = '0a2bbf76-5000-4000-8000-00000000a2bb';
const TASK_ID = '0a2bbf76-5000-4000-8000-00000000a2bc';
const log = [];
const sentinel = [];
const app = express();
app.use((req, res, next) => {
    if (req.path.startsWith('/__')) return next();
    const entry = {
        t: new Date().toISOString(), method: req.method, url: req.originalUrl,
        site: req.get('sec-fetch-site') || null, dest: req.get('sec-fetch-dest') || null, mode: req.get('sec-fetch-mode') || null,
        origin: req.get('origin') || null, referer: req.get('referer') || null, status: null,
    };
    // Recorded when the answer is complete, or when the client closes the connection first (Chrome's ORB can cancel
    // an <img> request once it has the answer's headers): the status is the one sent in those headers, null if none.
    // Also printed, one line per request, so the check can wait on this server's output.
    let done = false;
    const record = (answer) => {
        if (done) return;
        done = true;
        entry.status = res.headersSent ? res.statusCode : null;
        entry.answer = answer;
        console.log(`PREVIEW_QA_REQUEST ${JSON.stringify(entry)}`);
    };
    res.once('finish', () => record('complete'));
    res.once('close', () => record(res.writableFinished ? 'complete' : 'connection closed by the client before the answer was complete'));
    log.push(entry);
    next();
});
app.get('/__log', (_req, res) => res.json({ guard: GUARD, root: ROOT, log, sentinel }));
app.get('/api/health', (_req, res) => res.json({ status: 'ok', qa: true }));
if (GUARD) {
    const { createCrossSiteApiGuard } = require(path.join(ROOT, 'server/middleware/cross-site-api-guard'));
    app.use('/api', createCrossSiteApiGuard());
}
app.all('/api/qa-sentinel', express.text({ type: '*/*' }), (req, res) => {
    const hit = { t: new Date().toISOString(), method: req.method, via: req.query.via || null, site: req.get('sec-fetch-site') || null, dest: req.get('sec-fetch-dest') || null };
    sentinel.push(hit);
    console.log(`PREVIEW_QA_SENTINEL ${JSON.stringify(hit)}`);
    res.json({ reached: true });
});
app.use(express.json({ limit: '50mb' })); // the same body limit as the real API (server/server.js:64)
app.use('/api/documents', (req, _res, next) => { req.user = { id: 'local_user', role: 'admin', is_service: false }; next(); });
app.use('/api/documents', createDocumentsRouter({ db, delivery: null }));

(async () => {
    const probeDir = fs.realpathSync.native(path.join(QA_DIR, 'probe-project'));
    await db.upsertProject({ id: PROJECT_ID, name: 'Preview links QA (isolated copy)', path: probeDir });
    if (!(await db.getTask(TASK_ID))) await db.createTask({ id: TASK_ID, project_id: PROJECT_ID, name: 'Preview links QA', status: 'completed' });
    app.listen(PORT, '127.0.0.1', async () => {
        const probes = {};
        for (const file of fs.readdirSync(probeDir).filter(name => name.endsWith('.html')).sort()) {
            const response = await fetch(`http://127.0.0.1:${PORT}/api/documents`, {
                method: 'POST', headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ path: path.join(probeDir, file), title: `Preview links probe (${file})`, project_id: PROJECT_ID, task_id: TASK_ID }),
            });
            const body = await response.json().catch(() => ({}));
            const document = body.document || body;
            if (!response.ok || !document.id) throw new Error(`probe registration failed: ${response.status} ${JSON.stringify(body)}`);
            probes[file] = { id: document.id, revision: document.current_revision_id || body.revision?.id || null };
        }
        console.log(`PREVIEW_QA_READY ${JSON.stringify({ port: PORT, guard: GUARD, root: ROOT, probes })}`);
    });
})().catch(err => { console.error(err); process.exit(1); });
