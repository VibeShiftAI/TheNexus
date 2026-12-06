import type { Message } from "@/components/cortex-provider";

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
    reply?: string; // Once submitted, a retry with this ID carries the original reply.
}

function validBundle(value: Bundle): boolean {
    return typeof value?.id === "string" && (value.reply === undefined || typeof value.reply === "string")
        && Array.isArray(value.notes) && value.notes.length > 0 && value.notes.every(note =>
            note && [note.messageId, note.timestamp, note.opening, note.text, note.revision].every(field => typeof field === "string"));
}

// The composer uses same-tab sessionStorage for reload and sign-in. Keep separate
// conversation keys and a mounted copy if WebView storage is unavailable.
export function createReplyNoteStore(conversationId: string) {
    const key = `nexus:chat-reply-notes:${conversationId}`;
    let current: Bundle | null = null;
    try {
        const saved = JSON.parse(window.sessionStorage.getItem(key) ?? "null");
        if (validBundle(saved)) current = saved;
    } catch { /* No readable draft in this tab. */ }
    const listeners = new Set<() => void>();
    let sending = false;
    const notify = () => listeners.forEach(listener => listener());

    function persist(bundle: Bundle | null) {
        current = bundle;
        try {
            if (current) window.sessionStorage.setItem(key, JSON.stringify(current));
            else window.sessionStorage.removeItem(key);
        } catch { /* Keep the mounted copy editable. */ }
        notify();
    }

    function save(notes: ReplyNote[]) {
        persist(notes.length ? { id: createClientMessageId(), notes } : null);
    }

    return {
        get: () => current,
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        edit(message: Message, text: string, history: Message[]) {
            if (!message.id) return;
            const previous = current?.notes.find(note => note.messageId === message.id);
            if (previous?.text === text || (!previous && !text.trim())) return;
            const notes = (current?.notes ?? []).filter(note => note.messageId !== message.id);
            if (text.trim()) {
                const note = {
                    messageId: message.id, timestamp: message.timestamp.toISOString(),
                    opening: message.content.trim().split(/\r?\n/, 1)[0] || message.attachments?.[0]?.name || "Attachment",
                    text, revision: createClientMessageId(),
                };
                // Unloaded notes precede the loaded tail. Among loaded rows use
                // transcript order, including messages with identical timestamps.
                const later = new Set(history.slice(history.indexOf(message) + 1).map(row => row.id));
                const next = notes.findIndex(item => later.has(item.messageId));
                notes.splice(next < 0 ? notes.length : next, 0, note);
            }
            save(notes);
        },
        isSending: () => sending,
        begin(reply: string) {
            if (sending || !current) return null;
            sending = true;
            if (current.reply === undefined) persist({ ...current, reply });
            else notify();
            return current;
        },
        finish(submitted: Bundle, accepted: boolean) {
            sending = false;
            if (!accepted) { notify(); return; }
            const sent = new Set(submitted.notes.map(note => note.revision));
            save((current?.notes ?? []).filter(note => !sent.has(note.revision)));
        },
    };
}

export type ReplyNoteStore = ReturnType<typeof createReplyNoteStore>;
const stores = new Map<string, ReplyNoteStore>();

export function conversationNotes(id: string | null) {
    if (!id || typeof window === "undefined") return null;
    let store = stores.get(id);
    if (!store) { store = createReplyNoteStore(id); stores.set(id, store); }
    return store;
}

export function formatReplyNotes(conversationId: string, bundle: Bundle) {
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
