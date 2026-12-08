/**
 * Retiring review documents on a named replacement or a verified event
 * (contract docs/contracts/document-review-deliverables.md §13).
 *
 * A chat ruling, a purpose change, cancellation of revision work or Robert's
 * own instruction (§13.10: his saved chat message naming the document) cites
 * the event on the same retirement record. Its citation survives reopening,
 * so replay cannot retire the document again. A new retirement and its
 * informational activity entry share a transaction.
 *
 * A registration may name the waiting review documents it replaces, by
 * document id, deliverable key or exact path. Each name is a row of
 * `review_document_supersessions` on the replacing document, with its
 * outcome. Nothing is ever matched by title, project or age: a name resolves
 * to a document only through one of those three exact identities.
 *
 * Robert's ruling on 2026-11-19 (option A): a named document is retired only
 * once the replacing document is itself waiting for his review and ready to
 * view. Until then the name is `pending`, and it is applied the moment the
 * replacing document enters his queue (the route decides that gate, since
 * readiness of visual media is a route-level check).
 *
 * Retiring moves the named document from its review bucket into Reference by
 * clearing `requires_review`, exactly the state of a document with no review
 * request. It records no decision (approve, request changes or anything
 * else), so no consumer can act on its intended action, and it leaves the
 * document's waiting-task list, decisions and drafts untouched so the existing
 * request-review call restores the earlier state. The record of each
 * retirement (`review_document_retirements`) is immutable except for its
 * reopening, and it stays with the document after a reopen.
 *
 * A named document stays waiting, with every reason recorded, when it has
 * open replacement work, an outgoing message that is not sent, draft review
 * comments not yet submitted, active tasks waiting on it, or an agent review
 * waiting for Robert's choices (that last one keeps it in Needs your review
 * whatever its review requirement, so retiring could not move it anyway).
 *
 * The methods are spread into the review store (db/document-reviews.js) and
 * use its document, draft, outgoing and waiting-task readers through `this`.
 */
const { randomUUID } = require('crypto');
const { initializeActivityEvents, recordActivityEvent } = require('./activity-events');

const now = () => new Date().toISOString();

/** How a registration may name a document it replaces: exact identities only. */
const NAME_FIELDS = ['document_id', 'deliverable_key', 'path'];
/**
 * The outcome of one name:
 *   pending       the replacing document is not yet waiting for review and ready; applied when it is
 *   retired       the named document was moved to Reference by this name (terminal: only Robert's request-review undoes it)
 *   left_waiting  the named document has a reason to stay in the queue (reasons say which)
 *   not_found     no document has that id, key or path
 *   not_waiting   the named document is already out of the queue (reference, already retired or approved)
 *   self          the name is the replacing document itself
 *   ambiguous     the path names several documents; name one by id or key
 */
const SUPERSESSION_OUTCOMES = ['pending', 'retired', 'left_waiting', 'not_found', 'not_waiting', 'self', 'ambiguous'];
/** Outgoing message states that are not sent yet (a draft, an approved grant not yet claimed, a send in flight or uncertain). */
const UNSENT_OUTGOING = new Set(['draft', 'approved', 'delivering', 'uncertain']);
/** List buckets a named document can be retired from. `in_progress` is waiting too, but its open work keeps it there. */
const WAITING_BUCKETS = new Set(['needs_review', 'changes_requested', 'in_progress']);

const sqlList = values => values.map(value => `'${value}'`).join(', ');

const SUPERSESSION_TRIGGERS = ['registration', 'review_requested', 'ready'];
/**
 * Each verified event and the field that cites it. Review grounds (contract §15, task dcc2a7be) added two:
 *   no_review_ground  a registration asked for Robert's review without a ground in force (nothing waiting on the
 *                     document), so it was registered as reference; cites that registration
 *   review_resort     the one-time re-sort of the documents waiting on 2026-11-25 found nothing waiting on the
 *                     document; cites Robert's ruling ("go with C") by its saved chat message
 */
const GROUND_CITATIONS = {
    chat_ruling: 'message_ref',
    purpose_changed: 'registration_id',
    revision_task_cancelled: 'replacement_id',
    no_review_ground: 'registration_id',
    review_resort: 'message_ref',
    // Robert told Praxis to retire this document (task fadcf940, contract §13.10): his saved chat message names it.
    operator_instruction: 'message_ref',
};
const NO_GROUND_CODES = new Set(['no_review_ground', 'invalid_review_ground']);
const MESSAGE_REF = /^nexus:\/\/conversation\/[^/]+\/message\/[^/]+$/;
/**
 * How Robert's instruction names the document: exact identities only (§13.1's rule), never its title.
 *   link       a review link, /documents/<id> or /api/documents/<id>
 *   id         the whole document id
 *   id_prefix  the start of the id, at least its first group, that no other document's id starts with
 *   path       the registered path
 */
