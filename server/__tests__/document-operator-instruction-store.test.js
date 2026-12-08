/**
 * Robert's instruction as a retirement ground, at the store (task fadcf940, contract
 * docs/contracts/document-review-deliverables.md §13.10): how his message names a document (exact identities only,
 * never a title), what is still attached and whether he can confirm it, and the guarded retirement itself.
 *
 * In-memory database; synthetic documents, revisions, reviews and agent reviews. Nothing here reaches the live
 * database or Praxis.
 */
const Database = require('better-sqlite3');
const { initializeDocumentReviews, createDocumentReviewStore } = require('../../db/document-reviews');
const { readActivityEvents } = require('../../db/activity-events');
const { initializeDocumentRetirements, retirementGroundReason, timeOf } = require('../../db/document-retirements');

const instruction = 'nexus://conversation/primary/message/instruction';
const reply = 'nexus://conversation/primary/message/reply';

let db, store, target, revision;
beforeEach(() => {
    db = new Database(':memory:');
    initializeDocumentReviews(db);
    store = createDocumentReviewStore(db);
    target = store.insertDocument({ path: '/fixture/Private GitHub backups/audit.md', title: 'Private GitHub backup audit', requires_review: true });
    revision = store.insertRevision({ document_id: target.id, content: 'audit', content_hash: 'fixture-hash', byte_length: 5, line_count: 1 });
    store.setCurrentRevision(target.id, revision.id);
    target = store.getDocument(target.id);
});
afterEach(() => db.close());

const ground = (extra = {}) => ({ type: 'operator_instruction', message_ref: instruction, reason: 'Robert said he no longer needs it', named_by: 'link', revision_id: revision.id, confirmed: null, ...extra });

describe('his message names the document only by an exact identity', () => {
    test.each([
        ['its review link', id => `Retire [the audit](/documents/${id}), I am done with it`, 'link'],
        ['its API link', id => `retire /api/documents/${id}/raw?revision=x please`, 'link'],
        ['its whole id', id => `Move ${id} to Reference.`, 'id'],
        ['the first group of its id', id => `Retire ${id.split('-')[0]}.`, 'id_prefix'],
        ['a longer start of its id', id => `retire (${id.slice(0, 13)})`, 'id_prefix'],
        ['its registered path', () => 'Retire `/fixture/Private GitHub backups/audit.md` now', 'path'],
        ['its path at the end of a sentence', () => 'Retire /fixture/Private GitHub backups/audit.md.', 'path'],
    ])('%s', (_, text, expected) => {
        expect(store.instructionNaming(text(target.id), target)).toBe(expected);
    });

    test.each([
        ['its title', () => 'Retire the Private GitHub backup audit, I am done with it'],
        ['part of its id shorter than the first group', id => `retire ${id.slice(0, 7)}`],
        ['its id inside a longer token', id => `retire x${id}`],
        ['another document link', () => 'Retire /documents/another-document'],
        ['a longer path that starts with its path', () => 'Retire /fixture/Private GitHub backups/audit.md.bak'],
        ['its path inside a longer path', () => 'Retire /old/fixture/Private GitHub backups/audit.md'],
        ['nothing at all', () => 'Retire it'],
    ])('not by %s', (_, text) => {
        expect(store.instructionNaming(text(target.id), target)).toBeNull();
    });

    test('a start of the id that another document shares names neither', () => {
        const group = target.id.split('-')[0];
        const twinId = `${group}-0000-4000-8000-000000000000`;
        db.prepare(`INSERT INTO review_documents (id, title, path, registered_by, created_at, updated_at)
            VALUES (?, 'Twin', '/fixture/twin.md', 'fixture', '2026-12-08', '2026-12-08')`).run(twinId);
        expect(store.idPrefixIsUnique(group)).toBe(false);
        expect(store.instructionNaming(`Retire ${group}`, target)).toBeNull();
        expect(store.instructionNaming(`Retire ${target.id}`, target)).toBe('id');
    });
});

