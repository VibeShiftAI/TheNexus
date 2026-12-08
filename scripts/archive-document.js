#!/usr/bin/env node
/**
 * Archive one document record on Robert's cited instruction, straight against a Nexus database (task 472b1785,
 * contract docs/contracts/document-review-deliverables.md §16).
 *
 * For a record that must be archived before the API that archives records is live (it lands with this script).
 * It runs the same code the Praxis tool route runs: the instruction is read from the database and verified
 * (server/services/document-archive-instruction.js), the guards are checked and the archive is recorded in one
 * transaction (db/document-archives.js). Nothing is deleted, and the record can be restored.
 *
 *   node scripts/archive-document.js --db <nexus.db> --document <id> --standing <id> \
 *        --message-ref <nexus://conversation/<id>/message/<id>> --quote <his words> [--reason <text>] [--task <id>] [--execute]
 *
 * Without --execute it opens the database read-only and reports whether the instruction holds and whether anything
 * would refuse the archive; it writes nothing. With --execute it adds the archive table if it is missing (additive,
 * the same CREATE ... IF NOT EXISTS the server runs at start) and records the archive. Either way it prints one JSON
 * object: the instruction evidence, the refusal reasons or the archive, the rows the record keeps, and every archive
 * in force in the database.
 *
 * Exit codes: 0 done (or would be done), 2 usage, 3 the instruction does not hold, 4 the archive is refused.
 * Take a backup first (sqlite3 <db> ".backup <file>").
 */
const fs = require('fs');
const Database = require('better-sqlite3');
const { initializeDocumentArchives } = require('../db/document-archives');
const { createDocumentReviewStore } = require('../db/document-reviews');
const { parseInstruction, verifyInstruction, sqliteReader } = require('../server/services/document-archive-instruction');

const EXIT = { usage: 2, instruction: 3, refused: 4 };
/** The quote and reason limits the API applies (LIMITS.selection and LIMITS.purpose in server/routes/documents.js). */
const QUOTE_LIMIT = 2000;
const REASON_LIMIT = 500;

function usage(problem) {
    console.error(`archive-document: ${problem}`);
    console.error('usage: node scripts/archive-document.js --db <nexus.db> --document <id> --standing <id> --message-ref <ref> --quote <text> [--reason <text>] [--task <id>] [--execute]');
    process.exit(EXIT.usage);
}

function parseArgs(argv) {
    const args = { execute: false };
    const names = { '--db': 'db', '--document': 'document', '--standing': 'standing', '--message-ref': 'messageRef', '--quote': 'quote', '--reason': 'reason', '--task': 'task' };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--execute') { args.execute = true; continue; }
        const name = names[argv[i]];
        if (!name) usage(`unknown argument ${argv[i]}`);
        if (argv[i + 1] === undefined) usage(`${argv[i]} needs a value`);
        args[name] = argv[++i];
    }
    for (const required of ['db', 'document', 'standing', 'messageRef', 'quote']) {
        if (!args[required]) usage(`--${required.replace(/[A-Z]/g, ch => `-${ch.toLowerCase()}`)} is required`);
    }
    if (args.reason && args.reason.length > REASON_LIMIT) usage(`--reason must be at most ${REASON_LIMIT} characters`);
    return args;
}

/** The rows a record keeps: archiving deletes none of them. */
function keptRows(db, id) {
    const count = (sql) => db.prepare(sql).get(id).n;
    return {
        document: count('SELECT COUNT(*) AS n FROM review_documents WHERE id = ?'),
        revisions: count('SELECT COUNT(*) AS n FROM review_document_revisions WHERE document_id = ?'),
        registrations: count('SELECT COUNT(*) AS n FROM review_document_registrations WHERE document_id = ?'),
        reviews: count('SELECT COUNT(*) AS n FROM document_reviews WHERE document_id = ?'),
        comments: count('SELECT COUNT(*) AS n FROM document_review_comments c JOIN document_reviews r ON r.id = c.review_id WHERE r.document_id = ?'),
        decisions: count('SELECT COUNT(*) AS n FROM review_document_decisions WHERE document_id = ?'),
    };
}

const hasTable = (db, name) => Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name));

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (!fs.existsSync(args.db)) usage(`no database at ${args.db}`);
    const instruction = parseInstruction({ message_ref: args.messageRef, quote: args.quote }, { quoteLimit: QUOTE_LIMIT });
    if (!instruction.ok) usage(instruction.error);

    // Waits for a busy database as long as the Nexus API's own connection does (db/index.js): better-sqlite3's default.
    const db = new Database(args.db, args.execute ? { fileMustExist: true } : { readonly: true, fileMustExist: true });
    if (!hasTable(db, 'review_documents') || !hasTable(db, 'chat_messages')) usage(`${args.db} is not a Nexus database (no review_documents or chat_messages table)`);
    if (args.execute) {
        db.pragma('foreign_keys = ON');
        initializeDocumentArchives(db);
    }
    const archiveTable = hasTable(db, 'review_document_archives');
    const store = createDocumentReviewStore(db);
    const target = store.getDocument(args.document);
    if (!target) usage(`no document has the id ${args.document}`);
    if (!store.getDocument(args.standing)) usage(`no document has the id ${args.standing}`);
    const out = { mode: args.execute ? 'execute' : 'preview', document_id: target.id, title: target.title, standing_document_id: args.standing };

    const verified = await verifyInstruction({
        reader: sqliteReader(db), instruction: instruction.value, action: 'archive', documentId: target.id, standingId: args.standing,
    });
    if (!verified.ok) {
        console.log(JSON.stringify({ ...out, instruction: { ok: false, code: verified.code, error: verified.error } }, null, 2));
        process.exit(EXIT.instruction);
    }
    out.instruction = verified.evidence;
    out.kept_rows_before = keptRows(db, target.id);

    if (!args.execute) {
        // A read-only preview cannot add the archive table; without it nothing is archived yet and nothing stands for one.
        out.check = archiveTable ? store.archiveCheck(target) : { note: 'no archive table yet; the guards that need it are checked by --execute (run it on a sqlite3 .backup copy to see the effect)' };
        console.log(JSON.stringify(out, null, 2));
        process.exit(out.check.ok === false ? EXIT.refused : 0);
    }
    try {
        const { archive, duplicate } = store.archiveDocument({
            targetId: target.id, standingId: args.standing, instruction: verified.evidence, reason: args.reason || null,
            taskId: args.task || null, actorId: `archive-document${args.task ? `:${args.task}` : ''}`, authority: 'nexus_script',
        });
        out.archive = archive;
        out.duplicate = duplicate;
    } catch (err) {
        if (!err.status) throw err;
        console.log(JSON.stringify({ ...out, refused: { status: err.status, code: err.code, error: err.message, reasons: err.reasons || [] } }, null, 2));
        process.exit(EXIT.refused);
    }
    out.kept_rows_after = keptRows(db, target.id);
    out.archives_in_force = db.prepare('SELECT document_id, standing_document_id, message_ref, archived_at FROM review_document_archives WHERE restored_at IS NULL ORDER BY archived_at').all();
    console.log(JSON.stringify(out, null, 2));
    db.close();
}

main().catch(err => {
    console.error(`archive-document: ${err.stack || err.message}`);
    process.exit(1);
});