const INSTRUCTION_NAMING = new Set(['link', 'id', 'id_prefix', 'path']);
/** Intended actions Robert's approval would allow (contract §15.1, `gated_action`). Retiring records no approval. */
const PENDING_ACTIONS = new Set(['send', 'publish', 'implement']);
/**
 * What may still be attached to a document Robert tells Praxis to retire, and which of it he can confirm. Retiring
 * moves a document out of the queue only by clearing `requires_review`; open replacement work keeps it In progress and
 * an agent review waiting for his choices keeps it in Needs your review whatever that flag says (queuePosition), so
 * those are settled first. The rest stays exactly as it is after the retirement, which is what he confirms.
 */
const CONFIRMABLE_ATTACHMENTS = new Set(['pending_action', 'outgoing_unsent', 'draft_comments', 'waiting_tasks']);
const GROUND_TYPES = Object.keys(GROUND_CITATIONS);
const GROUND_CITATION_SQL = `CASE trigger ${Object.entries(GROUND_CITATIONS)
    .map(([type, field]) => `WHEN '${type}' THEN json_extract(ground, '$.${field}')`).join(' ')} END`;

function initializeDocumentRetirements(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS review_document_supersessions (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL REFERENCES review_documents(id) ON DELETE CASCADE,
        named_by TEXT NOT NULL CHECK (named_by IN (${sqlList(NAME_FIELDS)})),
        named_value TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK (outcome IN (${sqlList(SUPERSESSION_OUTCOMES)})),
        reasons TEXT NOT NULL DEFAULT '[]',
        target_document_id TEXT,
        candidate_ids TEXT NOT NULL DEFAULT '[]',
        retirement_id TEXT,
        registration_id TEXT,
        revision_id TEXT,
        task_id TEXT,
        declared_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        evaluated_at TEXT
    );
    -- A name is one row per replacing document; naming it again re-evaluates that row.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_review_document_supersessions_name
        ON review_document_supersessions(document_id, named_by, named_value);
    CREATE INDEX IF NOT EXISTS idx_review_document_supersessions_pending
        ON review_document_supersessions(outcome, document_id);
    CREATE INDEX IF NOT EXISTS idx_review_document_supersessions_target
        ON review_document_supersessions(target_document_id);`);

    const retirementColumns = `(
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL REFERENCES review_documents(id) ON DELETE CASCADE,
        replaced_by_document_id TEXT,
        replaced_by_revision_id TEXT,
        supersession_id TEXT,
        registration_id TEXT,
        task_id TEXT,
        named_by TEXT,
        named_value TEXT,
        trigger TEXT NOT NULL CHECK (trigger IN (${sqlList([...SUPERSESSION_TRIGGERS, ...GROUND_TYPES])})),
        retired_by TEXT NOT NULL,
        retired_at TEXT NOT NULL,
        previous TEXT NOT NULL,
        reopened_at TEXT,
        reopened_by TEXT,
        reopened_via TEXT CHECK (reopened_via IS NULL OR reopened_via IN ('request_review', 'registration')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        ground TEXT,
        CHECK (CASE WHEN trigger IN (${sqlList(SUPERSESSION_TRIGGERS)})
            THEN ground IS NULL AND replaced_by_document_id IS NOT NULL AND supersession_id IS NOT NULL AND named_by IS NOT NULL AND named_value IS NOT NULL
            ELSE ground IS NOT NULL AND json_extract(ground, '$.type') IS trigger AND (${GROUND_CITATION_SQL}) IS NOT NULL
            END)
    )`;
    db.transaction(() => {
        // SQLite cannot relax the predecessor-only NOT NULL and trigger CHECK in place. A table created before a
        // trigger type existed names only the types it was created with in its CHECK, so it is rebuilt the same way;
        // its indexes and triggers go with it and are created again below with the current citations.
        const columns = db.pragma('table_info(review_document_retirements)').map(column => column.name);
        const tableSql = columns.length
            ? db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'review_document_retirements'").get()?.sql || ''
            : '';
        const missingType = [...SUPERSESSION_TRIGGERS, ...GROUND_TYPES].some(type => !tableSql.includes(`'${type}'`));
        if (columns.length && (!columns.includes('ground') || missingType)) {
            const legacyColumns = columns.map(name => `"${name.replace(/"/g, '""')}"`).join(', ');
            db.exec(`CREATE TABLE review_document_retirements_v2 ${retirementColumns};
                INSERT INTO review_document_retirements_v2 (rowid, ${legacyColumns})
                    SELECT rowid, ${legacyColumns} FROM review_document_retirements;
                DROP TABLE review_document_retirements;
                ALTER TABLE review_document_retirements_v2 RENAME TO review_document_retirements;`);
        } else {
            db.exec(`CREATE TABLE IF NOT EXISTS review_document_retirements ${retirementColumns}`);
        }
        db.exec(`
    -- At most one retirement in force per document.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_review_document_retirements_open
        ON review_document_retirements(document_id) WHERE reopened_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_review_document_retirements_document
        ON review_document_retirements(document_id, retired_at);
    CREATE INDEX IF NOT EXISTS idx_review_document_retirements_replaced_by
        ON review_document_retirements(replaced_by_document_id);
    -- A cited event cannot retire the same document again after an explicit reopen.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_review_document_retirements_ground
        ON review_document_retirements(document_id, trigger, (${GROUND_CITATION_SQL})) WHERE ground IS NOT NULL;
    -- The record of what was retired, when, by which registration and task, and its previous state never changes;
    -- only its reopening is written, once.
    CREATE TRIGGER IF NOT EXISTS review_document_retirements_immutable
        BEFORE UPDATE OF id, document_id, replaced_by_document_id, replaced_by_revision_id, supersession_id, registration_id,
            task_id, named_by, named_value, trigger, retired_by, retired_at, previous, created_at, ground
        ON review_document_retirements
        BEGIN SELECT RAISE(ABORT, 'a retirement record is immutable; only its reopening is recorded'); END;
    CREATE TRIGGER IF NOT EXISTS review_document_retirements_reopen_once
        BEFORE UPDATE OF reopened_at, reopened_by, reopened_via ON review_document_retirements
        WHEN OLD.reopened_at IS NOT NULL
        BEGIN SELECT RAISE(ABORT, 'a retirement is reopened once'); END;`);
        // The review store can be initialized on its own, outside the full Nexus facade.
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'ag_events' AND type = 'table'").get()) initializeActivityEvents(db);
    }).immediate();
}