describe('what is still attached, and what he can confirm', () => {
    test('a document with nothing attached is retirable at once', () => {
        expect(store.instructionAttachments(target)).toEqual({ waiting: true, bucket: 'needs_review', attached: [] });
    });

    test('an intended action and draft comments are listed, each with what retiring leaves of it, and are confirmable', () => {
        store.updateDocument(target.id, { intended_action: 'implement' });
        const review = store.insertReview({ document_id: target.id, revision_id: revision.id, reviewer_id: 'Robert', summary: 'Keep this draft' });
        const state = store.instructionAttachments(store.getDocument(target.id));
        expect(state.waiting).toBe(true);
        expect(state.attached).toEqual([
            expect.objectContaining({ code: 'pending_action', intended_action: 'implement', confirmable: true, after: 'Retiring records no approval, so it is not carried out.' }),
            expect.objectContaining({ code: 'draft_comments', review_ids: [review.id], confirmable: true, after: 'Your draft stays as it is.' }),
        ]);
    });

    test('an outgoing message that is not sent is listed and confirmable: retiring cancels nothing', () => {
        db.prepare(`INSERT INTO review_document_outgoing (document_id, delivery_id, revision_id, content_hash, envelope_hash, envelope, provenance, status, created_at, updated_at)
            VALUES (?, 'delivery-fixture', ?, 'fixture-hash', 'envelope-hash', '{}', '{}', 'draft', '2026-12-08', '2026-12-08')`).run(target.id, revision.id);
        const state = store.instructionAttachments(target);
        expect(state.attached).toEqual([expect.objectContaining({ code: 'outgoing_unsent', outgoing_status: 'draft', confirmable: true, after: 'Retiring cancels nothing: the message stays as it is.' })]);
        const retirement = store.retireOnInstruction({ target, ground: ground({ confirmed: { message_ref: reply, codes: ['outgoing_unsent'], asked_at: '2026-12-08T10:00:00.000Z' } }) });
        expect(retirement.trigger).toBe('operator_instruction');
        expect(store.getOutgoing(target.id).status).toBe('draft');
    });

    test('open replacement work keeps it In progress, so it is listed and never confirmable', () => {
        store.insertReplacement({ document_id: target.id, base_revision_id: revision.id, client_request_id: 'fixture-replacement', task_id: 'fixture-task', state: 'running', accepted_by: 'Robert' });
        const state = store.instructionAttachments(target);
        expect(state).toMatchObject({ waiting: true, bucket: 'in_progress', attached: [expect.objectContaining({ code: 'replacement_in_progress', confirmable: false })] });
        expect(store.retireOnInstruction({ target, ground: ground({ confirmed: { message_ref: reply, codes: ['draft_comments'], asked_at: '2026-12-08T10:00:00.000Z' } }) })).toBeNull();
        expect(store.findOpenRetirement(target.id)).toBeNull();
    });

    test('an agent review waiting for his choices is listed and never confirmable', () => {
        db.prepare('INSERT INTO document_agent_reviews (id, document_id, client_request_id, data) VALUES (?, ?, ?, ?)')
            .run('agent-review', target.id, 'fixture', JSON.stringify({ status: 'submitted', base_revision_id: revision.id }));
        const state = store.instructionAttachments(target);
        expect(state.attached).toEqual([expect.objectContaining({ code: 'agent_review_waiting', confirmable: false })]);
        expect(store.retireOnInstruction({ target, ground: ground({ confirmed: { message_ref: reply, codes: ['draft_comments'], asked_at: '2026-12-08T10:00:00.000Z' } }) })).toBeNull();
    });

    test('a reference document is not waiting', () => {
        store.updateDocument(target.id, { requires_review: false });
        expect(store.instructionAttachments(store.getDocument(target.id))).toMatchObject({ waiting: false, attached: [], reasons: [expect.objectContaining({ code: 'reference' })] });
    });

    test('a question is recorded once per ask, with the codes and the version, as an informational activity entry', () => {
        store.updateDocument(target.id, { intended_action: 'send' });
        const doc = store.getDocument(target.id);
        const asked = store.recordRetirementQuestion({ doc, message_ref: instruction, revision_id: revision.id, attached: store.instructionAttachments(doc).attached });
        expect(asked).toEqual({ message_ref: instruction, revision_id: revision.id, codes: ['pending_action'], asked_at: expect.any(String) });
        expect(store.latestRetirementQuestion(target.id, instruction)).toEqual(asked);
        expect(store.latestRetirementQuestion(target.id, reply)).toBeNull();
        const [event] = readActivityEvents(db);
        expect(event).toMatchObject({ event_type: 'document_retirement_asked', requires_action: 0, metadata: { document_id: target.id, message_ref: instruction, codes: ['pending_action'] } });
        expect(event.title).toContain(target.title);
    });
});

