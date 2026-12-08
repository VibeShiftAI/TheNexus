/**
 * Robert's instruction as a retirement ground, over HTTP (task fadcf940, contract
 * docs/contracts/document-review-deliverables.md §13.10).
 *
 * Praxis relays it with the runtime credential, citing his saved chat message. Nexus reads that message itself: it
 * must be his (role `user`, in the conversation the reference names), name the document by an exact identity, and be
 * sent after the version was captured, after his latest decision and after he last put the document back. Retiring
 * records no decision and no answer; his request-review puts the document back, and only a new instruction of his
 * retires it again. Anything still attached is listed instead of retired over, and a later reply of his can confirm
 * only what retiring leaves exactly as it is.
 *
 * Isolated NEXUS_DB_PATH, blob directory and project root; synthetic tasks, chat messages and documents; delivery is a
 * stub and the credentials synthetic test values. Nothing here reaches the live database, Praxis or a real review.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const Database = require('better-sqlite3');
const { robertAsks } = require('./helpers/review-ground');

const nativeFetch = global.fetch;
const OPERATOR_KEY = 'operator-test-credential-instruction-0123456789';
const RUNTIME_KEY = 'runtime-test-credential-instruction-0123456789';
const PROJECT_ID = '77777777-7777-4777-8777-777777777777';
/** Produced the audit, completed. */
const SOURCE_TASK = '88888888-8888-4888-8888-88888888888a';
/** An active task waiting on Robert's answers. */
const WAITER_TASK = '88888888-8888-4888-8888-88888888888b';
const AUDIT = '# Private backup audit\n\nWhich history should the backup keep?\n';
const REASON = 'Robert said he no longer needs it';

let db;
let base;
let server;
let workspace;
let projectRoot;
let delivery;

