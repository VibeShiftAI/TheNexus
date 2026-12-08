/**
 * Archiving a document record (2026-12-08, task 472b1785, contract
 * docs/contracts/document-review-deliverables.md §16).
 *
 * An archive is a record kept beside the document, never a change to it: the
 * document row, its revisions, reviews, comments, decisions, registrations and
 * history stay exactly as they were, and nothing is deleted. Restoring marks
 * the archive restored, so the document comes back as it was. While an archive
 * is in force the document leaves every document list and count and the
 * Reviews surface (documentQuery in db/document-reviews.js); its own page
 * still opens, says it is archived and names the record that stands in its
 * place; and it takes no new revision, review, decision or other write until
 * it is restored (server/routes/documents.js).
 *
 * Archiving is refused, every reason listed, while anything is still going on
 * with the record:
 *   a review in progress   it is waiting for Robert's review, a review round on
 *                          it is open, or a finished review has not reached
 *                          Praxis yet
 *   a pending decision     an unanswered decision on its current version (its
 *                          decision items, a decision the re-sort recorded, or
 *                          an agent review waiting for his choices)
 *   a pending action       an intended action only his approval allows (send,
 *                          publish, implement), or an active task waiting on it
 *   an outgoing message    one not sent (a draft, an approved grant not yet
 *                          claimed, a send in flight or uncertain)
 *   replacement work       open, or governing its current version, or names of
 *                          what it replaces still pending
 * It is also refused while other archived records name it as the record that
 * stands in their place, so an archive never points at an archived record.
 *
 * Each archive cites Robert's instruction by its saved chat message, verified
 * before it is recorded (server/services/document-archive-instruction.js). The
 * same instruction never archives the same record twice, even after a restore.
 * The record of each archive is immutable except for its restoration, which is
 * recorded once.
 *
 * The methods are spread into the review store (db/document-reviews.js) and
 * use its document, list-row, draft, outgoing and waiting-task readers through
 * `this`.
 */
const { randomUUID } = require('crypto');
const { initializeActivityEvents, recordActivityEvent } = require('./activity-events');

const now = () => new Date().toISOString();

/** Outgoing message states that are not sent yet (the retirement guard's set, db/document-retirements.js). */
const UNSENT_OUTGOING = new Set(['draft', 'approved', 'delivering', 'uncertain']);
/** Who recorded an archive or its restoration: the Praxis runtime credential, Robert's own operator proof, or the one-off script. */
const ARCHIVE_AUTHORITIES = ['runtime_credential', 'operator_credential', 'access_user', 'access_device', 'nexus_script'];
const STATUS_WORDS = { needs_review: 'Needs your review', changes_requested: 'Changes requested', approved: 'Approved', reference: 'Reference', in_progress: 'In progress' };