describe('the retirement', () => {
    test('records his message, how it named the document, the reason and the version, and no decision; request-review undoes it and the same message never retires it again', () => {
        const retirement = store.retireOnInstruction({ target, ground: ground() });
        expect(retirement).toMatchObject({ document_id: target.id, trigger: 'operator_instruction', ground: ground(), previous: { requires_review: true, review_status: 'needs_review', current_revision_id: revision.id } });
        expect(store.getReviewStatus(target.id)).toBe('reference');
        expect(retirementGroundReason(retirement.ground)).toBe(`Moved to Reference on your instruction (${instruction}): Robert said he no longer needs it. Nothing was approved or answered.`);
        expect(retirementGroundReason({ ...retirement.ground, reason: 'He is done with it!' })).toBe(`Moved to Reference on your instruction (${instruction}): He is done with it! Nothing was approved or answered.`);
        expect(db.prepare('SELECT count(*) AS n FROM review_document_decisions').get().n).toBe(0);
        expect(store.retireOnInstruction({ target, ground: ground() })).toBeNull();
        store.reopenRetirement(target.id, 'Robert');
        store.updateDocument(target.id, { requires_review: true });
        expect(store.retireOnInstruction({ target, ground: ground() })).toBeNull();
        expect(store.getReviewStatus(target.id)).toBe('needs_review');
        const again = store.retireOnInstruction({ target, ground: ground({ message_ref: 'nexus://conversation/primary/message/later' }) });
        expect(again.trigger).toBe('operator_instruction');
        expect(store.listRetirements(target.id)).toHaveLength(2);
    });

    test('something attached retires only when each item is confirmable and confirmed', () => {
        store.updateDocument(target.id, { intended_action: 'publish' });
        store.insertReview({ document_id: target.id, revision_id: revision.id, reviewer_id: 'Robert', summary: 'Keep this draft' });
        const doc = store.getDocument(target.id);
        const askedAt = '2026-12-08T10:00:00.000Z';
        expect(store.retireOnInstruction({ target: doc, ground: ground() })).toBeNull();
        expect(store.retireOnInstruction({ target: doc, ground: ground({ confirmed: { message_ref: reply, codes: ['pending_action'], asked_at: askedAt } }) })).toBeNull();
        expect(store.getReviewStatus(target.id)).toBe('needs_review');
        const confirmed = { message_ref: reply, codes: ['pending_action', 'draft_comments'], asked_at: askedAt };
        const retirement = store.retireOnInstruction({ target: doc, ground: ground({ confirmed }) });
        expect(retirement.ground.confirmed).toEqual(confirmed);
        expect(retirementGroundReason(retirement.ground)).toContain(`You confirmed it after being told what was still attached (pending_action, draft_comments; ${reply}).`);
        // What he confirmed stays as it was: the intended action and the draft.
        expect(store.getDocument(target.id)).toMatchObject({ requires_review: false, intended_action: 'publish' });
        expect(store.listUnsubmittedDrafts(target.id)).toHaveLength(1);
    });

    test.each([
        ['no reason', { reason: ' ' }],
        ['a malformed message reference', { message_ref: 'message-instruction' }],
        ['an unknown naming', { named_by: 'title' }],
        ['no version', { revision_id: '' }],
        ['a confirmation by the instruction itself', { confirmed: { message_ref: instruction, codes: ['pending_action'], asked_at: '2026-12-08' } }],
        ['a confirmation of something that cannot be confirmed', { confirmed: { message_ref: reply, codes: ['agent_review_waiting'], asked_at: '2026-12-08' } }],
    ])('a ground with %s retires nothing', (_, change) => {
        expect(store.retireOnInstruction({ target, ground: ground(change) })).toBeNull();
        expect(store.getReviewStatus(target.id)).toBe('needs_review');
        expect(readActivityEvents(db)).toEqual([]);
    });

    test('a version other than the one he was told about retires nothing', () => {
        const next = store.insertRevision({ document_id: target.id, content: 'audit 2', content_hash: 'fixture-hash-2', byte_length: 7, line_count: 1 });
        store.setCurrentRevision(target.id, next.id);
        expect(store.retireOnInstruction({ target, ground: ground() })).toBeNull();
    });
});

test('a retirement table from before this ground existed is rebuilt to accept it, keeping its rows', () => {
    const before = store.retireOnGround({ target, ground: { type: 'review_resort', message_ref: instruction, task_id: 'resort-task', finding: 'Nothing waits on it.' } });
    const sql = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'review_document_retirements'").get().sql;
    const oldSql = sql.replace(/, 'operator_instruction'/g, '').replace(/ WHEN 'operator_instruction' THEN json_extract\(ground, '\$\.message_ref'\)/g, '');
    expect(oldSql).not.toContain('operator_instruction');
    db.exec(`DROP INDEX idx_review_document_retirements_ground; ALTER TABLE review_document_retirements RENAME TO old_retirements;
        ${oldSql}; INSERT INTO review_document_retirements SELECT * FROM old_retirements; DROP TABLE old_retirements;`);
    expect(() => db.prepare(`INSERT INTO review_document_retirements (id, document_id, trigger, retired_by, retired_at, previous, created_at, updated_at, ground)
        VALUES ('x', ?, 'operator_instruction', 'praxis', 'now', '{}', 'now', 'now', ?)`).run(target.id, JSON.stringify(ground()))).toThrow(/CHECK/);
    initializeDocumentRetirements(db);
    expect(store.listRetirements(target.id)).toEqual([expect.objectContaining({ id: before.id, trigger: 'review_resort' })]);
    store.reopenRetirement(target.id, 'Robert');
    store.updateDocument(target.id, { requires_review: true });
    expect(store.retireOnInstruction({ target, ground: ground() }).trigger).toBe('operator_instruction');
});

test('stored times read the same in ISO and in SQLite datetime form', () => {
    expect(timeOf('2026-12-08 13:29:39')).toBe(Date.parse('2026-12-08T13:29:39Z'));
    expect(timeOf('2026-12-08T13:29:39.899Z')).toBe(Date.parse('2026-12-08T13:29:39.899Z'));
    expect(Number.isNaN(timeOf(null))).toBe(true);
});
