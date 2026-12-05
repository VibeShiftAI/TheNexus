// Who may change a task's declared type (antigravity_payload.task_type), held
// at the write boundary every task update passes (db.updateTask, through
// db/task-type-authority.js). Robert's rule, type-declaration B (2026-11-29):
// the author sets the type and may change it before dispatch, Robert may
// change it at any time, and the executor working a task never changes its
// type. Until this guard, TheNexus's routes and the praxis-mind MCP's
// nexus_task_update wrote the field unchecked (QA repair of Praxis task
// d551f359, 2026-12-04).
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const http = require('http');
const Database = require('better-sqlite3');
const access = require('./helpers/operator-access');

const runtimeKey = 'synthetic-type-runtime-key-1234567890';
const operatorKey = 'synthetic-type-operator-key-1234567890';
const nativeFetch = global.fetch;
const priorNexusUrl = process.env.NEXUS_URL;
let db, raw, server, origin, base, dir, restoreAccess;

const payload = (extra = {}) => ({
    prompt: 'Apply the guard to every entry point.',
    workspace: '/tmp/synthetic-types',
    acceptance_criteria: ['The guard runs on every entry point.'],
    task_type: 'code-change',
    ...extra,
});
// Work admission treats a second task with the same contract as the first one
// again (db/work-admission.js identityKey), so each test task is its own case.
let serial = 0;
const task = (extra = {}) => db.createTask({ project_id: 'types', name: 'Harden the gate', description: `Apply the guard (case ${++serial}).`,
    source: 'praxis-agent', status: 'todo', antigravity_payload: payload(), ...extra });