function parseJson(value, fallback) {
    if (value === null || value === undefined || value === '') return fallback;
    if (typeof value !== 'string') return value;
    try { return JSON.parse(value); } catch { return fallback; }
}

function supersessionOut(row) {
    if (!row) return null;
    return { ...row, reasons: parseJson(row.reasons, []), candidate_ids: parseJson(row.candidate_ids, []) };
}

function retirementOut(row) {
    if (!row) return null;
    return { ...row, previous: parseJson(row.previous, {}), ground: parseJson(row.ground, null) };
}

/** A human-readable reason a named document stays in the queue, with the facts it rests on. */
function reason(code, message, details = {}) {
    return { code, message, ...details };
}

function citedGround(ground) {
    const text = value => typeof value === 'string' && value.trim().length > 0;
    if (!ground || !Object.hasOwn(GROUND_CITATIONS, ground.type) || !text(ground[GROUND_CITATIONS[ground.type]])) return false;
    if (ground.type === 'revision_task_cancelled') return text(ground.task_id);
    if (ground.type === 'no_review_ground') {
        // `rejected` lists each named ground that did not hold, with its reason; empty when nothing was named.
        return NO_GROUND_CODES.has(ground.code) && Array.isArray(ground.rejected)
            && ground.rejected.every(entry => text(entry?.reason))
            && (ground.code === 'no_review_ground' ? ground.rejected.length === 0 : ground.rejected.length > 0);
    }
    if (ground.type === 'review_resort') {
        // Robert's ruling, the task that carried out the re-sort, and what reading this document found.
        return MESSAGE_REF.test(ground.message_ref) && text(ground.task_id) && text(ground.finding);
    }
    if (ground.type === 'purpose_changed') {
        return (ground.previous_purpose === null || typeof ground.previous_purpose === 'string')
            && text(ground.purpose) && ground.purpose !== ground.previous_purpose;
    }
    if (ground.type === 'operator_instruction') {
        // His message, how it names the document, the reason given and the version he was told about. `confirmed`
        // is his later reply after being told what was still attached: that message and each attachment it covers.
        const confirmed = ground.confirmed;
        return MESSAGE_REF.test(ground.message_ref) && text(ground.reason) && INSTRUCTION_NAMING.has(ground.named_by)
            && text(ground.revision_id)
            && (confirmed === null || confirmed === undefined || (MESSAGE_REF.test(confirmed.message_ref)
                && confirmed.message_ref !== ground.message_ref && text(confirmed.asked_at)
                && Array.isArray(confirmed.codes) && confirmed.codes.length > 0
                && confirmed.codes.every(code => CONFIRMABLE_ATTACHMENTS.has(code))));
    }
    return Array.isArray(ground.answers) && ground.answers.length > 0
        && ground.answers.every(answer => text(answer?.decision_id) && text(answer.answer) && text(answer.message_ref))
        && ground.answers.some(answer => answer.message_ref === ground.message_ref);
}

