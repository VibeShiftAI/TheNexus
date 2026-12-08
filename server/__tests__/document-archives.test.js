/**
 * Archiving a document record (task 472b1785, contract docs/contracts/document-review-deliverables.md §16).
 *
 * The Praxis tool route archives a duplicate record on Robert's instruction, cited by his saved chat message and
 * verified by Nexus, naming the record that stands in its place. The record, its revisions and history stay stored;
 * it leaves the lists and the Reviews surface; its page still opens and says it is archived; it can be restored as
 * it was. Archiving is refused, with every reason, while a review, a decision, an action, an outgoing message or
 * replacement work is still going on with it.
 *
 * Isolated NEXUS_DB_PATH, blob directory and project root; synthetic tasks, documents, chat messages and credentials.
 * Nothing here reaches the live database, Praxis or a real review.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');
const express = require('express');
const Database = require('better-sqlite3');
const { robertAsks } = require('./helpers/review-ground');

const nativeFetch = global.fetch;
const OPERATOR_KEY = 'operator-test-credential-archives-0123456789';
const RUNTIME_KEY = 'runtime-test-credential-archives-0123456789abcdef';
const PROJECT_ID = '55555555-5555-4555-8555-555555555555';
/** Registered the module design the first time (the record that stands). */
const FIRST_TASK = '66666666-6666-4666-8666-66666666666a';
/** Fixed one sentence and registered the same file again without its key (the duplicate). */
const FIX_TASK = '66666666-6666-4666-8666-66666666666b';
/** An active task that can wait on a document. */
const WAITER_TASK = '66666666-6666-4666-8666-66666666666c';
const V1 = '# Module design\n\nThe core, the modules and the configuration.\n';
const V2 = '# Module design\n\nThe core, the modules and the configuration, with the bookkeeper fixed.\n';
const ITEM = {
    id: 'adopt', question: 'Does the build follow this design?', recommendation: 'Adopt as written.',
    options: [{ id: 'adopt', label: 'Adopt', action: 'Build to it.' }, { id: 'hold', label: 'Hold', action: 'Wait.' }],
};

let db;
let base;
let server;
let workspace;
let projectRoot;
let file;

const runtime = { headers: { authorization: `Bearer ${RUNTIME_KEY}` } };
const operator = { headers: { authorization: `Bearer ${OPERATOR_KEY}` } };