async function api(method, suffix, body, { key, headers = {} } = {}) {
    const response = await fetch(base + suffix, { method, headers: { 'content-type': 'application/json',
        ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
}
const read = async id => (await api('GET', `/${id}`)).data;
const typeOf = async id => (await read(id)).antigravity_payload?.task_type;
function runningDispatch(taskId) {
    raw.exec(`CREATE TABLE IF NOT EXISTS task_dispatches (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, project_id TEXT, kind TEXT NOT NULL DEFAULT 'dispatch',
        parent_id TEXT, executor TEXT NOT NULL, model TEXT, tokens INTEGER, prompt TEXT, instructions TEXT, output TEXT, error TEXT,
        outcome TEXT NOT NULL DEFAULT 'running', session_id TEXT, workspace TEXT, log_path TEXT, started_at TEXT NOT NULL, completed_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`);
    raw.prepare("INSERT INTO task_dispatches (id, task_id, kind, executor, outcome, started_at) VALUES (?, ?, 'dispatch', 'codex', 'running', ?)")
        .run(`d-${Math.random().toString(16).slice(2)}`, taskId, new Date().toISOString());
}
/** Robert's relayed decision as Praxis's operator-change relay sends it: a chat instruction, under the runtime credential. */
const relay = (fields = ['payload.task_type']) => ({ origin: 'operator_relayed', fields,
    decision_ref: { kind: 'chat_instruction', id: 'chat-type-1', instruction: 'Make that one written work.' }, reason: 'Make that one written work.' });

beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-task-type-'));
    process.env.NEXUS_DB_PATH = path.join(dir, 'test.db');
    process.env.NEXUS_OPERATOR_APPROVAL_KEY = operatorKey;
    process.env.NEXUS_STAKEHOLDER_RUNTIME_KEY = runtimeKey;
    restoreAccess = access.configure();
    global.fetch = async (url, init) => (String(url) === `${access.issuer}/cdn-cgi/access/certs`
        ? { ok: true, json: async () => access.jwks } : nativeFetch(url, init));
    jest.resetModules(); db = require('../../db'); raw = new Database(process.env.NEXUS_DB_PATH);
    const app = express(); app.use(express.json());
    app.use((req, _res, next) => { req.user = { id: 'local_user', role: 'admin', is_service: false }; next(); });
    app.use('/api/tasks', require('../routes/tasks')({ db, PROJECT_ROOT: dir,
        getProjectById: async (_root, id) => db.getProject(id), validateInitiativeRequest: async () => ({}) }));
    server = http.createServer(app); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${server.address().port}`;
    base = `${origin}/api/tasks`;
});
beforeEach(() => {
    raw.exec('DELETE FROM tasks; DELETE FROM projects;');
    if (raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='task_dispatches'").get()) raw.exec('DELETE FROM task_dispatches');
    raw.prepare("INSERT INTO projects (id,name,path) VALUES ('types','Types','/tmp/synthetic-types')").run();
});
afterAll(async () => {
    await new Promise(resolve => server.close(resolve)); raw.close();
    global.fetch = nativeFetch; restoreAccess();
    delete process.env.NEXUS_DB_PATH; delete process.env.NEXUS_OPERATOR_APPROVAL_KEY; delete process.env.NEXUS_STAKEHOLDER_RUNTIME_KEY;
    if (priorNexusUrl === undefined) delete process.env.NEXUS_URL; else process.env.NEXUS_URL = priorNexusUrl;
    fs.rmSync(dir, { recursive: true, force: true });
});

test('the seven declared types are Praxis’s seven, in its order', () => {
    const { TASK_TYPES } = require('../../db/task-type-authority');
    expect(TASK_TYPES).toEqual(['code-change', 'written-work', 'document-revision', 'visual', 'release-operations', 'review-only', 'general']);
});

// ── The author: before dispatch only ──────────────────────────────────────

test('before dispatch an unverified write (the praxis-mind MCP shape: no credential) may change the type', async () => {
    for (const status of ['idea', 'planning', 'todo', 'scheduled']) {
        raw.exec('DELETE FROM tasks');
        const created = await task({ status });
        const changed = await api('PATCH', `/${created.id}`, { antigravity_payload: payload({ task_type: 'written-work' }) });
        expect([status, changed.status]).toEqual([status, 200]);
        expect(await typeOf(created.id)).toBe('written-work');
    }
});

test('after dispatch an unverified write cannot change the type, and nothing in it is written', async () => {
    for (const status of ['in_progress', 'dispatched', 'review', 'ready_for_review', 'needs_input', 'suspended', 'blocked', 'completed', 'failed']) {
        raw.exec('DELETE FROM tasks');
        const created = await task({ status });
        const before = await read(created.id);
        const changed = await api('PATCH', `/${created.id}`, { antigravity_payload: payload({ task_type: 'written-work' }), status_message: 'retyped by a writer' });
        expect([status, changed.status, changed.data.code]).toEqual([status, 403, 'task_type_edit_refused']);
        expect(changed.data.error).toMatch(/only Robert may change it now/);
        expect(changed.data.task_type).toEqual({ from: 'code-change', to: 'written-work' });
        const after = await read(created.id);
        expect(after.antigravity_payload.task_type).toBe('code-change');
        expect(after.version).toBe(before.version);
        expect(after.metadata?.status_message).toBeUndefined();
    }
});

test('a running dispatch of the task or of its QA run counts as dispatched, even while the board still says todo', async () => {
    for (const runId of [id => id, id => `qa--${id}`]) {
        raw.exec('DELETE FROM tasks');
        const created = await task({ status: 'todo' });
        runningDispatch(runId(created.id));
        const changed = await api('PATCH', `/${created.id}`, { antigravity_payload: payload({ task_type: 'visual' }) });
        expect(changed.status).toBe(403);
        expect(changed.data.error).toMatch(/run is in flight/);
        expect(await typeOf(created.id)).toBe('code-change');
        raw.exec('DELETE FROM task_dispatches');
    }
});

test('a write that dispatches the task and changes its type at once is refused', async () => {
    const created = await task({ status: 'todo' });
    const changed = await api('PATCH', `/${created.id}`, { status: 'in_progress', antigravity_payload: payload({ task_type: 'written-work' }) });
    expect(changed.status).toBe(403);
    expect(changed.data.error).toMatch(/this write moves it to in_progress/);
    const after = await read(created.id);
    expect(after.status).toBe('todo');
    expect(after.antigravity_payload.task_type).toBe('code-change');
});

// ── The executor never changes its own task's type ────────────────────────

test('an executor’s bridge credentials cannot change the type of the task it is running, by replacement or by delta', async () => {
    const created = await task({ status: 'in_progress' });
    runningDispatch(created.id);
    const bridge = { headers: { 'x-praxis-bridge-token': 'executor-bridge-token' } };
    const replaced = await api('PATCH', `/${created.id}`, { antigravity_payload: payload({ task_type: 'review-only' }) }, bridge);
    expect(replaced.status).toBe(403);
    expect(replaced.data.origin).toBe('unverified');
    const delta = await api('PATCH', `/${created.id}`, { payload_delta: { task_type: 'review-only' }, expected_version: created.version }, bridge);
    expect(delta.status).toBe(403);
    expect(delta.data.code).toBe('task_type_edit_refused');
    expect(await typeOf(created.id)).toBe('code-change');
});

test('the praxis-mind MCP’s nexus_task_update path is held to the same rule', async () => {
    process.env.NEXUS_URL = origin;
    let backends;
    jest.isolateModules(() => { backends = require('../../services/praxis-mind-mcp/lib/backends'); });
    const dispatched = await task({ status: 'in_progress' });
    await expect(backends.nexusTaskUpdate(dispatched.id, { antigravity_payload: payload({ task_type: 'general' }), expected_version: dispatched.version }))
        .rejects.toThrow(/403|only Robert may change it now/);
    expect(await typeOf(dispatched.id)).toBe('code-change');
    const queued = await task({ status: 'todo' });
    await backends.nexusTaskUpdate(queued.id, { antigravity_payload: payload({ task_type: 'general' }), expected_version: queued.version });
    expect(await typeOf(queued.id)).toBe('general');
});

// ── Robert: at any time ───────────────────────────────────────────────────

test('Robert’s operator credential may change the type at any phase', async () => {
    for (const status of ['in_progress', 'blocked', 'completed']) {
        raw.exec('DELETE FROM tasks');
        const created = await task({ status });
        runningDispatch(created.id);
        const changed = await api('PATCH', `/${created.id}`, { antigravity_payload: payload({ task_type: 'written-work' }),
            contract_change: { origin: 'operator', reason: 'Robert retyped the task on the bridge.' } }, { key: operatorKey });
        expect([status, changed.status]).toEqual([status, 200]);
        expect(await typeOf(created.id)).toBe('written-work');
        raw.exec('DELETE FROM task_dispatches');
    }
});

test('Praxis’s relay of Robert’s decision that declares payload.task_type changes it during execution, as a payload delta', async () => {
    const created = await task({ status: 'in_progress' });
    runningDispatch(created.id);
    const relayed = await api('PATCH', `/${created.id}`, { payload_delta: { task_type: 'written-work' }, expected_version: created.version,
        contract_change: relay() }, { key: runtimeKey });
    expect(relayed.status).toBe(200);
    const after = await read(created.id);
    expect(after.antigravity_payload.task_type).toBe('written-work');
    expect(after.antigravity_payload.prompt).toBe(payload().prompt);
});

test('a relayed decision that does not declare payload.task_type cannot change the type', async () => {
    const created = await task({ status: 'in_progress' });
    const relayed = await api('PATCH', `/${created.id}`, { payload_delta: { task_type: 'written-work', prompt: 'Apply the guard, then log it.' },
        expected_version: created.version, contract_change: relay(['payload.prompt']) }, { key: runtimeKey });
    expect(relayed.status).toBe(409);
    expect(relayed.data.code).toBe('contract_change_mixed');
    expect(relayed.data.undeclared_fields).toEqual(['payload.task_type']);
    const after = await read(created.id);
    expect(after.antigravity_payload).toMatchObject({ task_type: 'code-change', prompt: payload().prompt });
});

test('the runtime credential with no relayed decision is held to the before-dispatch rule', async () => {
    const dispatched = await task({ status: 'in_progress' });
    const refused = await api('PATCH', `/${dispatched.id}`, { antigravity_payload: payload({ task_type: 'general' }) }, { key: runtimeKey });
    expect(refused.status).toBe(403);
    const queued = await task({ status: 'todo' });
    const allowed = await api('PATCH', `/${queued.id}`, { antigravity_payload: payload({ task_type: 'general' }) }, { key: runtimeKey });
    expect(allowed.status).toBe(200);
    expect(await typeOf(queued.id)).toBe('general');
});

// ── What counts as a change ───────────────────────────────────────────────

test('a payload replacement that leaves task_type out keeps the declared type, from any writer, before or after dispatch', async () => {
    for (const status of ['todo', 'in_progress']) {
        raw.exec('DELETE FROM tasks');
        const created = await task({ status });
        const { task_type: _omitted, ...withoutType } = payload({ repair_context: 'round 2: call the guard in the second handler' });
        const changed = await api('PATCH', `/${created.id}`, { antigravity_payload: withoutType });
        expect([status, changed.status]).toEqual([status, 200]);
        const after = await read(created.id);
        expect(after.antigravity_payload).toMatchObject({ task_type: 'code-change', repair_context: 'round 2: call the guard in the second handler' });
    }
});

test('only a change of the effective type counts: the same type again, or an older tag made general, is allowed after dispatch', async () => {
    const same = await task({ status: 'in_progress' });
    expect((await api('PATCH', `/${same.id}`, { antigravity_payload: payload({ repair_context: 'note' }) })).status).toBe(200);
    const legacy = await task({ status: 'in_progress', antigravity_payload: payload({ task_type: 'maintenance' }) });
    expect((await api('PATCH', `/${legacy.id}`, { antigravity_payload: payload({ task_type: 'general' }) })).status).toBe(200);
    expect(await typeOf(legacy.id)).toBe('general');
});

test('after dispatch an older tag or unknown value cannot become a declared type, and clearing the payload is a change to general', async () => {
    for (const tag of ['maintenance', 'not-a-type']) {
        const tagged = await task({ status: 'in_progress', antigravity_payload: payload({ task_type: tag }) });
        const changed = await api('PATCH', `/${tagged.id}`, { antigravity_payload: payload({ task_type: 'code-change' }) });
        expect([tag, changed.status]).toEqual([tag, 403]);
        expect(changed.data.task_type).toEqual({ from: 'general', to: 'code-change' });
    }
    const dispatched = await task({ status: 'in_progress' });
    const cleared = await api('PATCH', `/${dispatched.id}`, { antigravity_payload: null });
    expect(cleared.status).toBe(403);
    expect(cleared.data.task_type).toEqual({ from: 'code-change', to: 'general' });
    expect(await typeOf(dispatched.id)).toBe('code-change');
    const queued = await task({ status: 'todo' });
    expect((await api('PATCH', `/${queued.id}`, { antigravity_payload: null })).status).toBe(200);
});

test('a payload delta cannot clear the type with null: it asks for the type meant', async () => {
    const created = await task({ status: 'todo' });
    const changed = await api('PATCH', `/${created.id}`, { payload_delta: { task_type: null }, expected_version: created.version });
    expect(changed.status).toBe(400);
    expect(changed.data.error).toMatch(/declare general/);
    expect(await typeOf(created.id)).toBe('code-change');
});