const sqlList = values => values.map(value => `'${value}'`).join(', ');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function initializeDocumentArchives(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS review_document_archives (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL REFERENCES review_documents(id) ON DELETE CASCADE,
        standing_document_id TEXT NOT NULL,
        message_ref TEXT NOT NULL,
        instruction TEXT NOT NULL,
        reason TEXT,
        task_id TEXT,
        archived_by TEXT NOT NULL,
        authority TEXT NOT NULL CHECK (authority IN (${sqlList(ARCHIVE_AUTHORITIES)})),
        archived_at TEXT NOT NULL,
        previous TEXT NOT NULL,
        restored_at TEXT,
        restored_by TEXT,
        restored_authority TEXT CHECK (restored_authority IS NULL OR restored_authority IN (${sqlList(ARCHIVE_AUTHORITIES)})),
        restore_instruction TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK (standing_document_id != document_id),
        CHECK (json_valid(instruction) AND json_valid(previous)),
        CHECK (json_extract(instruction, '$.message_ref') IS message_ref)
    );
    -- At most one archive in force per document.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_review_document_archives_open
        ON review_document_archives(document_id) WHERE restored_at IS NULL;
    -- A cited instruction archives a record once: replaying it after a restore cannot archive it again.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_review_document_archives_instruction
        ON review_document_archives(document_id, message_ref);
    CREATE INDEX IF NOT EXISTS idx_review_document_archives_standing
        ON review_document_archives(standing_document_id) WHERE restored_at IS NULL;
    -- What was archived, when, on whose instruction and in favour of which record never changes; only its restoration is
    -- written, once.
    CREATE TRIGGER IF NOT EXISTS review_document_archives_immutable
        BEFORE UPDATE OF id, document_id, standing_document_id, message_ref, instruction, reason, task_id, archived_by, authority,
            archived_at, previous, created_at
        ON review_document_archives
        BEGIN SELECT RAISE(ABORT, 'an archive record is immutable; only its restoration is recorded'); END;
    CREATE TRIGGER IF NOT EXISTS review_document_archives_restore_once
        BEFORE UPDATE OF restored_at, restored_by, restored_authority, restore_instruction ON review_document_archives
        WHEN OLD.restored_at IS NOT NULL
        BEGIN SELECT RAISE(ABORT, 'an archive is restored once'); END;`);
    // The review store can be initialized on its own, outside the full Nexus facade.
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'ag_events' AND type = 'table'").get()) initializeActivityEvents(db);
}

function parseJson(value, fallback) {
    if (value === null || value === undefined || value === '') return fallback;
    if (typeof value !== 'string') return value;
    try { return JSON.parse(value); } catch { return fallback; }
}

function archiveOut(row) {
    if (!row) return null;
    return {
        ...row,
        instruction: parseJson(row.instruction, {}),
        previous: parseJson(row.previous, {}),
        restore_instruction: parseJson(row.restore_instruction, null),
    };
}

/** One reason archiving is refused, in words, with the facts it rests on. */
function reason(code, message, details = {}) {
    return { code, message, ...details };
}

/** A refusal the route answers with its status, code and reasons. */
function refusal(status, code, message, details = {}) {
    return Object.assign(new Error(message), { status, code, ...details });
}

function createDocumentArchiveStore(db) {
    /** Where the document stands now, as an archive records it and a restore compares it. */
    function snapshot(store, doc) {
        const row = store.getDocumentListRow(doc.id);
        return {
            review_status: row.review_status,
            list_bucket: row.replacement_id ? 'in_progress' : row.agent_review_ready ? 'needs_review' : row.review_status,
            requires_review: doc.requires_review === true,
            intended_action: doc.intended_action || 'none',
            blocking_task_ids: doc.blocking_task_ids || [],
            current_revision_id: doc.current_revision_id || null,
            revision_count: db.prepare('SELECT COUNT(*) AS n FROM review_document_revisions WHERE document_id = ?').get(doc.id).n,
            updated_at: doc.updated_at,
        };
    }

    return {
        getArchive(id) { return archiveOut(db.prepare('SELECT * FROM review_document_archives WHERE id = ?').get(id)); },
        findOpenArchive(documentId) {
            return archiveOut(db.prepare('SELECT * FROM review_document_archives WHERE document_id = ? AND restored_at IS NULL').get(documentId));
        },
        /** Every archive of a document, newest first, restored ones included. */
        listArchives(documentId) {
            return db.prepare('SELECT * FROM review_document_archives WHERE document_id = ? ORDER BY archived_at DESC, rowid DESC').all(documentId).map(archiveOut);
        },
        /** The archive this instruction recorded on this document, in force or restored. */
        findArchiveByInstruction(documentId, messageRef) {
            return archiveOut(db.prepare('SELECT * FROM review_document_archives WHERE document_id = ? AND message_ref = ?').get(documentId, messageRef));
        },
        /** Archives in force that name this document as the record standing in their place, oldest first. */
        listArchivesStandingOn(documentId) {
            return db.prepare('SELECT * FROM review_document_archives WHERE standing_document_id = ? AND restored_at IS NULL ORDER BY archived_at ASC, rowid ASC')
                .all(documentId).map(archiveOut);
        },
        /** Where `doc` stands now (review status, list bucket, review requirement, revision): what an archive keeps and a restore compares. */
        archiveSnapshot(doc) { return snapshot(this, doc); },

        /**
         * Whether `doc` may be archived now, from its state now. Returns
         * { ok: true } or { ok: false, reasons } with every reason it may not.
         */
        archiveCheck(doc) {
            const row = this.getDocumentListRow(doc.id);
            const reasons = [];
            // A review in progress.
            if (row.requires_review && ['needs_review', 'changes_requested'].includes(row.review_status)) {
                reasons.push(reason('review_waiting', `It is waiting for your review (${STATUS_WORDS[row.review_status]}); decide it, or move it to Reference, before it can be archived`,
                    { review_status: row.review_status }));
            }
            const drafts = this.listOpenDrafts(doc.id);
            if (drafts.length) {
                const comments = drafts.reduce((n, draft) => n + this.listComments(draft.id).length, 0);
                reasons.push(reason('review_draft', `A review of it is open (${plural(drafts.length, 'draft round')}, ${plural(comments, 'comment')}); finish or discard it first`,
                    { review_ids: drafts.map(draft => draft.id), comment_count: comments }));
            }
            const undelivered = db.prepare("SELECT id, review_id, delivery_status FROM document_review_submissions WHERE document_id = ? AND delivery_status != 'delivered' ORDER BY created_at ASC")
                .all(doc.id);
            if (undelivered.length) {
                reasons.push(reason('review_undelivered', `${undelivered.length === 1 ? 'A finished review of it has' : `${undelivered.length} finished reviews of it have`} not reached Praxis yet (${undelivered.map(s => s.delivery_status).join(', ')})`,
                    { submission_ids: undelivered.map(s => s.id) }));
            }
            // A pending decision.
            if (row.ground_decision) {
                reasons.push(row.agent_review_ready
                    ? reason('decision_pending', "An agent's review of its current version is waiting for your choices")
                    : reason('decision_pending', 'It has a decision on its current version that you have not answered'));
            }
            // A pending action.
            if (row.ground_action) {
                reasons.push(reason('action_pending', `Its intended action is ${doc.intended_action}, which only your approval allows; Nexus cannot tell that it is settled`,
                    { intended_action: doc.intended_action }));
            }
            const waiting = this.listWaitingTasks(doc.id);
            if (waiting.length) {
                reasons.push(reason('tasks_waiting', `${waiting.length === 1 ? 'A task is' : `${waiting.length} tasks are`} waiting on it: ${waiting.map(t => t.title || t.id).join('; ')}`,
                    { task_ids: waiting.map(t => t.id) }));
            }
            // An outgoing message.
            const outgoing = this.getOutgoing(doc.id);
            if (outgoing && UNSENT_OUTGOING.has(outgoing.status)) {
                reasons.push(reason('outgoing_message', `It has an outgoing message that is not sent (${outgoing.status})`, { outgoing_status: outgoing.status }));
            }
            // Replacement work.
            if (row.replacement_id) {
                const task = row.replacement_task_id ? ` (task ${row.replacement_task_id})` : '';
                reasons.push(reason('replacement_work', ['failed', 'cancelled'].includes(row.replacement_state)
                    ? `Its current version came from replacement work that ${row.replacement_state === 'failed' ? 'failed' : 'was cancelled'}${task} and waits for a recovery`
                    : `Replacement work on it is ${row.replacement_state}${task}`,
                { replacement_id: row.replacement_id, replacement_state: row.replacement_state, task_id: row.replacement_task_id || null }));
            }
            if (this.hasPendingSupersessions(doc.id)) {
                reasons.push(reason('replacement_work', 'It names documents it replaces that it has not retired yet; they would wait on it forever'));
            }
            const replacing = [...new Set(this.listSupersessionsTargeting(doc.id).filter(name => name.outcome === 'pending').map(name => name.document_id))];
            if (replacing.length) {
                reasons.push(reason('replacement_work', `${replacing.length === 1 ? 'A replacing document names' : `${replacing.length} replacing documents name`} it as the record ${replacing.length === 1 ? 'it replaces' : 'they replace'} and ${replacing.length === 1 ? 'has' : 'have'} not retired it yet (${replacing.join(', ')}); let that settle first`,
                    { replacing_document_ids: replacing }));
            }
            // An archive never points at an archived record.
            const standingFor = this.listArchivesStandingOn(doc.id);
            if (standingFor.length) {
                reasons.push(reason('stands_for_archived', `${standingFor.length === 1 ? 'An archived record names' : `${standingFor.length} archived records name`} it as the record that stands in ${standingFor.length === 1 ? 'its' : 'their'} place`,
                    { document_ids: standingFor.map(a => a.document_id) }));
            }
            return reasons.length ? { ok: false, reasons } : { ok: true, reasons: [] };
        },

        /**
         * Archive `targetId` in favour of `standingId` on a verified instruction (`instruction` is the evidence the
         * verifier returned). Re-reads every guard under the write lock. Returns { archive, duplicate }: the same
         * instruction sent again while the archive is in force returns it unchanged. Throws a refusal (status, code,
         * reasons) otherwise.
         */
        archiveDocument({ targetId, standingId, instruction, reason: why = null, taskId = null, actorId, authority }) {
            if (!ARCHIVE_AUTHORITIES.includes(authority)) throw new Error(`unknown archive authority ${authority}`);
            if (typeof instruction?.message_ref !== 'string' || !instruction.message_ref) throw new Error('an archive cites the instruction it acts on');
            return db.transaction(() => {
                const doc = this.getDocument(targetId);
                if (!doc) throw refusal(404, 'not_found', 'Document not found');
                const prior = this.findArchiveByInstruction(doc.id, instruction.message_ref);
                if (prior && !prior.restored_at) {
                    if (prior.standing_document_id === standingId) return { archive: prior, duplicate: true };
                    throw refusal(409, 'archive_conflict', `This instruction already archived the record in favour of ${prior.standing_document_id}`, { archive: prior });
                }
                if (prior) {
                    throw refusal(409, 'instruction_used', `This instruction already archived the record once (${prior.archived_at}) and it was restored since (${prior.restored_at}); archiving it again needs a new instruction`, { archive: prior });
                }
                const open = this.findOpenArchive(doc.id);
                if (open) throw refusal(409, 'already_archived', `The record is already archived (${open.archived_at}) in favour of ${open.standing_document_id}`, { archive: open });
                if (standingId === doc.id) throw refusal(400, 'standing_is_self', 'A record cannot stand in its own place');
                const standing = this.getDocument(standingId);
                if (!standing) throw refusal(404, 'standing_not_found', `No document has the id ${standingId}, so it cannot stand in this record's place`);
                const standingArchive = this.findOpenArchive(standing.id);
                if (standingArchive) throw refusal(409, 'standing_archived', `The record named to stand in its place is itself archived (${standingArchive.archived_at}), in favour of ${standingArchive.standing_document_id}`);
                const check = this.archiveCheck(doc);
                if (!check.ok) throw refusal(409, 'archive_refused', `It cannot be archived: ${check.reasons.map(r => r.message).join('; ')}`, { reasons: check.reasons });
                const ts = now();
                const id = randomUUID();
                db.prepare(`INSERT INTO review_document_archives (id, document_id, standing_document_id, message_ref, instruction, reason, task_id,
                    archived_by, authority, archived_at, previous, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
                    .run(id, doc.id, standing.id, instruction.message_ref, JSON.stringify(instruction), why, taskId, actorId || 'unknown', authority, ts,
                        JSON.stringify(snapshot(this, doc)), ts, ts);
                const quote = typeof instruction.quote === 'string' ? ` (“${instruction.quote}”)` : '';
                recordActivityEvent(db, {
                    idempotency_key: `document-archived:${id}`, event_type: 'document_archived', source: 'nexus:documents',
                    title: `Archived “${doc.title}”; “${standing.title}” stands in its place`.replace(/\s+/g, ' '),
                    message: `Archived on Robert's instruction${quote}, ${instruction.message_ref}. Nothing was deleted, and it can be restored.\n\n`
                        + `[Archived record](/documents/${encodeURIComponent(doc.id)}) · [Record that stands](/documents/${encodeURIComponent(standing.id)})`,
                    task_id: taskId || doc.task_id, created_at: ts, requires_action: false,
                    metadata: { document_id: doc.id, archive_id: id, standing_document_id: standing.id, message_ref: instruction.message_ref, authority },
                });
                return { archive: this.getArchive(id), duplicate: false };
            }).immediate();
        },

        /**
         * Restore the archived record: the archive is recorded as restored and the document, untouched while it was
         * archived, is back in the lists as it was. Returns the restored archive, or null when none was in force.
         * `expectedArchiveId` is the archive the caller checked (its instruction was verified against that archive's
         * time): when a different archive is in force by the time the write lock is held, nothing is restored.
         */
        restoreDocument(documentId, { actorId, authority, instruction = null, expectedArchiveId = null }) {
            if (!ARCHIVE_AUTHORITIES.includes(authority)) throw new Error(`unknown archive authority ${authority}`);
            return db.transaction(() => {
                const open = this.findOpenArchive(documentId);
                if (!open) return null;
                if (expectedArchiveId && open.id !== expectedArchiveId) {
                    throw refusal(409, 'archive_changed', `The record was restored and archived again (${open.archived_at}) while this request was checked; nothing was restored. Load it again and restore the archive now in force`,
                        { archive: open });
                }
                const ts = now();
                db.prepare('UPDATE review_document_archives SET restored_at = ?, restored_by = ?, restored_authority = ?, restore_instruction = ?, updated_at = ? WHERE id = ?')
                    .run(ts, actorId || 'unknown', authority, instruction ? JSON.stringify(instruction) : null, ts, open.id);
                const doc = this.getDocument(documentId);
                recordActivityEvent(db, {
                    idempotency_key: `document-restored:${open.id}`, event_type: 'document_restored', source: 'nexus:documents',
                    title: `Restored “${doc.title}” from the archive`.replace(/\s+/g, ' '),
                    message: `${instruction ? `Restored on Robert's instruction, ${instruction.message_ref}.` : 'Restored by Robert from its page.'} It is back in the document lists as it was.\n\n`
                        + `[Document](/documents/${encodeURIComponent(documentId)})`,
                    task_id: doc.task_id, created_at: ts, requires_action: false,
                    metadata: { document_id: documentId, archive_id: open.id, standing_document_id: open.standing_document_id, authority, message_ref: instruction?.message_ref || null },
                });
                return this.getArchive(open.id);
            }).immediate();
        },
    };
}

module.exports = { initializeDocumentArchives, createDocumentArchiveStore, ARCHIVE_AUTHORITIES };