/** Used in the activity feed and in the record on the document page. */
function retirementGroundReason(ground) {
    switch (ground.type) {
        case 'chat_ruling': return `Robert answered all the recorded questions in chat (${ground.message_ref}).`;
        case 'purpose_changed': return `Registration ${ground.registration_id} changed the stated purpose to “${ground.purpose}”.`;
        case 'revision_task_cancelled': return `The task to produce its revised version was cancelled (task ${ground.task_id}, replacement ${ground.replacement_id}).`;
        case 'no_review_ground': return ground.code === 'invalid_review_ground'
            ? `Registered as reference: registration ${ground.registration_id} asked for your review, but the ground it named does not hold (${ground.rejected.map(entry => entry.reason).join('; ')}).`
            : `Registered as reference: registration ${ground.registration_id} asked for your review without naming anything waiting on it (a task, a decision, a send or publish, or your own request).`;
        case 'review_resort': return `Re-sorted to Reference under your ruling (${ground.message_ref}): nothing was waiting on it. ${ground.finding}`;
        case 'operator_instruction': return `Moved to Reference on your instruction (${ground.message_ref}): ${ground.reason.trim().replace(/([^.!?])$/, '$1.')}`
            + (ground.confirmed ? ` You confirmed it after being told what was still attached (${ground.confirmed.codes.join(', ')}; ${ground.confirmed.message_ref}).` : '')
            + ' Nothing was approved or answered.';
    }
}

/** A stored time as milliseconds: ISO, or SQLite's `datetime('now')` form, which is UTC without a zone. */
function timeOf(value) {
    if (typeof value !== 'string' || !value) return NaN;
    return Date.parse(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(value) ? `${value.replace(' ', 'T')}Z` : value);
}

/**
 * Whether the text from `index` for `length` characters stands alone: no character joined to it before (`before`)
 * or after (`after`) that would make it part of a longer token or path. A full stop followed by a space or the end
 * of the message closes a sentence and is not part of it.
 */
function boundedAt(text, index, length, before, after) {
    const prev = text[index - 1];
    const next = text[index + length];
    const endsSentence = next === '.' && (text[index + length + 1] === undefined || /\s/.test(text[index + length + 1]));
    return !(prev !== undefined && before.test(prev)) && (endsSentence || !(next !== undefined && after.test(next)));
}

/**
 * How Robert's message names `doc`, or null. Exact identities only: the review link, the whole id, the start of the
 * id from its first group on when `uniquePrefix` says no other document's id starts with it, or the registered path.
 * A title is never matched (§13.1: nothing is ever retired on title, project or age similarity).
 */
