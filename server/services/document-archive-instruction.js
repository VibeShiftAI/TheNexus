/**
 * Robert's instruction to archive or restore a document record, cited by his
 * saved Nexus chat message (task 472b1785, contract
 * docs/contracts/document-review-deliverables.md §16).
 *
 * The Praxis tool route archives a record only on Robert's own word. A caller
 * cites it as `{ message_ref, quote }`: the saved message
 * (nexus://conversation/<id>/message/<id>) and the words in it that ask for
 * the action. Nexus reads the message itself and holds the instruction only
 * when all of this is true:
 *
 *   1. The message exists, in the conversation the reference names, and it is
 *      Robert's own (role user).
 *   2. The quote is in his own words: verbatim (whitespace aside) in a note he
 *      wrote, never in the `> opening` line or reference a reply-notes bundle
 *      copies from the Praxis message (dashboard/src/lib/chat-reply-notes.ts,
 *      formatReplyNotes).
 *   3. The quote asks for the action: it says archive (or restore, unarchive,
 *      bring back, put back), not negated earlier in its sentence, and not a
 *      question unless it is a request ("can you ... ?").
 *   4. Nexus can tell which Praxis message his words answer, from the saved
 *      text alone: the reference above his note, when the note is one of a
 *      bundle's (an assistant message of the same conversation, sent no later
 *      than his), or else the conversational message just before his.
 *   5. The record is named by its full id. For an archive, it is named in a
 *      sentence of his note, or of the message he answered, that is about
 *      archiving or duplication and does not also name the record that
 *      stands; and the record that stands is named in one of the two. A
 *      message that names both records in each such sentence does not say
 *      which to archive, so it is refused rather than guessed. For a restore,
 *      the record is named in either.
 *   6. A restore instruction is newer than the archive it undoes.
 *
 * Every refusal names the check that failed. Nothing here writes.
 */
const { parseMessageRef } = require('./document-review-grounds');
const { isActivityOnlyChatMessage } = require('../../db/chat-message-policy');

