import type { Message } from "@/components/cortex-provider";
import { acceptedChatReply } from "./chat-activity";
import { confirmNoteReply } from "./chat-draft";

export function createClientMessageId(): string {
    return globalThis.crypto?.randomUUID?.() ?? `local-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

interface ReplyNote {
    messageId: string;
    timestamp: string;
    opening: string;
    text: string;
    revision: string;
}

interface Bundle {
    id: string;
    notes: ReplyNote[];
    reply: string;
}

interface Draft {
    notes: ReplyNote[];
    pending: Bundle | null;
    rejected?: boolean;
}

type SendBundle = (bundle: Bundle, retry: boolean, includeAttachments: boolean) => Promise<boolean>;
const storagePrefix = "nexus:chat-reply-notes:";

function validNotes(notes: ReplyNote[]): boolean {
    return Array.isArray(notes) && notes.every(note =>
        note && [note.messageId, note.timestamp, note.opening, note.text, note.revision].every(field => typeof field === "string"));
}

function readDraft(raw: string | null): Draft | null {
    if (!raw) return null;
    let value;
    try { value = JSON.parse(raw); } catch { return null; }
    if (!value || !validNotes(value.notes)) return null;
    // In the original session draft, the presence of reply (even "") meant
    // this exact ID and payload had already been submitted.
    const pending = value.pending ?? (typeof value.reply === "string" ? value : null);
    if (pending && (typeof pending.id !== "string" || typeof pending.reply !== "string"
        || !validNotes(pending.notes) || (!pending.notes.length && !pending.reply))) return null;
    return { notes: value.notes, pending, rejected: value.rejected === true };
}

export function createReplyNoteStore(conversationId: string) {
    const key = storagePrefix + conversationId;
    let current: Draft | null = null;
    let lastRead: string | null = null;
    const listeners = new Set<() => void>();
    let sending: Bundle | null = null;
    let sendingConfirmed = false;
    const notify = () => listeners.forEach(listener => listener());

    function refresh() {
        try {
            const raw = window.localStorage.getItem(key);
            if (raw !== lastRead) {
                current = readDraft(raw);
                lastRead = raw;
            }
        } catch { /* Use the mounted copy if storage is unavailable. */ }
    }

    function persist(draft: Draft | null) {
        current = draft;
        const raw = draft && JSON.stringify(draft);
        const write = (storage: Storage) => {
            if (raw) storage.setItem(key, raw);
            else storage.removeItem(key);
        };
        try {
            write(window.localStorage);
            lastRead = raw;
        } catch {
            try {
                write(window.sessionStorage);
                window.localStorage.removeItem(key);
                lastRead = null;
            } catch { /* The mounted copy remains editable. */ }
            notify();
            return;
        }
        try { window.sessionStorage.removeItem(key); } catch { /* The durable write succeeded. */ }
        notify();
    }

    refresh();
    if (!current) {
        try {
            const legacy = readDraft(window.sessionStorage.getItem(key));
            if (legacy) persist(legacy);
        } catch { /* No readable legacy draft. */ }
    }

    function accept(id: string) {
        refresh();
        const pending = current?.pending;
        if (pending?.id === id || sending?.id === id) confirmNoteReply(id);
        if (sending?.id === id) sendingConfirmed = true;
        if (!current || pending?.id !== id) return;
        const sent = new Set(pending.notes.map(note => note.revision));
        const notes = current.notes.filter(note => !sent.has(note.revision));
        persist(notes.length ? { notes, pending: null } : null);
    }

    function onStorage(event: StorageEvent) {
        if (event.key === key || event.key === null) { refresh(); notify(); }
    }

    function reject(id: string) {
        refresh();
        if (current?.pending?.id === id && !current.rejected) persist({ ...current, rejected: true });
    }

    function begin(reply: string, freshNotes?: ReplyNote[]) {
        refresh();
        if (sending) return null;
        const notes = freshNotes ?? current?.notes;
        const retry = !freshNotes && current?.pending;
        if (!notes || (!retry && !notes.length && !reply)) return null;
        sending = retry || { id: createClientMessageId(), notes, reply };
        sendingConfirmed = false;
        if (retry) notify();
        else persist({ notes: current?.notes ?? [], pending: sending });
        return sending;
    }

    function finish(submitted: Bundle, accepted: boolean) {
        if (accepted) accept(submitted.id);
        const confirmed = accepted || (sending?.id === submitted.id && sendingConfirmed);
        if (sending?.id === submitted.id) sending = null;
        notify();
        return confirmed;
    }

    async function sendRequestedNotes(reply: string, send: SendBundle) {
        refresh();
        if (sending || !current) return false;
        const requested = current.notes;
        const pending = current.pending;
        const sent = new Set(pending?.notes.map(note => note.revision));
        const additions = requested.filter(note => !sent.has(note.revision));
        const newReply = pending?.reply === reply ? "" : reply;
        // With no overlap, the click asks only for independent, unsent work.
        // Otherwise settle the original ID before issuing a fresh one.
        const overlaps = requested.some(note => sent.has(note.revision)) || (!!reply && reply === pending?.reply);
        const requestedRevisions = new Set(requested.map(note => note.revision));
        const revisedRejection = current.rejected && pending && (reply !== pending.reply || additions.length > 0
            || pending.notes.some(note => !requestedRevisions.has(note.revision)));
        const retry = !!pending && overlaps && !revisedRejection;
        const first = begin(reply, retry ? undefined : requested);
        if (!first) return false;
        const followUp = retry && (additions.length > 0 || !!newReply);
        async function deliver(bundle: Bundle, replay: boolean, includeAttachments: boolean) {
            try {
                return finish(bundle, await send(bundle, replay, includeAttachments));
            } catch {
                return finish(bundle, false);
            }
        }
        if (!await deliver(first, retry, !followUp)) return false;
        if (!followUp) return true;
        // Send only revisions requested at the click which are still present.
        // Later keystrokes stay in the draft for the operator's next send.
        refresh();
        const wanted = new Set(additions.map(note => note.revision));
        const remaining = current?.notes.filter(note => wanted.has(note.revision)) ?? [];
        if (!remaining.length && !newReply) return true;
        const next = begin(newReply, remaining);
        return next ? deliver(next, false, true) : false;
    }

    return {
        get: () => current,
        hasNotesFor(reply: string) {
            refresh();
            return !!(current?.notes.length || (reply && reply === current?.pending?.reply));
        },
        subscribe(listener: () => void) {
            refresh();
            if (!listeners.size) window.addEventListener("storage", onStorage);
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
                if (!listeners.size) window.removeEventListener("storage", onStorage);
            };
        },
        edit(message: Message, text: string, history: Message[]) {
            if (!message.id) return;
            refresh();
            const previous = current?.notes.find(note => note.messageId === message.id);
            if (previous?.text === text || (!previous && !text.trim())) return;
            const notes = (current?.notes ?? []).filter(note => note.messageId !== message.id);
            if (text.trim()) {
                const original = current?.pending?.notes.find(note => note.messageId === message.id);
                const note = {
                    messageId: message.id, timestamp: message.timestamp.toISOString(),
                    opening: message.content.trim().split(/\r?\n/, 1)[0] || message.attachments?.[0]?.name || "Attachment",
                    text, revision: original?.text.trim() === text.trim() ? original.revision : createClientMessageId(),
                };
                // Unloaded notes precede the loaded tail. Among loaded rows use
                // transcript order, including messages with identical timestamps.
                const later = new Set(history.slice(history.indexOf(message) + 1).map(row => row.id));
                const next = notes.findIndex(item => later.has(item.messageId));
                notes.splice(next < 0 ? notes.length : next, 0, note);
            }
            const pending = current?.pending ?? null;
            persist(notes.length || pending ? { ...current, notes, pending } : null);
        },
        isSending: () => !!sending,
        begin, finish, accept, reject,
        submit(reply: string, send: SendBundle) {
            // localStorage is shared across tabs. A second click must not queue
            // another send behind the first tab's receipt and amended notes.
            const locks = window.navigator.locks;
            return locks ? locks.request(key, { ifAvailable: true }, lock => lock ? sendRequestedNotes(reply, send) : false)
                : sendRequestedNotes(reply, send);
        },
    };
}

export type ReplyNoteStore = ReturnType<typeof createReplyNoteStore>;
const stores = new Map<string, ReplyNoteStore>();

// A tab can hold legacy notes for conversations the operator never reopens
// before closing it. Promote those records as soon as chat is available.
let migratedSession = false;
function migrateSessionNotes() {
    if (migratedSession) return;
    try {
        for (const key of Object.keys(window.sessionStorage)) {
            if (!key.startsWith(storagePrefix) || window.localStorage.getItem(key) !== null) continue;
            const raw = window.sessionStorage.getItem(key);
            if (!raw || !readDraft(raw)) continue;
            window.localStorage.setItem(key, raw);
            window.sessionStorage.removeItem(key);
        }
        migratedSession = true;
    } catch { /* The selected store can still recover its own session draft. */ }
}

export function conversationNotes(id: string | null) {
    if (!id || typeof window === "undefined") return null;
    migrateSessionNotes();
    let store = stores.get(id);
    if (!store) { store = createReplyNoteStore(id); stores.set(id, store); }
    return store;
}

// The user row is saved before Nexus calls Praxis. Only a successful, linked
// assistant reply in this conversation can stand in for the missing response.
export function reconcileReplyNotes(message: Message) {
    if (!message.conversation_id || message.role !== "assistant" || !message.id) return;
    const metadata = message.metadata ?? {};
    const id = metadata.replyTo ?? (message.id.endsWith(":reply") ? message.id.slice(0, -":reply".length) : null);
    if (typeof id !== "string") return;
    if (metadata.state === "rejected") conversationNotes(message.conversation_id)?.reject(id);
    else if (acceptedChatReply(metadata)) conversationNotes(message.conversation_id)?.accept(id);
}

export function formatReplyNotes(conversationId: string, bundle: Bundle) {
    if (!bundle.notes.length) return bundle.reply;
    const parts = bundle.notes.map(note => [
        `Praxis · ${note.timestamp}`,
        `> ${note.opening}`,
        `nexus://conversation/${encodeURIComponent(conversationId)}/message/${encodeURIComponent(note.messageId)}`,
        "",
        note.text.trim(),
    ].join("\n"));
    if (bundle.reply) parts.push(`Reply to the latest Praxis message\n\n${bundle.reply}`);
    return parts.join("\n\n");
}