function instructionNaming(text, doc, uniquePrefix) {
    const body = String(text || '');
    const id = String(doc.id).toLowerCase();
    for (const link of body.matchAll(/\/(?:api\/)?documents\/([\w-]+)/g)) {
        if (link[1].toLowerCase() === id) return 'link';
    }
    const group = id.split('-')[0];
    for (const token of body.matchAll(/[0-9a-f][0-9a-f-]*/gi)) {
        if (!boundedAt(body, token.index, token[0].length, /[\w-]/, /[\w-]/)) continue;
        const value = token[0].toLowerCase();
        if (value === id) return 'id';
        if (value.length >= group.length && value.startsWith(group) && id.startsWith(value) && uniquePrefix(value)) return 'id_prefix';
    }
    if (typeof doc.path === 'string' && doc.path) {
        for (let at = body.indexOf(doc.path); at !== -1; at = body.indexOf(doc.path, at + 1)) {
            // Before it, nothing of a longer path; after it, only a space, a closing bracket or quote, or punctuation.
            if (boundedAt(body, at, doc.path.length, /[\w./~-]/, /[^\s)\]>"'`,;!?]/)) return 'path';
        }
    }
    return null;
}

function createDocumentRetirementStore(db) {
    // Call with the queue check and any supersession update in the same transaction.
    function recordRetirement(store, { target, bucket, trigger, successor, supersession, ground = null }) {
        const ts = now();
        const id = randomUUID();
        const previous = {
            // The chat verifier compares an unpinned proposal with the date
            // of the document it referred to, including on an HTTP retry.
            ...(ground?.type === 'chat_ruling' ? { updated_at: target.updated_at } : {}),
            requires_review: target.requires_review === true,
            review_status: store.getReviewStatus(target.id),
            list_bucket: bucket,
            blocking_task_ids: target.blocking_task_ids || [],
            intended_action: target.intended_action || 'none',
            current_revision_id: target.current_revision_id || null,
        };
        const registrationId = supersession?.registration_id || ground?.registration_id || null;
        const taskId = supersession?.task_id || ground?.task_id || null;
        db.prepare(`INSERT INTO review_document_retirements (id, document_id, replaced_by_document_id, replaced_by_revision_id, supersession_id,
            registration_id, task_id, named_by, named_value, trigger, retired_by, retired_at, previous, created_at, updated_at, ground)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(id, target.id, successor?.id || null, successor?.current_revision_id || supersession?.revision_id || null, supersession?.id || null,
                registrationId, taskId, supersession?.named_by || null, supersession?.named_value || null, trigger, supersession?.declared_by || 'praxis',
                ts, JSON.stringify(previous), ts, ts, ground ? JSON.stringify(ground) : null);
        store.updateDocument(target.id, { requires_review: false });
        const cause = ground ? retirementGroundReason(ground)
            : `Replaced by “${successor.title}” (${successor.id}), named by ${supersession.named_by} ${supersession.named_value}.`;
        recordActivityEvent(db, {
            event_type: 'document_retired', source: 'nexus:documents',
            title: `Moved “${target.title}” to Reference. ${cause}`.replace(/\s+/g, ' '),
            message: `${cause}\n\n[Review document](/documents/${encodeURIComponent(target.id)})`,
            task_id: taskId || target.task_id, created_at: ts, requires_action: false,
            metadata: { document_id: target.id, retirement_id: id, trigger, ground, replaced_by_document_id: successor?.id || null },
        });
        return store.getRetirement(id);
    }

    return {
        // ── Names a registration declared (the replacing document's side) ─────
        getSupersession(id) { return supersessionOut(db.prepare('SELECT * FROM review_document_supersessions WHERE id = ?').get(id)); },
        /** Every name a document's registrations declared, oldest first. */
        listSupersessions(documentId) {
            return db.prepare('SELECT * FROM review_document_supersessions WHERE document_id = ? ORDER BY created_at ASC, rowid ASC')
                .all(documentId).map(supersessionOut);
        },
        /** Names that resolved to this document from other documents, oldest first (shown on the named document's page). */
        listSupersessionsTargeting(documentId) {
            return db.prepare('SELECT * FROM review_document_supersessions WHERE target_document_id = ? AND document_id != ? ORDER BY created_at ASC, rowid ASC')
                .all(documentId, documentId).map(supersessionOut);
        },
        /** Replacing documents that still hold pending names: lists and counts apply them before reading. */
        listPendingSuccessorIds() {
            return db.prepare("SELECT DISTINCT document_id FROM review_document_supersessions WHERE outcome = 'pending' ORDER BY document_id").all()
                .map(row => row.document_id);
        },
        hasPendingSupersessions(documentId) {
            return Boolean(db.prepare("SELECT 1 FROM review_document_supersessions WHERE document_id = ? AND outcome = 'pending' LIMIT 1").get(documentId));
        },
        /**
         * Record that a registration of `documentId` names something it replaces.
         * A name already declared keeps its row: a retired one is left exactly as
         * it is (only Robert's request-review undoes a retirement, and a later
         * registration naming it again must not undo his reopening); any other
         * outcome is reset to pending under the newest registration, to be
         * evaluated by the caller. Run inside the registration transaction.
         */
        declareSupersession({ document_id, named_by, named_value, registration_id = null, revision_id = null, task_id = null, declared_by }) {
            if (!NAME_FIELDS.includes(named_by)) throw new Error(`unknown name field ${named_by}`);
            const existing = db.prepare('SELECT * FROM review_document_supersessions WHERE document_id = ? AND named_by = ? AND named_value = ?')
                .get(document_id, named_by, named_value);
            const ts = now();
            if (existing) {
                if (existing.outcome !== 'retired') {
                    db.prepare(`UPDATE review_document_supersessions SET outcome = 'pending', reasons = '[]', candidate_ids = '[]',
                        registration_id = ?, revision_id = ?, task_id = ?, declared_by = ?, updated_at = ? WHERE id = ?`)
                        .run(registration_id, revision_id, task_id, declared_by, ts, existing.id);
                }
                return this.getSupersession(existing.id);
            }
            const id = randomUUID();
            db.prepare(`INSERT INTO review_document_supersessions (id, document_id, named_by, named_value, outcome, registration_id, revision_id, task_id,
                declared_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`)
                .run(id, document_id, named_by, named_value, registration_id, revision_id, task_id, declared_by, ts, ts);
            return this.getSupersession(id);
        },
        /** Store the evaluated outcome of a name (never `retired`: retireDocument writes that, with its record). */
        settleSupersession(id, { outcome, reasons = [], target_document_id = null, candidate_ids = [] }) {
            if (!SUPERSESSION_OUTCOMES.includes(outcome) || outcome === 'retired') throw new Error(`cannot settle a name as ${outcome}`);
            const ts = now();
            db.prepare(`UPDATE review_document_supersessions SET outcome = ?, reasons = ?, target_document_id = ?, candidate_ids = ?, updated_at = ?, evaluated_at = ?
                WHERE id = ? AND outcome != 'retired'`)
                .run(outcome, JSON.stringify(reasons), target_document_id, JSON.stringify(candidate_ids), ts, ts, id);
            return this.getSupersession(id);
        },

        // ── Whether a named document may leave the queue ──────────────────────
        /** Documents registered at this exact path (one per task); a path naming several is ambiguous. */
        findDocumentsByPath(filePath) {
            return db.prepare('SELECT id FROM review_documents WHERE path = ? ORDER BY created_at ASC, id ASC').all(filePath).map(row => this.getDocument(row.id));
        },
        /** Draft review rounds of a document holding anything not yet submitted: comments, a summary or decision answers. */
        listUnsubmittedDrafts(documentId) {
            return this.listOpenDrafts(documentId).map(review => ({
                review,
                comment_count: this.listComments(review.id).length,
                answer_count: Array.isArray(review.decision_answers) ? review.decision_answers.length : 0,
            })).filter(draft => draft.comment_count > 0 || draft.answer_count > 0 || String(draft.review.summary || '').trim());
        },
        /**
         * Where `doc` sits for this rule, from one list-row read: waiting for
         * Robert's review (its review was requested, or an agent review keeps it
         * in Needs your review), or out of the queue with the reason. A document
         * whose review was never requested is not waiting even while replacement
         * work lists it under In progress: retiring could not move it.
         */
        queuePosition(doc) {
            const row = this.getDocumentListRow(doc.id);
            const bucket = row.replacement_id ? 'in_progress' : row.agent_review_ready ? 'needs_review' : row.review_status;
            // An archived record is never in the queue (contract §16; findOpenArchive comes from the archive store spread beside this one).
            const archive = this.findOpenArchive(doc.id);
            if (archive) {
                return { waiting: false, bucket, row, reasons: [reason('archived', `It is archived (${archive.archived_at}); ${archive.standing_document_id} stands in its place`,
                    { archive_id: archive.id, standing_document_id: archive.standing_document_id })] };
            }
            if (WAITING_BUCKETS.has(bucket) && (row.requires_review || row.agent_review_ready)) return { waiting: true, bucket, row };
            const open = this.findOpenRetirement(doc.id);
            const reasons = open
                ? [reason('already_retired', open.ground ? retirementGroundReason(open.ground) : 'It was already moved to Reference when another document replaced it',
                    { replaced_by_document_id: open.replaced_by_document_id, retired_at: open.retired_at })]
                : bucket === 'approved'
                    ? [reason('approved', 'It is already approved, so it is not waiting for your review')]
                    : [reason('reference', 'It is a reference document, not waiting for your review')];
            return { waiting: false, bucket, row, reasons };
        },
        /**
         * Decide what retiring `doc` would do, from its state now. Never looks at
         * titles, projects or dates. Returns
         *   { outcome: 'not_waiting', reasons }   already out of the queue
         *   { outcome: 'left_waiting', reasons }  stays, every reason listed
         *   { outcome: 'retirable', row }         may move to Reference
         */
        retirementCheck(doc) {
            const position = this.queuePosition(doc);
            if (!position.waiting) return { outcome: 'not_waiting', reasons: position.reasons, bucket: position.bucket };
            const { row, bucket } = position;
            const reasons = [];
            if (row.replacement_id) {
                const task = row.replacement_task_id ? ` (task ${row.replacement_task_id})` : '';
                const facts = { replacement_id: row.replacement_id, replacement_state: row.replacement_state, task_id: row.replacement_task_id || null };
                // A failed or cancelled attempt whose bytes are current governs the document until a recovery delivers (contract §12.5).
                reasons.push(['failed', 'cancelled'].includes(row.replacement_state)
                    ? reason('replacement_failed', `Its current version came from replacement work that ${row.replacement_state === 'failed' ? 'failed' : 'was cancelled'}${task}; it stays in In progress until a recovery delivers a new version`, facts)
                    : reason('replacement_in_progress', `Replacement work on it is ${row.replacement_state}${task}; it stays until that work is finished`, facts));
            }
            const outgoing = this.getOutgoing(doc.id);
            if (outgoing && UNSENT_OUTGOING.has(outgoing.status)) {
                reasons.push(reason('outgoing_unsent', `It has an outgoing message that is not sent (${outgoing.status})`, { outgoing_status: outgoing.status }));
            }
            const drafts = this.listUnsubmittedDrafts(doc.id);
            if (drafts.length) {
                const comments = drafts.reduce((n, d) => n + d.comment_count, 0);
                const answers = drafts.reduce((n, d) => n + d.answer_count, 0);
                const summaries = drafts.filter(d => String(d.review.summary || '').trim()).length;
                const held = [
                    comments && `${comments} comment${comments === 1 ? '' : 's'}`,
                    answers && `${answers} decision answer${answers === 1 ? '' : 's'}`,
                    summaries && (summaries === 1 ? 'a summary' : `${summaries} summaries`),
                ].filter(Boolean).join(', ');
                reasons.push(reason('draft_comments', `It has review work not yet submitted (${held} in ${drafts.length} draft${drafts.length === 1 ? '' : 's'}); none of it is ever discarded`,
                    { review_ids: drafts.map(d => d.review.id), comment_count: comments, answer_count: answers }));
            }
            const waiting = this.getBlockingTasks(doc.id);
            if (waiting.length) {
                reasons.push(reason('waiting_tasks', `${waiting.length === 1 ? 'A task is' : `${waiting.length} tasks are`} waiting on it: ${waiting.map(t => t.title || t.id).join('; ')}`,
                    { task_ids: waiting.map(t => t.id) }));
            }
            if (row.agent_review_ready) {
                reasons.push(reason('agent_review_waiting', "An agent's review of this version is waiting for your choices"));
            }
            return reasons.length ? { outcome: 'left_waiting', reasons, bucket } : { outcome: 'retirable', row, bucket };
        },

        // ── Retirement records (the retired document's side) ──────────────────
        getRetirement(id) { return retirementOut(db.prepare('SELECT * FROM review_document_retirements WHERE id = ?').get(id)); },
        findOpenRetirement(documentId) {
            return retirementOut(db.prepare('SELECT * FROM review_document_retirements WHERE document_id = ? AND reopened_at IS NULL').get(documentId));
        },
        /** Every retirement of a document, newest first, reopened ones included. */
        listRetirements(documentId) {
            return db.prepare('SELECT * FROM review_document_retirements WHERE document_id = ? ORDER BY retired_at DESC, rowid DESC').all(documentId).map(retirementOut);
        },
        /** Documents closed by hand (metadata.review_closed, 2026-11-18/19) that named this document as their replacement. */
        listManualClosesReplacedBy(documentId) {
            return db.prepare("SELECT id FROM review_documents WHERE json_extract(metadata, '$.review_closed.superseded_by') = ? ORDER BY created_at ASC, id ASC")
                .all(documentId).map(row => this.getDocument(row.id));
        },
        /**
         * Move `target` out of its review bucket into Reference on behalf of the
         * name `supersession`, after retirementCheck said it may. Clears only
         * `requires_review`; decisions, drafts, waiting tasks and the intended
         * action are left as they are, and no decision row is written. Run
         * inside the caller's transaction, which re-read the target.
         */
        retireDocument({ target, successor, supersession, trigger, bucket }) {
            return db.transaction(() => {
                const retirement = recordRetirement(this, { target, bucket, trigger, successor, supersession });
                db.prepare(`UPDATE review_document_supersessions SET outcome = 'retired', reasons = '[]', candidate_ids = '[]', target_document_id = ?, retirement_id = ?,
                    updated_at = ?, evaluated_at = ? WHERE id = ?`).run(target.id, retirement.id, retirement.retired_at, retirement.retired_at, supersession.id);
                return retirement;
            }).immediate();
        },
        /** Apply a verified event once, including across explicit reopening. Re-read every guard under the write lock. */
        retireOnGround({ target, ground }) {
            if (!target?.id || !citedGround(ground)) return null;
            return db.transaction(() => {
                const doc = this.getDocument(target.id);
                if (!doc) return null;
                const prior = db.prepare(`SELECT 1 FROM review_document_retirements
                    WHERE document_id = ? AND trigger = ? AND ground IS NOT NULL AND (${GROUND_CITATION_SQL}) = ?`)
                    .get(doc.id, ground.type, ground[GROUND_CITATIONS[ground.type]]);
                if (prior) return null;
                const check = this.retirementCheck(doc);
                if (check.outcome !== 'retirable') return null;
                return recordRetirement(this, { target: doc, bucket: check.bucket, trigger: ground.type, ground });
            }).immediate();
        },
        // ── Robert's instruction (§13.10, task fadcf940) ───────────────────────
        /** Whether exactly one document's id starts with `prefix` (lower-case hexadecimal and hyphens). */
        idPrefixIsUnique(prefix) {
            if (typeof prefix !== 'string' || !/^[0-9a-f-]+$/.test(prefix)) return false;
            return db.prepare('SELECT COUNT(*) AS n FROM review_documents WHERE substr(id, 1, ?) = ?').get(prefix.length, prefix).n === 1;
        },
        /** How Robert's saved message names `doc` ('link', 'id', 'id_prefix' or 'path'), or null when it does not. */
        instructionNaming(text, doc) {
            return instructionNaming(text, doc, prefix => this.idPrefixIsUnique(prefix));
        },
        /**
         * What is still attached to `doc` when Robert tells Praxis to retire it: every §13.4 reason and an intended
         * send, publish or implement (`pending_action`). Each says what retiring would leave of it (`after`) and
         * whether he can confirm it (CONFIRMABLE_ATTACHMENTS). Not waiting: `waiting: false` with the reasons.
         */
        instructionAttachments(doc) {
            const check = this.retirementCheck(doc);
            if (check.outcome === 'not_waiting') return { waiting: false, bucket: check.bucket, reasons: check.reasons, attached: [] };
            const attached = check.outcome === 'left_waiting' ? [...check.reasons] : [];
            const action = doc.intended_action || 'none';
            if (PENDING_ACTIONS.has(action)) {
                attached.unshift(reason('pending_action', `Its intended action is ${action}, which your approval would allow`, { intended_action: action }));
            }
            const after = {
                pending_action: 'Retiring records no approval, so it is not carried out.',
                outgoing_unsent: 'Retiring cancels nothing: the message stays as it is.',
                draft_comments: 'Your draft stays as it is.',
                waiting_tasks: 'They keep waiting on it.',
                replacement_in_progress: 'Retiring cannot take it out of In progress while that work is open.',
                replacement_failed: 'Retiring cannot take it out of In progress until a recovery delivers.',
                agent_review_waiting: 'It stays in Needs your review until you make those choices, whatever retiring does.',
            };
            return {
                waiting: true, bucket: check.bucket,
                attached: attached.map(item => ({ ...item, after: after[item.code] || null, confirmable: CONFIRMABLE_ATTACHMENTS.has(item.code) })),
            };
        },
        /**
         * Record that Robert is being asked about what is still attached (each item confirmable), so a later reply of
         * his can confirm exactly that. An informational activity entry, like a retirement's; nothing else changes.
         */
        recordRetirementQuestion({ doc, message_ref, revision_id, attached }) {
            const ts = now();
            const codes = attached.map(item => item.code);
            recordActivityEvent(db, {
                event_type: 'document_retirement_asked', source: 'nexus:documents',
                title: `Asked before moving “${doc.title}” to Reference: ${codes.map(code => code.replace(/_/g, ' ')).join(', ')} still attached`.replace(/\s+/g, ' '),
                message: `${attached.map(item => `- ${item.message}. ${item.after || ''}`.trim()).join('\n')}\n\n[Review document](/documents/${encodeURIComponent(doc.id)})`,
                task_id: doc.task_id || null, created_at: ts, requires_action: false,
                metadata: { document_id: doc.id, message_ref, revision_id, codes },
            });
            return { message_ref, revision_id, codes, asked_at: ts };
        },
        /** The newest question recorded for this document and this instruction of his, or null. */
        latestRetirementQuestion(documentId, messageRef) {
            const row = db.prepare(`SELECT created_at, metadata FROM ag_events WHERE event_type = 'document_retirement_asked'
                AND json_extract(metadata, '$.document_id') = ? AND json_extract(metadata, '$.message_ref') = ? ORDER BY id DESC LIMIT 1`)
                .get(documentId, messageRef);
            if (!row) return null;
            const metadata = parseJson(row.metadata, {});
            return {
                message_ref: messageRef, revision_id: typeof metadata.revision_id === 'string' ? metadata.revision_id : null,
                codes: Array.isArray(metadata.codes) ? metadata.codes : [], asked_at: row.created_at,
            };
        },
        /**
         * Retire `target` on Robert's instruction once the route has verified his message (and his confirmation).
         * Every guard is re-read under the write lock: null when the document moved to another version, is no
         * longer waiting, has something attached that is not confirmable or not confirmed, or this instruction
         * already retired it once (his request-review put it back, and only a new instruction retires it again).
         */
        retireOnInstruction({ target, ground }) {
            if (!target?.id || ground?.type !== 'operator_instruction' || !citedGround(ground)) return null;
            return db.transaction(() => {
                const doc = this.getDocument(target.id);
                if (!doc || doc.current_revision_id !== ground.revision_id) return null;
                const prior = db.prepare(`SELECT 1 FROM review_document_retirements WHERE document_id = ? AND trigger = 'operator_instruction'
                    AND ground IS NOT NULL AND json_extract(ground, '$.message_ref') = ?`).get(doc.id, ground.message_ref);
                if (prior) return null;
                const state = this.instructionAttachments(doc);
                if (!state.waiting) return null;
                const confirmed = new Set(ground.confirmed?.codes || []);
                if (state.attached.some(item => !item.confirmable || !confirmed.has(item.code))) return null;
                return recordRetirement(this, { target: doc, bucket: state.bucket, trigger: 'operator_instruction', ground });
            }).immediate();
        },
        /**
         * Record that a retired document is back in the queue: Robert's request-review (`request_review`), or a
         * registration of new bytes for review (`registration`). The retirement record itself stays. Returns it, or
         * null when none was in force.
         */
        reopenRetirement(documentId, actorId, via = 'request_review') {
            const open = this.findOpenRetirement(documentId);
            if (!open) return null;
            const ts = now();
            db.prepare('UPDATE review_document_retirements SET reopened_at = ?, reopened_by = ?, reopened_via = ?, updated_at = ? WHERE id = ?')
                .run(ts, actorId || 'unknown', via, ts, open.id);
            return this.getRetirement(open.id);
        },
    };
}

module.exports = { initializeDocumentRetirements, createDocumentRetirementStore, NAME_FIELDS, SUPERSESSION_OUTCOMES, retirementGroundReason, timeOf };