async function api(method, url, body, { user = 'local_user', headers = {} } = {}) {
    const response = await nativeFetch(base + url, {
        method,
        headers: { 'content-type': 'application/json', 'x-test-user': user, ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const type = response.headers.get('content-type') || '';
    return { status: response.status, json: type.includes('application/json') ? await response.json() : await response.text() };
}

const runtime = { headers: { authorization: `Bearer ${RUNTIME_KEY}` } };
const store = () => db.documentReviews;
const read = id => api('GET', `/api/documents/${id}`).then(r => { expect(r.status).toBe(200); return r.json; });
const retire = (id, body, options = runtime) => api('POST', `/api/documents/${id}/retire`, body, options);

/** Resolve once the clock is past the millisecond this was called in (timestamps are ISO strings to the millisecond). */
async function nextMillisecond() {
    const start = Date.now();
    while (Date.now() <= start) await new Promise(resolve => setImmediate(resolve));
}

/** Save a chat message (Robert's unless `role` says otherwise) strictly after everything before it, and cite it. */
async function says(content, { conversationId, role = 'user' } = {}) {
    await nextMillisecond();
    const conversation = conversationId || (await db.createConversation('praxis')).id;
    const message = await db.saveChatMessage({ conversation_id: conversation, role, content });
    await nextMillisecond();
    return { ref: `nexus://conversation/${conversation}/message/${message.id}`, conversationId: conversation };
}

function writeFile(name, content) {
    const file = path.join(projectRoot, 'docs', name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return file;
}

/** The audit registered for Robert's review, waiting on his own request (contract §15) unless the test names more. */
async function waiting(name = 'audit.md', { key = 'private-backup-audit', requires_review = true, intended_action = 'none', blocking_task_ids } = {}) {
    const file = writeFile(name, AUDIT);
    const registered = await api('POST', '/api/documents', {
        path: file, title: 'Private backup audit', project_id: PROJECT_ID, task_id: SOURCE_TASK, kind: 'document',
        deliverable: {
            key, purpose: 'Decide which history the private backup keeps', requires_review, intended_action,
            ...(blocking_task_ids ? { blocking_task_ids } : {}), ...(requires_review ? { review_ground: await robertAsks(db) } : {}),
        },
    });
    expect(registered.status).toBe(201);
    expect(registered.json.receipt.review_status).toBe(requires_review ? 'needs_review' : 'reference');
    return { id: registered.json.document.id, path: registered.json.document.path, revision: registered.json.revision, file };
}

function instruction(doc, messageRef, extra = {}, revision = doc.revision) {
    return { revision_id: revision.id, content_hash: revision.content_hash, ground: { type: 'operator_instruction', message_ref: messageRef, reason: REASON, ...extra } };
}

function rows(sql, ...params) {
    const raw = new Database(process.env.NEXUS_DB_PATH);
    try { return raw.prepare(sql).all(...params); } finally { raw.close(); }
}
const decisionRows = id => rows('SELECT id FROM review_document_decisions WHERE document_id = ?', id);
const askedRows = id => rows("SELECT metadata FROM ag_events WHERE event_type = 'document_retirement_asked' AND json_extract(metadata, '$.document_id') = ?", id)
    .map(row => JSON.parse(row.metadata));

async function draftWithComment(documentId) {
    const opened = await api('POST', `/api/documents/${documentId}/reviews`, {});
    expect(opened.status).toBe(201);
    expect((await api('POST', `/api/documents/reviews/${opened.json.review.id}/comments`, { kind: 'document', body: 'A thought I have not sent yet.' })).status).toBe(201);
    return opened.json.review;
}

beforeEach(async () => {
    workspace = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-operator-instruction-')));
    process.env.NEXUS_DB_PATH = path.join(workspace, 'nexus.db');
    process.env.NEXUS_REVIEW_BLOB_DIR = path.join(workspace, 'review-blobs');
    process.env.NEXUS_OPERATOR_APPROVAL_KEY = OPERATOR_KEY;
    process.env.NEXUS_STAKEHOLDER_RUNTIME_KEY = RUNTIME_KEY;
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.resetModules();
    db = require('../../db');
    projectRoot = path.join(workspace, 'Backups');
    fs.mkdirSync(projectRoot, { recursive: true });
    await db.upsertProject({ id: PROJECT_ID, name: 'Private backups', path: projectRoot });
    await db.createTask({ id: SOURCE_TASK, project_id: PROJECT_ID, name: 'Audit the private backups', status: 'completed' });
    await db.createTask({ id: WAITER_TASK, project_id: PROJECT_ID, name: 'Rewrite the backup history', status: 'in_progress' });
    const createDocumentsRouter = require('../routes/documents');
    delivery = { deliver: jest.fn(async () => null) };
    const app = express();
    app.use(express.json({ strict: false }));
    app.use('/api/documents', (req, _res, next) => {
        req.user = { id: String(req.headers['x-test-user'] || 'local_user'), role: 'admin', is_service: false };
        next();
    });
    app.use('/api/documents', createDocumentsRouter({ db, delivery }));
    server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
    await new Promise(resolve => server.close(resolve));
    global.fetch = nativeFetch;
    jest.restoreAllMocks();
    delete process.env.NEXUS_DB_PATH;
    delete process.env.NEXUS_REVIEW_BLOB_DIR;
    delete process.env.NEXUS_OPERATOR_APPROVAL_KEY;
    delete process.env.NEXUS_STAKEHOLDER_RUNTIME_KEY;
    jest.resetModules();
    fs.rmSync(workspace, { recursive: true, force: true });
});

test('his saved message moves a waiting document to Reference with no decision or answer; a retry answers the same; request-review puts it back and only a new instruction retires it again', async () => {
    const doc = await waiting();
    const said = await says(`I am done with [the audit](/documents/${doc.id}), retire it.`);
    const first = await retire(doc.id, instruction(doc, said.ref));
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({
        review_status: 'reference',
        retirement: {
            source: 'operator_instruction', trigger: 'operator_instruction', state: 'retired',
            ground: { type: 'operator_instruction', message_ref: said.ref, reason: REASON, named_by: 'link', revision_id: doc.revision.id, confirmed: null },
            previous: { requires_review: true, review_status: 'needs_review', current_revision_id: doc.revision.id },
        },
    });
    expect(first.json.retirement.reason).toBe(`Moved to Reference on your instruction (${said.ref}): ${REASON}. Nothing was approved or answered.`);
    const page = await read(doc.id);
    expect(page).toMatchObject({ review_status: 'reference', revision: { id: doc.revision.id, content_hash: doc.revision.content_hash }, current_decision: null });
    expect(page.retirement).toMatchObject({ id: first.json.retirement.id, source: 'operator_instruction', state: 'retired' });
    expect(decisionRows(doc.id)).toEqual([]);

    // An HTTP retry of the same request answers with the retirement it made.
    const retry = await retire(doc.id, instruction(doc, said.ref));
    expect(retry.status).toBe(200);
    expect(retry.json.retirement.id).toBe(first.json.retirement.id);

    // His request-review puts it back, with the retirement recorded as reopened.
    const back = await api('POST', `/api/documents/${doc.id}/request-review`, {});
    expect(back.status).toBe(200);
    expect(back.json.review_status).toBe('needs_review');
    expect(back.json.retirement).toMatchObject({ action: 'reopened', id: first.json.retirement.id, state: 'reopened', reopened_via: 'request_review' });
    const replayed = await retire(doc.id, instruction(doc, said.ref));
    expect(replayed.status).toBe(409);
    expect(replayed.json.code).toBe('instruction_already_applied');
    expect(store().getReviewStatus(doc.id)).toBe('needs_review');

    const later = await says(`Retire ${doc.id} after all.`);
    const second = await retire(doc.id, instruction(doc, later.ref));
    expect(second.status).toBe(200);
    expect(second.json.retirement.ground).toMatchObject({ message_ref: later.ref, named_by: 'id' });
    expect(decisionRows(doc.id)).toEqual([]);
    expect(delivery.deliver).not.toHaveBeenCalled();
});

describe('his message names the document by an exact identity, never its title', () => {
    test.each([
        ['its whole id', doc => `Please move ${doc.id} to Reference.`, 'id'],
        ['the start of its id', doc => `Retire ${doc.id.split('-')[0]}, it is done.`, 'id_prefix'],
        ['its registered path', doc => `Retire ${doc.path} please`, 'path'],
    ])('by %s', async (_, words, namedBy) => {
        const doc = await waiting();
        const said = await says(words(doc));
        const retired = await retire(doc.id, instruction(doc, said.ref));
        expect(retired.status).toBe(200);
        expect(retired.json.retirement.ground.named_by).toBe(namedBy);
    });

    test('a message that names it only by its title retires nothing and asks nothing', async () => {
        const doc = await waiting();
        const said = await says('Retire the Private backup audit, I am done with it.');
        const refused = await retire(doc.id, instruction(doc, said.ref));
        expect(refused.status).toBe(409);
        expect(refused.json.code).toBe('instruction_does_not_name_document');
        expect(store().getReviewStatus(doc.id)).toBe('needs_review');
        expect(askedRows(doc.id)).toEqual([]);
    });
});

describe('the cited message must be a saved message of his', () => {
    test.each([
        ['an assistant message', async doc => (await says(`Retire /documents/${doc.id}`, { role: 'assistant' })).ref],
        ['his message cited under another conversation', async doc => {
            const said = await says(`Retire /documents/${doc.id}`);
            const other = await db.createConversation('praxis');
            return said.ref.replace(`/conversation/${said.conversationId}/`, `/conversation/${other.id}/`);
        }],
        ['a message that was never saved', async () => 'nexus://conversation/none/message/none'],
    ])('%s is refused', async (_, cite) => {
        const doc = await waiting();
        const refused = await retire(doc.id, instruction(doc, await cite(doc)));
        expect(refused.status).toBe(409);
        expect(refused.json.code).toBe('unverified_instruction');
        expect(store().getReviewStatus(doc.id)).toBe('needs_review');
    });
});

describe('a message from before the document last changed is not an instruction about it now', () => {
    test('sent before this version was captured', async () => {
        const doc = await waiting();
        const said = await says(`Retire ${doc.path}`);
        fs.writeFileSync(doc.file, `${AUDIT}\nA later version.\n`);
        const page = await read(doc.id);
        expect(page.revision.id).not.toBe(doc.revision.id);
        const refused = await retire(doc.id, instruction(doc, said.ref, {}, page.revision));
        expect(refused.status).toBe(409);
        expect(refused.json.code).toBe('stale_instruction');
        // The version he was told about is no longer current either.
        expect((await retire(doc.id, instruction(doc, said.ref))).json.code).toBe('stale_revision');
    });

    test('sent before his latest decision on it', async () => {
        const doc = await waiting();
        const said = await says(`Retire /documents/${doc.id}`);
        store().insertDecision({ document_id: doc.id, revision_id: doc.revision.id, decision: 'request_changes', content_hash: doc.revision.content_hash, actor_id: 'operator', authority: 'operator_credential' });
        const refused = await retire(doc.id, instruction(doc, said.ref));
        expect(refused.status).toBe(409);
        expect(refused.json.code).toBe('stale_instruction');
    });

    test('sent before he last put it back in his queue', async () => {
        const doc = await waiting();
        const first = await says(`Retire /documents/${doc.id}`);
        const second = await says(`Yes, retire ${doc.id}`);
        expect((await retire(doc.id, instruction(doc, first.ref))).status).toBe(200);
        expect((await api('POST', `/api/documents/${doc.id}/request-review`, {})).status).toBe(200);
        const refused = await retire(doc.id, instruction(doc, second.ref));
        expect(refused.status).toBe(409);
        expect(refused.json.code).toBe('stale_instruction');
        expect(store().getReviewStatus(doc.id)).toBe('needs_review');
    });
});

test('a document that is not waiting for his review is left as it is', async () => {
    const doc = await waiting('notes.md', { key: 'backup-notes', requires_review: false });
    const said = await says(`Retire /documents/${doc.id}`);
    const refused = await retire(doc.id, instruction(doc, said.ref));
    expect(refused.status).toBe(409);
    expect(refused.json.code).toBe('review_not_waiting');
});

test('what is still attached is listed and asked about; only a later reply of his confirming every item retires it, and what he confirmed stays as it was', async () => {
    const doc = await waiting('audit.md', { intended_action: 'implement', blocking_task_ids: [WAITER_TASK] });
    const draft = await draftWithComment(doc.id);
    const all = ['pending_action', 'draft_comments', 'waiting_tasks'];
    const early = await says('Yes, retire it.');
    const said = await says(`Retire /documents/${doc.id}`, { conversationId: early.conversationId });

    const asked = await retire(doc.id, instruction(doc, said.ref));
    expect(asked.status).toBe(409);
    expect(asked.json).toMatchObject({
        code: 'retirement_attached', named_by: 'link',
        attached: [
            { code: 'pending_action', intended_action: 'implement', confirmable: true, after: 'Retiring records no approval, so it is not carried out.' },
            { code: 'draft_comments', review_ids: [draft.id], confirmable: true, after: 'Your draft stays as it is.' },
            { code: 'waiting_tasks', task_ids: [WAITER_TASK], confirmable: true, after: 'They keep waiting on it.' },
        ],
        asked: { message_ref: said.ref, revision_id: doc.revision.id, codes: all, asked_at: expect.any(String) },
    });
    expect(askedRows(doc.id)).toEqual([expect.objectContaining({ message_ref: said.ref, codes: all })]);

    // A reply from before he was asked cannot confirm what he had not been told.
    const tooEarly = await retire(doc.id, instruction(doc, said.ref, { confirm: { message_ref: early.ref, codes: all } }));
    expect(tooEarly.status).toBe(409);
    expect(tooEarly.json.code).toBe('retirement_attached');
    // A reply in another conversation is not a reply to the question.
    const elsewhere = await says('Yes, retire it anyway.');
    const wrongPlace = await retire(doc.id, instruction(doc, said.ref, { confirm: { message_ref: elsewhere.ref, codes: all } }));
    expect(wrongPlace.status).toBe(409);
    expect(wrongPlace.json.code).toBe('unverified_confirmation');
    // Confirming part of it is not enough: he is asked again.
    const partly = await says('Retire it, the action can go.', { conversationId: said.conversationId });
    const partial = await retire(doc.id, instruction(doc, said.ref, { confirm: { message_ref: partly.ref, codes: ['pending_action'] } }));
    expect(partial.status).toBe(409);
    expect(partial.json.code).toBe('retirement_attached');
    expect(store().getReviewStatus(doc.id)).toBe('needs_review');

    const yes = await says('Yes, retire it anyway and leave the rest as it is.', { conversationId: said.conversationId });
    const retired = await retire(doc.id, instruction(doc, said.ref, { confirm: { message_ref: yes.ref, codes: all } }));
    expect(retired.status).toBe(200);
    expect(retired.json.retirement.ground.confirmed).toEqual({ message_ref: yes.ref, codes: all, asked_at: partial.json.asked.asked_at });
    expect(retired.json.retirement.reason).toContain(`You confirmed it after being told what was still attached (${all.join(', ')}; ${yes.ref}).`);
    const page = await read(doc.id);
    expect(page.review_status).toBe('reference');
    expect(page.document).toMatchObject({ intended_action: 'implement', blocking_task_ids: [WAITER_TASK] });
    expect(store().listUnsubmittedDrafts(doc.id)).toEqual([expect.objectContaining({ comment_count: 1 })]);
    expect(decisionRows(doc.id)).toEqual([]);
});

test('an agent review waiting for his choices has to be settled first: it is listed, nothing is asked, and no reply retires it', async () => {
    const doc = await waiting();
    const raw = new Database(process.env.NEXUS_DB_PATH);
    try {
        raw.prepare('INSERT INTO document_agent_reviews (id, document_id, client_request_id, data) VALUES (?, ?, ?, ?)')
            .run('agent-review-fixture', doc.id, 'fixture', JSON.stringify({ status: 'submitted', base_revision_id: doc.revision.id }));
    } finally { raw.close(); }
    const said = await says(`Retire /documents/${doc.id}`);
    const refused = await retire(doc.id, instruction(doc, said.ref));
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ code: 'retirement_attached', asked: null, attached: [expect.objectContaining({ code: 'agent_review_waiting', confirmable: false })] });
    expect(refused.json.error).toContain('settled first');
    const yes = await says('Retire it anyway.', { conversationId: said.conversationId });
    const still = await retire(doc.id, instruction(doc, said.ref, { confirm: { message_ref: yes.ref, codes: ['agent_review_waiting'] } }));
    expect(still.status).toBe(409);
    expect(askedRows(doc.id)).toEqual([]);
    expect(store().findOpenRetirement(doc.id)).toBeNull();
});

test('a document whose file is gone records nothing until the file is back with the same bytes', async () => {
    const doc = await waiting();
    const said = await says(`Retire /documents/${doc.id}`);
    fs.rmSync(doc.file);
    const refused = await retire(doc.id, instruction(doc, said.ref));
    expect(refused.status).toBe(409);
    expect(refused.json.code).toBe('file_unavailable');
    expect(store().getReviewStatus(doc.id)).toBe('needs_review');
    fs.writeFileSync(doc.file, AUDIT);
    const retired = await retire(doc.id, instruction(doc, said.ref));
    expect(retired.status).toBe(200);
    expect(retired.json.retirement.previous.current_revision_id).toBe(doc.revision.id);
});

test('only the runtime credential relays it, and only in the documented shape', async () => {
    const doc = await waiting();
    const said = await says(`Retire /documents/${doc.id}`);
    expect((await retire(doc.id, instruction(doc, said.ref), {})).status).toBe(403);
    expect((await retire(doc.id, instruction(doc, said.ref), { headers: { authorization: `Bearer ${OPERATOR_KEY}` } })).status).toBe(403);
    const other = said.ref.replace(/[^/]+$/, 'another-message');
    for (const body of [
        instruction(doc, said.ref, { reason: '  ' }),
        instruction(doc, said.ref, { reason: 'x'.repeat(501) }),
        // How his message names the document is for Nexus to read, never for the caller to say.
        instruction(doc, said.ref, { named_by: 'link' }),
        instruction(doc, 'message-without-a-conversation'),
        { ...instruction(doc, said.ref), content_hash: '' },
        instruction(doc, said.ref, { confirm: { message_ref: said.ref, codes: ['pending_action'] } }),
        instruction(doc, said.ref, { confirm: { message_ref: other, codes: [] } }),
        instruction(doc, said.ref, { confirm: { message_ref: other, codes: ['pending_action'], asked_at: 'now' } }),
    ]) {
        const refused = await retire(doc.id, body);
        expect(refused.status).toBe(400);
        expect(refused.json.code).toBe('invalid_retirement_ground');
    }
    expect(store().getReviewStatus(doc.id)).toBe('needs_review');
    expect(store().listRetirements(doc.id)).toEqual([]);
});