async function api(method, url, body, { user = 'local_user', headers = {} } = {}) {
    const response = await nativeFetch(base + url, {
        method,
        headers: { 'content-type': 'application/json', 'x-test-user': user, ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const type = response.headers.get('content-type') || '';
    return { status: response.status, json: type.includes('application/json') ? await response.json() : await response.text() };
}

const store = () => db.documentReviews;
const rawDb = () => new Database(process.env.NEXUS_DB_PATH);
function rows(sql, ...params) {
    const raw = rawDb();
    try { return raw.prepare(sql).all(...params); } finally { raw.close(); }
}
const listIds = (query = '') => api('GET', `/api/documents?limit=100${query}`).then(r => { expect(r.status).toBe(200); return r.json.documents.map(d => d.id).sort(); });
const listTotal = (query = '') => api('GET', `/api/documents?limit=100${query}`).then(r => r.json.total);
const counts = () => api('GET', '/api/documents/counts').then(r => r.json.counts);
const read = id => api('GET', `/api/documents/${id}`).then(r => { expect(r.status).toBe(200); return r.json; });
const archive = (id, body, options = runtime) => api('POST', `/api/documents/${id}/archive`, body, options);
const restore = (id, body, options = operator) => api('POST', `/api/documents/${id}/restore`, body, options);

async function nextMillisecond() {
    const start = Date.now();
    while (Date.now() <= start) await new Promise(resolve => setImmediate(resolve));
}

function writeFile(name, content) {
    const target = path.join(projectRoot, 'docs', name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    return target;
}

/** A declared registration of `target`; without `key` it is identified by its path, as the duplicate was. */
function register(target, { key, task_id = FIRST_TASK, requires_review = false, intended_action = 'none', blocking_task_ids, review_ground, replaces } = {}) {
    return api('POST', '/api/documents', {
        path: target, title: 'Module design', project_id: PROJECT_ID, task_id, kind: 'design',
        deliverable: {
            purpose: 'The module design the build follows', requires_review, intended_action,
            ...(key ? { key } : {}), ...(blocking_task_ids ? { blocking_task_ids } : {}), ...(review_ground ? { review_ground } : {}),
        },
        ...(replaces ? { replaces } : {}),
    });
}

/** The record that stands (key module-design) and its duplicate (same file, a later task, identified by its path). */
async function realAndDuplicate(dupOptions = {}) {
    const real = await register(file, { key: 'module-design' });
    expect(real.status).toBe(201);
    const dup = await register(file, { task_id: FIX_TASK, ...dupOptions });
    expect(dup.status).toBe(201);
    expect(dup.json.document.id).not.toBe(real.json.document.id);
    expect(dup.json.document.deliverable_key).toBe(`path:${file}`);
    return { real: real.json, dup: dup.json };
}

/** A Praxis message naming the duplicate and the record that stands, as the report Robert answered did. */
const praxisReport = (dupId, realId) => '## Decisions for you\n\n'
    + `1. **Archive the duplicate document record.** I recommend yes. The first registration created a second record for the same file: [the duplicate](/documents/${dupId}). `
    + `The real one is [Module design](/documents/${realId}). Both point at the same file.\n2. **Push the repo.** I recommend yes.`;

/**
 * Save a Praxis message and Robert's answer in a new conversation. By default his answer is a reply-notes bundle
 * (dashboard/src/lib/chat-reply-notes.ts formatReplyNotes): a note under the Praxis message's reference, then a reply
 * to the latest message. `plain` saves his words as a plain message instead.
 */
async function conversation({ praxis, note = 'yes archive and push please', reply = 'Please unpause the local model.', opening = 'Robert, the fix passed its review.', plain = null, noteRef = null } = {}) {
    const chat = await db.createConversation('praxis');
    const said = await db.saveChatMessage({ conversation_id: chat.id, role: 'assistant', content: `${opening}\n\n${praxis}` });
    await nextMillisecond();
    const ref = noteRef || `nexus://conversation/${encodeURIComponent(chat.id)}/message/${encodeURIComponent(said.id)}`;
    const content = plain !== null ? plain : [
        `Praxis · ${said.created_at}\n> ${opening}\n${ref}\n\n${note}`,
        ...(reply ? [`Reply to the latest Praxis message\n\n${reply}`] : []),
    ].join('\n\n');
    const robert = await db.saveChatMessage({ conversation_id: chat.id, role: 'user', content });
    await nextMillisecond();
    return {
        chat, praxis: said, robert,
        ref: `nexus://conversation/${encodeURIComponent(chat.id)}/message/${encodeURIComponent(robert.id)}`,
        praxisRef: `nexus://conversation/${encodeURIComponent(chat.id)}/message/${encodeURIComponent(said.id)}`,
    };
}

/** Robert's instruction to archive `dupId` in favour of `realId`, and the request body citing it. */
async function instructed(dupId, realId, options = {}) {
    const said = await conversation({ praxis: praxisReport(dupId, realId), ...options });
    return { ...said, body: { standing_document_id: realId, instruction: { message_ref: said.ref, quote: options.quote || 'yes archive and push please' }, task_id: FIX_TASK } };
}

const reasonCodes = response => (response.json.reasons || []).map(r => r.code).sort();
const archiveRows = () => rows('SELECT * FROM review_document_archives ORDER BY created_at');

beforeEach(async () => {
    workspace = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-archives-')));
    process.env.NEXUS_DB_PATH = path.join(workspace, 'nexus.db');
    process.env.NEXUS_REVIEW_BLOB_DIR = path.join(workspace, 'review-blobs');
    process.env.NEXUS_OPERATOR_APPROVAL_KEY = OPERATOR_KEY;
    process.env.NEXUS_STAKEHOLDER_RUNTIME_KEY = RUNTIME_KEY;
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.resetModules();
    db = require('../../db');
    projectRoot = path.join(workspace, 'Bowery');
    fs.mkdirSync(projectRoot, { recursive: true });
    file = writeFile('module-design.md', V1);
    await db.upsertProject({ id: PROJECT_ID, name: 'Bowery', path: projectRoot });
    await db.createTask({ id: FIRST_TASK, project_id: PROJECT_ID, name: 'Write the module design', status: 'completed' });
    await db.createTask({ id: FIX_TASK, project_id: PROJECT_ID, name: 'Fix the bookkeeper sentence', status: 'completed' });
    await db.createTask({ id: WAITER_TASK, project_id: PROJECT_ID, name: 'Build the core', status: 'in_progress' });
    const createDocumentsRouter = require('../routes/documents');
    const app = express();
    app.use(express.json({ strict: false }));
    app.use('/api/documents', (req, _res, next) => {
        req.user = { id: String(req.headers['x-test-user'] || 'local_user'), role: 'admin', is_service: false };
        next();
    });
    app.use('/api/documents', createDocumentsRouter({ db, delivery: { deliver: jest.fn(async () => null) } }));
    server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
    await new Promise(resolve => server.close(resolve));
    global.fetch = nativeFetch;
    jest.restoreAllMocks();
    for (const key of ['NEXUS_DB_PATH', 'NEXUS_REVIEW_BLOB_DIR', 'NEXUS_OPERATOR_APPROVAL_KEY', 'NEXUS_STAKEHOLDER_RUNTIME_KEY']) delete process.env[key];
    jest.resetModules();
    fs.rmSync(workspace, { recursive: true, force: true });
});

describe('archiving the duplicate record (criterion 1)', () => {
    test('it leaves the lists, counts and Reviews; its link opens, says it is archived and names the record that stands; nothing is deleted', async () => {
        const { real, dup } = await realAndDuplicate();
        const { body, ref, praxisRef } = await instructed(dup.document.id, real.document.id);
        expect(await listIds()).toEqual([real.document.id, dup.document.id].sort());
        expect(await counts()).toMatchObject({ reference: 2 });
        const kept = () => ({
            document: rows('SELECT * FROM review_documents WHERE id = ?', dup.document.id),
            revisions: rows('SELECT * FROM review_document_revisions WHERE document_id = ?', dup.document.id),
            registrations: rows('SELECT * FROM review_document_registrations WHERE document_id = ?', dup.document.id),
        });
        const before = kept();
        expect(before.revisions).toHaveLength(1);

        const archived = await archive(dup.document.id, body);
        expect(archived.status).toBe(201);
        expect(archived.json).toMatchObject({
            duplicate: false,
            archive: {
                document_id: dup.document.id, in_force: true, authority: 'runtime_credential', task_id: FIX_TASK, restored_at: null,
                standing: { document_id: real.document.id, title: 'Module design', exists: true, review_path: `/documents/${real.document.id}`, deliverable_key: 'module-design', archived: false },
                instruction: {
                    action: 'archive', message_ref: ref, quote: 'yes archive and push please', section: 'note',
                    answers: { message_ref: praxisRef, via: 'reply_note', role: 'assistant' },
                    record_named_in: 'answered_message', standing_named_in: 'answered_message',
                },
                previous: { review_status: 'reference', requires_review: false, current_revision_id: dup.revision.id, revision_count: 1 },
            },
        });

        // Gone from every list, total, count and filter (the Reviews surface reads these), still there by id.
        expect(await listIds()).toEqual([real.document.id]);
        expect(await listTotal()).toBe(1);
        expect(await listIds('&status=reference')).toEqual([real.document.id]);
        expect(await listIds(`&task_id=${FIX_TASK}`)).toEqual([]);
        expect(await listIds('&q=Module')).toEqual([real.document.id]);
        expect(await listIds(`&project_id=${PROJECT_ID}`)).toEqual([real.document.id]);
        expect(await counts()).toMatchObject({ reference: 1, needs_review: 0 });

        const page = await read(dup.document.id);
        expect(page.archive).toMatchObject({ in_force: true, standing: { document_id: real.document.id, review_path: `/documents/${real.document.id}` } });
        expect(page.archive.message).toMatch(/This record is archived: “Module design” stands in its place\. Nothing was deleted/);
        expect(page.reviewable).toMatchObject({ ok: false, reason: 'archived' });
        expect(page.revision.id).toBe(dup.revision.id);
        expect(page.content).toBe(V1);
        expect(page.file_state).toBe('archived');
        expect(page.links).toMatchObject({ archive_path: `/api/documents/${dup.document.id}/archive`, restore_path: `/api/documents/${dup.document.id}/restore` });
        const history = await api('GET', `/api/documents/${dup.document.id}/history`);
        expect(history.status).toBe(200);
        expect(history.json.revisions.map(r => r.id)).toEqual([dup.revision.id]);
        expect(history.json.registrations.map(r => r.id)).toEqual([dup.receipt.id]);
        expect(kept()).toEqual(before);

        // The record that stands says which records are archived in its favour.
        expect((await read(real.document.id)).archived_records).toEqual([
            expect.objectContaining({ document_id: dup.document.id, archived: true, archive_id: archived.json.archive.id }),
        ]);
        const events = rows("SELECT * FROM ag_events WHERE event_type = 'document_archived'");
        expect(events).toHaveLength(1);
        expect(JSON.parse(events[0].metadata)).toMatchObject({ document_id: dup.document.id, standing_document_id: real.document.id, message_ref: ref });
        expect(archiveRows()).toHaveLength(1);
    });

    test('while archived it is frozen: reading it records no new bytes, and every write to it is refused naming the record that stands', async () => {
        const { real, dup } = await realAndDuplicate();
        const { body } = await instructed(dup.document.id, real.document.id);
        expect((await archive(dup.document.id, body)).status).toBe(201);
        writeFile('module-design.md', V2);

        const page = await read(dup.document.id);
        expect(page.content).toBe(V1);
        expect(rows('SELECT id FROM review_document_revisions WHERE document_id = ?', dup.document.id)).toHaveLength(1);

        // A registration of the same file without its key reaches the duplicate's path key: refused, with the key to use.
        const again = await register(file, { task_id: FIX_TASK });
        expect(again.status).toBe(409);
        expect(again.json).toMatchObject({ code: 'document_archived', archive: { document_id: dup.document.id, standing: { document_id: real.document.id, deliverable_key: 'module-design' } } });
        expect(again.json.error).toMatch(/deliverable key module-design/);
        const plain = await api('POST', '/api/documents', { path: file, task_id: FIX_TASK });
        expect(plain).toMatchObject({ status: 409, json: { code: 'document_archived' } });
        for (const [method, url, payload] of [
            ['POST', `/api/documents/${dup.document.id}/reviews`, {}],
            ['POST', `/api/documents/${dup.document.id}/request-review`, {}],
            ['POST', `/api/documents/${dup.document.id}/decisions`, { decision: 'approve', revision_id: dup.revision.id }],
            ['PUT', `/api/documents/${dup.document.id}/content`, { content: V2 }],
            ['POST', `/api/documents/${dup.document.id}/replacements`, {}],
            ['PUT', `/api/documents/${dup.document.id}/outgoing`, {}],
            ['POST', `/api/documents/${dup.document.id}/agent-reviews`, {}],
        ]) {
            const refused = await api(method, url, payload, operator);
            expect([url, refused.status, refused.json.code]).toEqual([url, 409, 'document_archived']);
        }
        expect(rows('SELECT * FROM document_reviews WHERE document_id = ?', dup.document.id)).toEqual([]);
        expect(store().getDocument(dup.document.id).requires_review).toBe(false);
        // The record that stands takes the fixed bytes under its own key.
        const fixed = await register(file, { key: 'module-design', task_id: FIX_TASK });
        expect(fixed.status).toBe(200);
        expect(fixed.json.document.id).toBe(real.document.id);
    });

    test('an archived record leaves the Mail lists too', async () => {
        const { real, dup } = await realAndDuplicate();
        const raw = rawDb();
        try {
            raw.prepare(`INSERT INTO review_document_outgoing (document_id, delivery_id, revision_id, content_hash, envelope_hash, envelope, provenance, status, created_at, updated_at)
                VALUES (?, 'delivery-cancelled', ?, ?, ?, ?, ?, 'cancelled', ?, ?)`).run(dup.document.id, dup.revision.id, dup.revision.content_hash, 'e'.repeat(64),
                JSON.stringify({ subject: 'Synthetic', text: 'Synthetic' }), JSON.stringify({ project_id: PROJECT_ID, task_id: FIX_TASK }), new Date().toISOString(), new Date().toISOString());
        } finally { raw.close(); }
        const cancelled = () => api('GET', '/api/documents/mail-drafts?folder=cancelled').then(r => r.json);
        expect((await cancelled()).counts).toMatchObject({ cancelled: 1 });
        const { body } = await instructed(dup.document.id, real.document.id);
        expect((await archive(dup.document.id, body)).status).toBe(201);
        expect((await cancelled()).counts).toMatchObject({ cancelled: 0 });
    });

    test('an archived record never makes a path name ambiguous, and a name that reaches it retires nothing', async () => {
        const { real, dup } = await realAndDuplicate();
        // Before the archive the shared path is two records, so a later deliverable naming the path is ambiguous.
        const before = await register(writeFile('module-design-v2.md', V2), { key: 'module-design-v2', task_id: FIX_TASK, replaces: [{ path: file }] });
        expect(before.status).toBe(201);
        expect(before.json.replaces).toEqual([expect.objectContaining({ outcome: 'ambiguous' })]);
        const { body } = await instructed(dup.document.id, real.document.id);
        expect((await archive(dup.document.id, body)).status).toBe(201);

        // After it, the path names only the record that stands; a name by the archived record's own id reaches it but
        // reports it archived and retires nothing.
        const after = await register(writeFile('module-design-v3.md', V2), { key: 'module-design-v3', task_id: FIX_TASK, replaces: [{ path: file }, { document_id: dup.document.id }] });
        expect(after.status).toBe(201);
        const [byPath, byId] = after.json.replaces;
        expect(byPath).toMatchObject({ named_as: { path: file }, outcome: 'not_waiting', target: { document_id: real.document.id }, candidates: [] });
        expect(byPath.reasons.map(r => r.code)).toEqual(['reference']);
        expect(byId).toMatchObject({ named_as: { document_id: dup.document.id }, outcome: 'not_waiting', target: { document_id: dup.document.id } });
        expect(byId.reasons).toEqual([expect.objectContaining({ code: 'archived', standing_document_id: real.document.id, message: expect.stringMatching(/^It is archived/) })]);
        expect(store().listRetirements(dup.document.id)).toEqual([]);
        expect(store().findOpenArchive(dup.document.id)).toMatchObject({ standing_document_id: real.document.id });
    });

    test('reading an archived record settles nothing on it or around it: its page, readiness and replacement reads', async () => {
        const { real, dup } = await realAndDuplicate();
        const { body } = await instructed(dup.document.id, real.document.id);
        expect((await archive(dup.document.id, body)).status).toBe(201);
        // State the routes cannot reach any more (they refuse every write to an archived record), written to the store
        // directly: replacement work whose task was cancelled, and another document's name still pending on it.
        const CANCELLED_TASK = '66666666-6666-4666-8666-66666666666d';
        await db.createTask({ id: CANCELLED_TASK, project_id: PROJECT_ID, name: 'Rewrite the module design', status: 'cancelled' });
        const work = store().insertReplacement({ document_id: dup.document.id, base_revision_id: dup.revision.id, client_request_id: 'synthetic-req-frozen', task_id: CANCELLED_TASK, state: 'accepted', accepted_by: 'local_user' });
        const successor = await register(writeFile('module-design-v2.md', V2), { key: 'module-design-v2', task_id: FIX_TASK, replaces: [{ document_id: dup.document.id }] });
        expect(successor.status).toBe(201);
        const [name] = successor.json.replaces;
        const raw = rawDb();
        try { raw.prepare("UPDATE review_document_supersessions SET outcome = 'pending', reasons = '[]' WHERE id = ?").run(name.id); } finally { raw.close(); }
        const snapshot = () => ({
            replacement: rows('SELECT * FROM review_document_replacements WHERE id = ?', work.id),
            name: rows('SELECT * FROM review_document_supersessions WHERE id = ?', name.id),
            retirements: rows('SELECT * FROM review_document_retirements WHERE document_id = ?', dup.document.id),
            revisions: rows('SELECT id FROM review_document_revisions WHERE document_id = ?', dup.document.id),
        });
        const frozen = snapshot();
        expect(frozen.replacement[0].state).toBe('accepted');
        expect(frozen.name[0].outcome).toBe('pending');

        expect((await api('GET', `/api/documents/${dup.document.id}`)).status).toBe(200);
        expect((await api('GET', `/api/documents/${dup.document.id}/readiness?revision=${dup.revision.id}`)).status).toBe(200);
        expect((await api('GET', `/api/documents/${dup.document.id}/replacements`)).status).toBe(200);
        expect((await api('GET', `/api/documents/${dup.document.id}/replacements/${work.id}`)).status).toBe(200);
        expect(snapshot()).toEqual(frozen);

        // A list read applies every pending name, as it always does: the name reaches the archived record, reports it
        // archived and retires nothing.
        await listIds();
        expect(rows('SELECT outcome, reasons FROM review_document_supersessions WHERE id = ?', name.id).map(r => [r.outcome, JSON.parse(r.reasons).map(x => x.code)]))
            .toEqual([['not_waiting', ['archived']]]);
        expect(snapshot().retirements).toEqual([]);
        expect(snapshot().replacement).toEqual(frozen.replacement);
    });
});

describe('restoring it (criterion 2)', () => {
    test('Robert restores it from its page and it is back as it was', async () => {
        const { real, dup } = await realAndDuplicate();
        const { body } = await instructed(dup.document.id, real.document.id);
        const before = store().getDocument(dup.document.id);
        const listRowBefore = store().getDocumentListRow(dup.document.id);
        const archived = await archive(dup.document.id, body);
        expect(archived.status).toBe(201);

        const restored = await restore(dup.document.id);
        expect(restored.status).toBe(200);
        expect(restored.json).toMatchObject({
            restored_as_it_was: true, changed_since_archive: [], review_status: 'reference',
            archive: { id: archived.json.archive.id, in_force: false, restored_by: 'local_user', restored_authority: 'operator_credential', restore_instruction: null },
        });
        expect(store().getDocument(dup.document.id)).toEqual(before);
        expect(store().getDocumentListRow(dup.document.id)).toEqual(listRowBefore);
        expect(await listIds()).toEqual([real.document.id, dup.document.id].sort());
        expect(await counts()).toMatchObject({ reference: 2 });
        const page = await read(dup.document.id);
        expect(page.archive).toBeNull();
        expect(page.reviewable.reason).not.toBe('archived');
        expect(page.archive_history).toEqual([expect.objectContaining({ id: archived.json.archive.id, in_force: false })]);
        expect((await read(real.document.id)).archived_records).toEqual([]);
        expect(rows("SELECT * FROM ag_events WHERE event_type = 'document_restored'")).toHaveLength(1);
        // Writes reach it again.
        expect((await api('POST', `/api/documents/${dup.document.id}/reviews`, {})).status).toBe(201);
    });

    test('restore needs Robert’s own proof, or his later cited instruction through the runtime', async () => {
        const { real, dup } = await realAndDuplicate();
        const { body, ref } = await instructed(dup.document.id, real.document.id);
        // Nothing to restore before it is archived.
        expect(await restore(dup.document.id)).toMatchObject({ status: 409, json: { code: 'not_archived' } });
        expect((await archive(dup.document.id, body)).status).toBe(201);

        expect(await restore(dup.document.id, undefined, {})).toMatchObject({ status: 403, json: { code: 'operator_required' } });
        expect(await restore(dup.document.id, undefined, runtime)).toMatchObject({ status: 403, json: { code: 'operator_required' } });
        expect(await restore(dup.document.id, undefined, { headers: { ...operator.headers, 'sec-fetch-site': 'cross-site' } })).toMatchObject({ status: 403, json: { code: 'cross_site' } });
        // His archive instruction is not a restore instruction, and it is older than the archive.
        expect(await restore(dup.document.id, { instruction: { message_ref: ref, quote: 'yes archive and push please' } }, runtime))
            .toMatchObject({ status: 403, json: { code: 'instruction_before_archive' } });
        expect(await restore(dup.document.id, { instruction: { message_ref: ref, quote: 'yes archive and push please' } }, operator))
            .toMatchObject({ status: 403, json: { code: 'runtime_required' } });

        const later = await conversation({ praxis: `Should I restore [the archived record](/documents/${dup.document.id})?`, plain: 'yes, restore it please' });
        const restored = await restore(dup.document.id, { instruction: { message_ref: later.ref, quote: 'yes, restore it please' } }, runtime);
        expect(restored.status).toBe(200);
        expect(restored.json).toMatchObject({
            restored_as_it_was: true,
            archive: { restored_authority: 'runtime_credential', restore_instruction: { action: 'restore', message_ref: later.ref, answers: { via: 'previous_message', message_ref: later.praxisRef }, record_named_in: 'answered_message' } },
        });
        expect(await restore(dup.document.id)).toMatchObject({ status: 409, json: { code: 'not_archived' } });
    });

    test('a restore checked against one archive restores nothing if another is in force by the time it writes', async () => {
        const { real, dup } = await realAndDuplicate();
        const { body } = await instructed(dup.document.id, real.document.id);
        const first = await archive(dup.document.id, body);
        expect(first.status).toBe(201);
        const later = await conversation({ praxis: `Should I restore [the archived record](/documents/${dup.document.id})?`, plain: 'yes, restore it please' });
        // While the route reads his restore instruction, the record is restored from its page and archived again on a
        // newer instruction; his message is older than that second archive, so it must not undo it.
        const readMessage = db.getChatMessageById.bind(db);
        let second = null;
        jest.spyOn(db, 'getChatMessageById').mockImplementation(async id => {
            if (!second) {
                store().restoreDocument(dup.document.id, { actorId: 'local_user', authority: 'operator_credential' });
                second = store().archiveDocument({
                    targetId: dup.document.id, standingId: real.document.id, actorId: 'synthetic-runtime', authority: 'runtime_credential',
                    instruction: { message_ref: 'nexus://conversation/synthetic/message/newer', quote: 'archive it again' },
                }).archive;
            }
            return readMessage(id);
        });
        const refused = await restore(dup.document.id, { instruction: { message_ref: later.ref, quote: 'yes, restore it please' } }, runtime);
        expect(refused).toMatchObject({ status: 409, json: { code: 'archive_changed', archive: { id: second.id, in_force: true } } });
        expect(second.id).not.toBe(first.json.archive.id);
        expect(store().findOpenArchive(dup.document.id).id).toBe(second.id);
        expect(rows("SELECT * FROM ag_events WHERE event_type = 'document_restored'")).toHaveLength(1);
    });

    test('the same instruction replays without a second archive, and never archives it again after a restore', async () => {
        const { real, dup } = await realAndDuplicate();
        const { body } = await instructed(dup.document.id, real.document.id);
        const first = await archive(dup.document.id, body);
        expect(first.status).toBe(201);
        const replay = await archive(dup.document.id, body);
        expect(replay.status).toBe(200);
        expect(replay.json).toMatchObject({ duplicate: true, archive: { id: first.json.archive.id } });
        // A different instruction while it is archived.
        const second = await instructed(dup.document.id, real.document.id);
        expect(await archive(dup.document.id, second.body)).toMatchObject({ status: 409, json: { code: 'already_archived' } });
        expect((await restore(dup.document.id)).status).toBe(200);
        expect(await archive(dup.document.id, body)).toMatchObject({ status: 409, json: { code: 'instruction_used' } });
        // A new instruction archives it again.
        expect((await archive(dup.document.id, second.body)).status).toBe(201);
        expect(archiveRows().map(row => [row.document_id, row.restored_at === null])).toEqual([[dup.document.id, false], [dup.document.id, true]]);
        expect(rows("SELECT * FROM ag_events WHERE event_type = 'document_archived'")).toHaveLength(2);
    });

    test('the archive record is immutable except for its restoration, recorded once', async () => {
        const { real, dup } = await realAndDuplicate();
        const { body } = await instructed(dup.document.id, real.document.id);
        const { json } = await archive(dup.document.id, body);
        const raw = rawDb();
        try {
            expect(() => raw.prepare('UPDATE review_document_archives SET standing_document_id = ? WHERE id = ?').run(dup.document.id + 'x', json.archive.id)).toThrow(/immutable/);
            expect(() => raw.prepare("UPDATE review_document_archives SET message_ref = 'x' WHERE id = ?").run(json.archive.id)).toThrow(/immutable/);
            raw.prepare("UPDATE review_document_archives SET restored_at = '2026-12-08T00:00:00.000Z', restored_by = 'x', restored_authority = 'operator_credential' WHERE id = ?").run(json.archive.id);
            expect(() => raw.prepare("UPDATE review_document_archives SET restored_at = '2026-12-09T00:00:00.000Z' WHERE id = ?").run(json.archive.id)).toThrow(/restored once/);
        } finally { raw.close(); }
    });
});

describe('archiving is refused, with the reason, while something is still going on with the record (criterion 3)', () => {
    async function expectRefused(dupId, realId, codes) {
        const { body } = await instructed(dupId, realId);
        const refused = await archive(dupId, body);
        expect(refused.status).toBe(409);
        expect(refused.json.code).toBe('archive_refused');
        expect(reasonCodes(refused)).toEqual([...codes].sort());
        for (const reason of refused.json.reasons) expect(reason.message).toEqual(expect.any(String));
        expect(refused.json.error).toMatch(/^It cannot be archived: /);
        expect(rows('SELECT * FROM review_document_archives WHERE document_id = ?', dupId)).toEqual([]);
        expect(await listIds()).toContain(dupId);
        return refused;
    }

    test('a review in progress: waiting for his review', async () => {
        const ask = await robertAsks(db, 'Show me the module design when it is ready.');
        const { real, dup } = await realAndDuplicate({ requires_review: true, review_ground: ask });
        expect(store().getReviewStatus(dup.document.id)).toBe('needs_review');
        const refused = await expectRefused(dup.document.id, real.document.id, ['review_waiting']);
        expect(refused.json.reasons[0].message).toMatch(/waiting for your review/);
    });

    test('a review in progress: an open review round with a comment', async () => {
        const { real, dup } = await realAndDuplicate();
        const opened = await api('POST', `/api/documents/${dup.document.id}/reviews`, {});
        expect(opened.status).toBe(201);
        expect((await api('POST', `/api/documents/reviews/${opened.json.review.id}/comments`, { kind: 'document', body: 'Not sent yet.' })).status).toBe(201);
        const refused = await expectRefused(dup.document.id, real.document.id, ['review_draft']);
        expect(refused.json.reasons[0]).toMatchObject({ review_ids: [opened.json.review.id], comment_count: 1 });
    });

    test('a review in progress: a finished review that has not reached Praxis', async () => {
        const { real, dup } = await realAndDuplicate();
        const opened = await api('POST', `/api/documents/${dup.document.id}/reviews`, {});
        const raw = rawDb();
        try {
            raw.prepare("UPDATE document_reviews SET status = 'submitted' WHERE id = ?").run(opened.json.review.id);
            raw.prepare(`INSERT INTO document_review_submissions (id, review_id, document_id, revision_id, payload, message_text, delivery_status, created_at, updated_at)
                VALUES ('submission-1', ?, ?, ?, '{}', 'Synthetic', 'failed', ?, ?)`).run(opened.json.review.id, dup.document.id, dup.revision.id, new Date().toISOString(), new Date().toISOString());
        } finally { raw.close(); }
        const refused = await expectRefused(dup.document.id, real.document.id, ['review_undelivered']);
        expect(refused.json.reasons[0]).toMatchObject({ submission_ids: ['submission-1'] });
        expect(refused.json.reasons[0].message).toMatch(/not reached Praxis yet \(failed\)/);
    });

    test('a pending decision: unanswered decision items on its current version', async () => {
        const real = await register(file, { key: 'module-design' });
        const dup = await api('POST', '/api/documents', { path: file, task_id: FIX_TASK, metadata: { decision_items: [ITEM] } });
        expect(dup.status).toBe(201);
        await expectRefused(dup.json.document.id, real.json.document.id, ['decision_pending']);
    });

    test("a pending decision: an agent's review waiting for his choices", async () => {
        const { real, dup } = await realAndDuplicate();
        const raw = rawDb();
        try {
            raw.prepare('INSERT INTO document_agent_reviews (id, document_id, client_request_id, data) VALUES (?, ?, ?, ?)')
                .run('agent-review-1', dup.document.id, 'synthetic-agent-1', JSON.stringify({ id: 'agent-review-1', status: 'submitted', base_revision_id: dup.revision.id }));
        } finally { raw.close(); }
        const refused = await expectRefused(dup.document.id, real.document.id, ['decision_pending']);
        expect(refused.json.reasons[0].message).toMatch(/agent's review/);
    });

    test('a pending action: an approved record whose intended action (publish) Nexus cannot tell is settled', async () => {
        // An intended action is declared with a request for review; once Robert approves, the review is done and the action is still to come.
        const { real, dup } = await realAndDuplicate({ requires_review: true, intended_action: 'publish' });
        expect((await api('POST', `/api/documents/${dup.document.id}/decisions`, { decision: 'approve', revision_id: dup.revision.id }, operator)).status).toBe(201);
        expect(store().getReviewStatus(dup.document.id)).toBe('approved');
        const refused = await expectRefused(dup.document.id, real.document.id, ['action_pending']);
        expect(refused.json.reasons[0]).toMatchObject({ intended_action: 'publish' });
    });

    test('a pending action: an active task waiting on it (with the review it waits for)', async () => {
        const { real, dup } = await realAndDuplicate({ requires_review: true, blocking_task_ids: [WAITER_TASK] });
        const refused = await expectRefused(dup.document.id, real.document.id, ['review_waiting', 'tasks_waiting']);
        expect(refused.json.reasons.find(r => r.code === 'tasks_waiting')).toMatchObject({ task_ids: [WAITER_TASK] });
    });

    test('an outgoing message that is not sent (a sent one does not hold it)', async () => {
        const { real, dup } = await realAndDuplicate();
        const raw = rawDb();
        const insert = status => raw.prepare(`INSERT OR REPLACE INTO review_document_outgoing (document_id, delivery_id, revision_id, content_hash, envelope_hash, envelope, provenance, status, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(dup.document.id, `delivery-${status}`, dup.revision.id, dup.revision.content_hash, 'e'.repeat(64),
            JSON.stringify({ subject: 'Synthetic', text: 'Synthetic' }), JSON.stringify({ project_id: PROJECT_ID, task_id: FIX_TASK }), status, new Date().toISOString(), new Date().toISOString());
        try {
            for (const status of ['draft', 'approved', 'delivering', 'uncertain']) {
                insert(status);
                const { body } = await instructed(dup.document.id, real.document.id);
                const refused = await archive(dup.document.id, body);
                expect([status, refused.status, reasonCodes(refused)]).toEqual([status, 409, ['outgoing_message']]);
                expect(refused.json.reasons[0]).toMatchObject({ outgoing_status: status });
            }
            insert('sent');
        } finally { raw.close(); }
        const { body } = await instructed(dup.document.id, real.document.id);
        expect((await archive(dup.document.id, body)).status).toBe(201);
    });

    test('replacement work: open, or a failed attempt governing its current version', async () => {
        const { real, dup } = await realAndDuplicate();
        const work = store().insertReplacement({ document_id: dup.document.id, base_revision_id: dup.revision.id, client_request_id: 'synthetic-req-1', task_id: WAITER_TASK, state: 'accepted', accepted_by: 'local_user' });
        const refused = await expectRefused(dup.document.id, real.document.id, ['replacement_work']);
        expect(refused.json.reasons[0]).toMatchObject({ replacement_id: work.id, replacement_state: 'accepted', task_id: WAITER_TASK });
        store().updateReplacement(work.id, { state: 'failed', result_revision_id: dup.revision.id });
        const failed = await expectRefused(dup.document.id, real.document.id, ['replacement_work']);
        expect(failed.json.reasons[0].message).toMatch(/failed .* waits for a recovery/);
    });

    test('replacement work: another document names it as the record it replaces and has not retired it yet', async () => {
        const ask = await robertAsks(db, 'Show me the module design when it is ready.');
        const { real, dup } = await realAndDuplicate({ requires_review: true, review_ground: ask });
        // A reference document (not waiting for review itself) names the duplicate: the name waits, pending, until it is.
        const successor = await register(writeFile('module-design-v2.md', V2), { key: 'module-design-v2', task_id: FIX_TASK, replaces: [{ document_id: dup.document.id }] });
        expect(successor.status).toBe(201);
        expect(successor.json.replaces).toEqual([expect.objectContaining({ outcome: 'pending', target: expect.objectContaining({ document_id: dup.document.id }) })]);
        const refused = await expectRefused(dup.document.id, real.document.id, ['review_waiting', 'replacement_work']);
        const pending = refused.json.reasons.find(r => r.code === 'replacement_work');
        expect(pending).toMatchObject({ replacing_document_ids: [successor.json.document.id] });
        expect(pending.message).toMatch(/^A replacing document names it as the record it replaces and has not retired it yet/);
    });

    test('every reason is listed when several apply', async () => {
        const { real, dup } = await realAndDuplicate({ requires_review: true, intended_action: 'send', blocking_task_ids: [WAITER_TASK] });
        await api('POST', `/api/documents/${dup.document.id}/reviews`, {});
        await expectRefused(dup.document.id, real.document.id, ['review_waiting', 'review_draft', 'action_pending', 'tasks_waiting']);
    });

    test('an archive never points at an archived record', async () => {
        const { real, dup } = await realAndDuplicate();
        const third = await register(writeFile('module-design-copy.md', V1), { key: 'module-design-copy', task_id: FIX_TASK });
        expect(third.status).toBe(201);
        const { body } = await instructed(dup.document.id, real.document.id);
        expect((await archive(dup.document.id, body)).status).toBe(201);
        // The record that stands cannot be archived while it stands for one.
        const standing = await instructed(real.document.id, third.json.document.id);
        const refused = await archive(real.document.id, standing.body);
        expect(refused.status).toBe(409);
        expect(reasonCodes(refused)).toEqual(['stands_for_archived']);
        expect(refused.json.reasons[0]).toMatchObject({ document_ids: [dup.document.id] });
        // An archived record cannot stand for another.
        const onArchived = await instructed(third.json.document.id, dup.document.id);
        expect(await archive(third.json.document.id, onArchived.body)).toMatchObject({ status: 409, json: { code: 'standing_archived' } });
        expect(archiveRows()).toHaveLength(1);
    });
});

describe("the Praxis route acts only on Robert's cited instruction (criterion 4)", () => {
    let real;
    let dup;
    beforeEach(async () => { ({ real, dup } = await realAndDuplicate()); });

    async function expectNotHeld(body, status, code, options = runtime) {
        const refused = await archive(dup.document.id, body, options);
        expect([refused.status, refused.json.code]).toEqual([status, code]);
        expect(archiveRows()).toEqual([]);
        return refused;
    }

    test('only the runtime credential: no credential, the operator credential and a bridge token are refused, an unconfigured key fails closed', async () => {
        const { body } = await instructed(dup.document.id, real.document.id);
        await expectNotHeld(body, 403, 'runtime_required', {});
        await expectNotHeld(body, 403, 'runtime_required', operator);
        await expectNotHeld(body, 403, 'runtime_required', { headers: { ...runtime.headers, 'x-praxis-bridge-token': 'bridge' } });
        process.env.NEXUS_STAKEHOLDER_RUNTIME_KEY = OPERATOR_KEY;
        await expectNotHeld(body, 503, 'runtime_credential_unconfigured');
    });

    test('a malformed request is refused before anything is read', async () => {
        const { body } = await instructed(dup.document.id, real.document.id);
        await expectNotHeld({ ...body, force: true }, 400, 'invalid_archive');
        await expectNotHeld({ ...body, standing_document_id: undefined }, 400, 'invalid_archive');
        await expectNotHeld({ ...body, instruction: undefined }, 400, 'invalid_instruction');
        await expectNotHeld({ ...body, instruction: { ...body.instruction, approved: true } }, 400, 'invalid_instruction');
        await expectNotHeld({ ...body, instruction: { ...body.instruction, message_ref: 'message-1' } }, 400, 'invalid_instruction');
        await expectNotHeld({ ...body, instruction: { ...body.instruction, quote: 'x'.repeat(2001) } }, 400, 'invalid_instruction');
        await expectNotHeld({ ...body, standing_document_id: dup.document.id }, 400, 'standing_is_self');
        await expectNotHeld({ ...body, standing_document_id: 'no-such-record' }, 404, 'standing_not_found');
        expect((await archive('no-such-record', body)).status).toBe(404);
    });

    test('the message must exist in the cited conversation and be his own', async () => {
        const said = await instructed(dup.document.id, real.document.id);
        const other = await db.createConversation('praxis');
        await expectNotHeld({ ...said.body, instruction: { message_ref: `nexus://conversation/${said.chat.id}/message/missing`, quote: 'yes archive and push please' } }, 403, 'message_not_found');
        await expectNotHeld({ ...said.body, instruction: { message_ref: `nexus://conversation/${other.id}/message/${said.robert.id}`, quote: 'yes archive and push please' } }, 403, 'message_other_conversation');
        await expectNotHeld({ ...said.body, instruction: { message_ref: said.praxisRef, quote: 'Archive the duplicate document record.' } }, 403, 'not_robert');
    });

    test('the quote must be his own words asking to archive', async () => {
        const said = await instructed(dup.document.id, real.document.id, { opening: 'Robert, archive the duplicate record now.' });
        const cite = quote => ({ ...said.body, instruction: { message_ref: said.ref, quote } });
        await expectNotHeld(cite('archive everything'), 403, 'quote_not_found');
        const copied = await expectNotHeld(cite('archive the duplicate record now'), 403, 'quote_not_found');
        expect(copied.json.error).toMatch(/only in the lines a reply bundle copies from the Praxis message/);
        await expectNotHeld(cite('Please unpause the local model.'), 403, 'quote_not_an_instruction');

        const negated = await instructed(dup.document.id, real.document.id, { note: 'Please do not archive it yet', quote: 'archive it yet' });
        const refused = await expectNotHeld(negated.body, 403, 'quote_not_an_instruction');
        expect(refused.json.error).toMatch(/says no before archive/);
        const question = await instructed(dup.document.id, real.document.id, { note: 'Should we archive it?', quote: 'Should we archive it?' });
        await expectNotHeld(question.body, 403, 'quote_not_an_instruction');
        const request = await instructed(dup.document.id, real.document.id, { note: 'Can you archive it?', quote: 'Can you archive it?' });
        expect((await archive(dup.document.id, request.body)).status).toBe(201);
    });

    test('the record must be named as the one to archive, and the record that stands must be named; a swap is refused', async () => {
        // Swapped: the record that stands named as the one to archive.
        const said = await instructed(dup.document.id, real.document.id);
        const swapped = await archive(real.document.id, { ...said.body, standing_document_id: dup.document.id });
        expect([swapped.status, swapped.json.code]).toEqual([403, 'record_not_named']);
        // Neither named.
        const vague = await instructed(dup.document.id, real.document.id, { praxis: 'Archive the duplicate document record? I recommend yes.' });
        await expectNotHeld(vague.body, 403, 'record_not_named');
        // Only the duplicate named.
        const half = await instructed(dup.document.id, real.document.id, { praxis: `Archive [the duplicate](/documents/${dup.document.id})? I recommend yes.` });
        await expectNotHeld(half.body, 403, 'standing_not_named');
        // Both in the one sentence: it does not say which.
        const both = await instructed(dup.document.id, real.document.id, { praxis: `Archive one of the duplicate records, /documents/${dup.document.id} or /documents/${real.document.id}?` });
        await expectNotHeld(both.body, 403, 'names_both_records');
        // A short id is not the record's id.
        const short = await instructed(dup.document.id, real.document.id, { praxis: `Archive the duplicate ${dup.document.id.slice(0, 8)}. The real one is ${real.document.id}.` });
        await expectNotHeld(short.body, 403, 'record_not_named');
        // Named in his own note instead of the Praxis message.
        const inNote = await instructed(dup.document.id, real.document.id, { praxis: 'Two records point at the same file.', note: `yes archive ${dup.document.id} and keep\n${real.document.id}`, quote: `yes archive ${dup.document.id} and keep` });
        const held = await archive(dup.document.id, inNote.body);
        expect(held.status).toBe(201);
        expect(held.json.archive.instruction).toMatchObject({ record_named_in: 'note', standing_named_in: 'note' });
    });

    test('Nexus must be able to tell which Praxis message his words answer', async () => {
        const elsewhere = await conversation({ praxis: praxisReport(dup.document.id, real.document.id) });
        const noted = await instructed(dup.document.id, real.document.id, { noteRef: elsewhere.praxisRef });
        await expectNotHeld(noted.body, 403, 'answered_message_not_found');
        // A plain message after one of his own: no Praxis message before it.
        const chat = await db.createConversation('praxis');
        await db.saveChatMessage({ conversation_id: chat.id, role: 'assistant', content: praxisReport(dup.document.id, real.document.id) });
        await nextMillisecond();
        await db.saveChatMessage({ conversation_id: chat.id, role: 'user', content: 'One more thing first.' });
        await nextMillisecond();
        const robert = await db.saveChatMessage({ conversation_id: chat.id, role: 'user', content: 'yes archive it' });
        await expectNotHeld({ standing_document_id: real.document.id, instruction: { message_ref: `nexus://conversation/${chat.id}/message/${robert.id}`, quote: 'yes archive it' } }, 403, 'answered_message_not_found');
        // The same plain answer straight after the Praxis message holds, through the message before it.
        const plain = await conversation({ praxis: praxisReport(dup.document.id, real.document.id), plain: 'yes archive it' });
        const held = await archive(dup.document.id, { standing_document_id: real.document.id, instruction: { message_ref: plain.ref, quote: 'yes archive it' } });
        expect(held.status).toBe(201);
        expect(held.json.archive.instruction).toMatchObject({ section: 'message', answers: { via: 'previous_message', message_ref: plain.praxisRef } });
    });

    test('no other record is archived', async () => {
        const { body } = await instructed(dup.document.id, real.document.id);
        expect((await archive(dup.document.id, body)).status).toBe(201);
        expect(archiveRows().map(row => [row.document_id, row.standing_document_id])).toEqual([[dup.document.id, real.document.id]]);
        expect((await read(real.document.id)).archive).toBeNull();
        expect(await listIds()).toEqual([real.document.id]);
    });
});

describe('the one-off script runs the same verification and guards against a database file', () => {
    const script = path.join(__dirname, '..', '..', 'scripts', 'archive-document.js');
    const run = args => {
        try {
            return { status: 0, out: JSON.parse(execFileSync(process.execPath, [script, '--db', process.env.NEXUS_DB_PATH, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })) };
        } catch (err) {
            return { status: err.status, out: err.stdout ? JSON.parse(err.stdout) : null, err: String(err.stderr) };
        }
    };

    test('preview writes nothing; execute archives once, keeps every row, and names the only archive in force', async () => {
        const { real, dup } = await realAndDuplicate();
        const { ref } = await instructed(dup.document.id, real.document.id);
        const args = ['--document', dup.document.id, '--standing', real.document.id, '--message-ref', ref, '--quote', 'yes archive and push please', '--task', FIX_TASK];
        const swapped = run(['--document', real.document.id, '--standing', dup.document.id, '--message-ref', ref, '--quote', 'yes archive and push please']);
        expect(swapped).toMatchObject({ status: 3, out: { instruction: { ok: false, code: 'record_not_named' } } });
        const preview = run(args);
        expect(preview).toMatchObject({ status: 0, out: { mode: 'preview', check: { ok: true }, instruction: { message_ref: ref, answers: { via: 'reply_note' } } } });
        expect(archiveRows()).toEqual([]);
        const done = run([...args, '--execute']);
        expect(done.status).toBe(0);
        expect(done.out).toMatchObject({
            mode: 'execute', duplicate: false, archive: { document_id: dup.document.id, standing_document_id: real.document.id, authority: 'nexus_script', task_id: FIX_TASK },
            archives_in_force: [{ document_id: dup.document.id, standing_document_id: real.document.id, message_ref: ref }],
        });
        expect(done.out.kept_rows_after).toEqual(done.out.kept_rows_before);
        expect(done.out.kept_rows_after).toMatchObject({ document: 1, revisions: 1, registrations: 1 });
        expect(run([...args, '--execute']).out).toMatchObject({ duplicate: true });
        expect(await listIds()).toEqual([real.document.id]);
        expect(run(['--document', dup.document.id])).toMatchObject({ status: 2 });
    });

    test('the script and the route find the same answered message past an activity-only message', async () => {
        const { real, dup } = await realAndDuplicate();
        const chat = await db.createConversation('praxis');
        const said = await db.saveChatMessage({ conversation_id: chat.id, role: 'assistant', content: praxisReport(dup.document.id, real.document.id) });
        await nextMillisecond();
        // A spoken update in between belongs in Activity (db/chat-message-policy.js), so it is not the message he answered.
        await db.saveChatMessage({ conversation_id: chat.id, role: 'assistant', content: 'The nightly summary ran.', metadata: { voiceAnnouncement: true } });
        await nextMillisecond();
        const robert = await db.saveChatMessage({ conversation_id: chat.id, role: 'user', content: 'yes archive it' });
        const ref = `nexus://conversation/${chat.id}/message/${robert.id}`;
        const preview = run(['--document', dup.document.id, '--standing', real.document.id, '--message-ref', ref, '--quote', 'yes archive it']);
        expect(preview.out.instruction.answers).toMatchObject({ via: 'previous_message', message_ref: `nexus://conversation/${chat.id}/message/${said.id}` });
        const routed = await archive(dup.document.id, { standing_document_id: real.document.id, instruction: { message_ref: ref, quote: 'yes archive it' } });
        expect(routed.status).toBe(201);
        expect(routed.json.archive.instruction.answers).toEqual(preview.out.instruction.answers);
    });
});