const INSTRUCTION_FIELDS = new Set(['message_ref', 'quote']);
const ACTION_WORDS = {
    archive: /\barchiv(?:e|ed|ing)\b/gi,
    restore: /\b(?:restore|restored|restoring|unarchive|unarchived|un-archive|bring\s+(?:it\s+|them\s+)?back|put\s+(?:it\s+|them\s+)?back)\b/gi,
};
/** A sentence about archiving or a duplicate record, where a Praxis message or Robert's note names the record to archive. */
const ARCHIVE_TOPIC = /archiv|duplicat|\bcop(?:y|ies)\b|second record|redundant|obsolete|superseded/i;
/** Words that turn an instruction around when they come before the action in its sentence. */
const NEGATION = /\b(?:no|not|never|nor|don['’]?t|do\s+not|doesn['’]?t|shouldn['’]?t|won['’]?t|can['’]?t|cannot|stop|cancel|without|hold\s+off|wait|instead\s+of|rather\s+than)\b/i;
/** A question that is still a request: "can you archive it?". */
const REQUEST_QUESTION = /^(?:please\s+)?(?:can|could|would|will)\s+you\b/i;
const HEADER = /^Praxis · \S+$/;

function deny(status, code, error) {
    return { ok: false, status, code, error };
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The instruction a caller cites: exactly { message_ref, quote }. `quoteLimit` is the caller's limit on the quote's
 * length. Returns { ok: true, value } with the reference in its canonical encoding, or { ok: false, error }.
 */
function parseInstruction(value, { quoteLimit }) {
    if (!isPlainObject(value)) return { ok: false, error: 'instruction must be an object { message_ref, quote } citing Robert’s saved chat message' };
    const extra = Object.keys(value).filter(key => !INSTRUCTION_FIELDS.has(key));
    if (extra.length) return { ok: false, error: `Unknown instruction field(s): ${extra.join(', ')}` };
    const ref = parseMessageRef(value.message_ref);
    if (!ref) return { ok: false, error: 'instruction.message_ref must be a saved Nexus chat message, nexus://conversation/<id>/message/<id>' };
    if (typeof value.quote !== 'string' || !value.quote.trim()) return { ok: false, error: 'instruction.quote must be the words of Robert’s message that ask for it' };
    if (value.quote.length > quoteLimit) return { ok: false, error: `instruction.quote must be at most ${quoteLimit} characters` };
    return { ok: true, value: { message_ref: messageRef(ref.conversation_id, ref.message_id), conversation_id: ref.conversation_id, message_id: ref.message_id, quote: value.quote.trim() } };
}

function messageRef(conversationId, messageId) {
    return `nexus://conversation/${encodeURIComponent(conversationId)}/message/${encodeURIComponent(messageId)}`;
}

/** Message reader over the Nexus facade (db/index.js). */
function facadeReader(db) {
    return {
        getMessage: id => db.getChatMessageById(id),
        async previousConversational(row) {
            const [previous] = await db.getChatMessages(row.conversation_id, {
                limit: 1, before: row.created_at, beforeRowid: row.rowid, conversationalOnly: true,
            });
            return previous || null;
        },
    };
}

/** The same reader over a plain better-sqlite3 connection, for a script; it applies the facade's conversational filter in code. */
function sqliteReader(raw) {
    return {
        getMessage: id => raw.prepare('SELECT rowid, * FROM chat_messages WHERE id = ?').get(id) || null,
        previousConversational(row) {
            const rows = raw.prepare(`SELECT rowid, * FROM chat_messages WHERE conversation_id = ? AND role IN ('user', 'assistant')
                AND (created_at < ? OR (created_at = ? AND rowid < ?)) ORDER BY created_at DESC, rowid DESC`)
                .iterate(row.conversation_id, row.created_at, row.created_at, row.rowid);
            for (const earlier of rows) {
                if (!isActivityOnlyChatMessage(earlier)) return earlier;
            }
            return null;
        },
    };
}

/** Milliseconds for an ISO time or SQLite's 'YYYY-MM-DD HH:MM:SS' (UTC); NaN when neither. */
function timeOf(value) {
    if (typeof value !== 'string') return NaN;
    const sqlite = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/.exec(value);
    return Date.parse(sqlite ? `${sqlite[1]}T${sqlite[2]}Z` : value);
}

/**
 * The parts of a saved user message: the notes Robert wrote, each with the reference to the Praxis message it
 * answers (null for the reply to the latest message, or a plain message), and the copied header lines that are not
 * his words.
 */
function splitBundle(content) {
    const lines = String(content).split(/\r?\n/);
    const headerAt = i => HEADER.test(lines[i]) && lines[i + 1]?.startsWith('> ') && parseMessageRef(lines[i + 2] || '');
    const starts = [];
    for (let i = 0; i < lines.length; i++) {
        if (headerAt(i)) { starts.push(i); i += 2; }
    }
    if (!starts.length) return [{ kind: 'message', ref: null, body: String(content) }];
    const sections = [];
    for (let s = 0; s < starts.length; s++) {
        const from = starts[s];
        const to = s + 1 < starts.length ? starts[s + 1] : lines.length;
        let bodyLines = lines.slice(from + 3, to);
        let reply = null;
        if (s === starts.length - 1) {
            // formatReplyNotes appends the reply to the latest message last, after a blank line.
            const at = bodyLines.findIndex((line, i) => line === 'Reply to the latest Praxis message' && (i === 0 || bodyLines[i - 1] === '') && bodyLines[i + 1] === '');
            if (at >= 0) { reply = bodyLines.slice(at + 2).join('\n'); bodyLines = bodyLines.slice(0, at); }
        }
        sections.push({ kind: 'note', ref: parseMessageRef(lines[from + 2]), body: bodyLines.join('\n') });
        if (reply !== null) sections.push({ kind: 'reply', ref: null, body: reply });
    }
    if (starts[0] > 0) sections.unshift({ kind: 'message', ref: null, body: lines.slice(0, starts[0]).join('\n') });
    return sections;
}

const collapse = text => String(text).replace(/\s+/g, ' ').trim();

/** Sentences of a text: split after . ! ? followed by space, and at line breaks. */
function sentences(text) {
    return String(text).split(/\n+|(?<=[.!?])\s+/).map(s => s.trim()).filter(Boolean);
}

function namesId(text, id) {
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![0-9A-Za-z-])${escaped}(?![0-9A-Za-z-])`, 'i').test(text);
}

/**
 * Whether the quote, found in `body`, asks for `action`: the action word is inside the quoted words, no negation
 * comes before it in its sentence, and the sentence is not a question (unless it asks "can you ...").
 * Returns null when it does, or the reason it does not.
 *
 * Unlike sentences(), a line break does not end a sentence here: "No\narchive it" and "archive it\nor is that
 * wrong?" are read as one sentence each and refused. That only ever refuses more, never accepts more, which is the
 * side to err on for an action taken on Robert's word.
 */
function quoteAsks(body, quote, action) {
    const text = collapse(body);
    const words = collapse(quote);
    let from = text.indexOf(words);
    let firstReason = null;
    while (from >= 0) {
        const to = from + words.length;
        const pattern = new RegExp(ACTION_WORDS[action].source, 'gi');
        let match;
        let found = false;
        while ((match = pattern.exec(text))) {
            if (match.index < from || match.index + match[0].length > to) continue;
            found = true;
            const start = Math.max(text.lastIndexOf('. ', match.index), text.lastIndexOf('! ', match.index), text.lastIndexOf('? ', match.index));
            const sentenceStart = start < 0 ? 0 : start + 2;
            const ends = ['. ', '! ', '? '].map(sep => text.indexOf(sep, match.index)).filter(i => i >= 0);
            const sentenceEnd = ends.length ? Math.min(...ends) + 1 : text.length;
            const sentence = text.slice(sentenceStart, sentenceEnd);
            const before = text.slice(sentenceStart, match.index);
            if (NEGATION.test(before)) { firstReason ||= `The quoted words do not ask for it: “${sentence}” says no before ${match[0]}`; continue; }
            if (sentence.trim().endsWith('?') && !REQUEST_QUESTION.test(sentence.trim())) { firstReason ||= `The quoted words ask a question, not for it: “${sentence}”`; continue; }
            return null;
        }
        if (!found) firstReason ||= `The quoted words do not say ${action === 'archive' ? 'archive' : 'restore (or unarchive, bring back, put back)'}`;
        from = text.indexOf(words, from + 1);
    }
    return firstReason || 'The quoted words are not in Robert’s own notes in that message';
}

/**
 * Verify Robert's cited instruction for `action` ('archive' or 'restore') on `documentId`. For an archive,
 * `standingId` is the record named to stand in its place; for a restore, `archivedAt` is when the archive it undoes
 * was recorded. `reader` is facadeReader or sqliteReader. Returns { ok: true, evidence } or { ok: false, status,
 * code, error }.
 */
async function verifyInstruction({ reader, instruction, action, documentId, standingId = null, archivedAt = null }) {
    if (!ACTION_WORDS[action]) throw new Error(`unknown instruction action ${action}`);
    let row;
    try {
        row = await reader.getMessage(instruction.message_id);
    } catch (err) {
        return deny(503, 'instruction_unreadable', `The cited message could not be read: ${err.message}`);
    }
    if (!row) return deny(403, 'message_not_found', `No saved Nexus chat message has the reference ${instruction.message_ref}`);
    if (row.conversation_id !== instruction.conversation_id) return deny(403, 'message_other_conversation', `Message ${instruction.message_id} belongs to another conversation`);
    if (row.role !== 'user') return deny(403, 'not_robert', `Message ${instruction.message_id} is not Robert’s own message (its role is ${row.role})`);
    const heldAt = timeOf(row.created_at);
    if (Number.isNaN(heldAt)) return deny(403, 'message_undated', `Message ${instruction.message_id} has no recorded time`);
    // Strictly later. Chat messages saved as SQLite 'YYYY-MM-DD HH:MM:SS' carry whole seconds, so a restore message sent
    // within the same second as the archive is refused (fails closed); he can send it again.
    if (action === 'restore' && archivedAt && !(heldAt > timeOf(archivedAt))) {
        return deny(403, 'instruction_before_archive', `Message ${instruction.message_id} was sent before the record was archived (${archivedAt}), so it cannot ask to undo that archive`);
    }

    const words = collapse(instruction.quote);
    const sections = splitBundle(row.content || '').filter(section => collapse(section.body).includes(words));
    if (!sections.length) {
        const copied = collapse(row.content || '').includes(words);
        return deny(403, 'quote_not_found', copied
            ? 'The quoted words are only in the lines a reply bundle copies from the Praxis message, not in Robert’s own notes'
            : `The quoted words are not in message ${instruction.message_id}`);
    }
    let lastRefusal = null;
    for (const section of sections) {
        const notAsked = quoteAsks(section.body, instruction.quote, action);
        if (notAsked) { lastRefusal = deny(403, 'quote_not_an_instruction', notAsked); continue; }

        // Which Praxis message his words answer, from the saved text alone.
        let answered = null;
        let via;
        if (section.ref) {
            via = 'reply_note';
            if (section.ref.conversation_id === row.conversation_id) {
                const target = await reader.getMessage(section.ref.message_id);
                if (target && target.conversation_id === row.conversation_id && target.role === 'assistant' && timeOf(target.created_at) <= heldAt) answered = target;
            }
        } else {
            via = 'previous_message';
            const previous = await reader.previousConversational(row);
            if (previous?.role === 'assistant') answered = previous;
        }
        if (!answered) {
            lastRefusal = deny(403, 'answered_message_not_found', section.ref
                ? `The note is under ${section.ref.ref}, which is not an earlier Praxis message of this conversation`
                : 'Nexus cannot tell which Praxis message these words answer: the message before Robert’s is not one of Praxis’s');
            continue;
        }

        const sources = [['note', section.body], ['answered_message', answered.content || '']];
        let recordIn = null;
        let standingIn = null;
        if (action === 'archive') {
            let both = false;
            for (const [where, text] of sources) {
                for (const sentence of sentences(text)) {
                    if (!namesId(sentence, documentId) || !ARCHIVE_TOPIC.test(sentence)) continue;
                    if (namesId(sentence, standingId)) { both = true; continue; }
                    recordIn ||= where;
                }
            }
            if (!recordIn) {
                lastRefusal = deny(403, both ? 'names_both_records' : 'record_not_named', both
                    ? `The instruction names ${documentId} and ${standingId} in the same sentence, so it does not say which one to archive`
                    : `Neither Robert’s note nor the message it answers names ${documentId} as the record to archive`);
                continue;
            }
            standingIn = sources.find(([, text]) => namesId(text, standingId))?.[0] || null;
            if (!standingIn) {
                lastRefusal = deny(403, 'standing_not_named', `Neither Robert’s note nor the message it answers names ${standingId} as the record that stands in its place`);
                continue;
            }
        } else {
            recordIn = sources.find(([, text]) => namesId(text, documentId))?.[0] || null;
            if (!recordIn) {
                lastRefusal = deny(403, 'record_not_named', `Neither Robert’s note nor the message it answers names ${documentId} as the record to restore`);
                continue;
            }
        }
        return {
            ok: true,
            evidence: {
                action,
                message_ref: instruction.message_ref,
                conversation_id: row.conversation_id,
                message_id: row.id,
                message_created_at: row.created_at,
                quote: instruction.quote,
                section: section.kind,
                answers: { message_ref: messageRef(answered.conversation_id, answered.id), via, role: answered.role, created_at: answered.created_at },
                record_named_in: recordIn,
                ...(action === 'archive' ? { standing_named_in: standingIn } : {}),
            },
        };
    }
    return lastRefusal;
}

module.exports = { parseInstruction, verifyInstruction, facadeReader, sqliteReader, splitBundle, timeOf };
