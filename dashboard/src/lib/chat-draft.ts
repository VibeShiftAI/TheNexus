/**
 * chat-draft: keep the composer's unsent text across a reload or the sign-in
 * round trip the connection banner offers when a session has expired.
 *
 * sessionStorage on purpose: it survives a navigation and a reload within the
 * same tab (the reauth path is a top-level navigation back to this URL), it is
 * not shared with other tabs, and it dies with the tab, so an abandoned draft
 * does not reappear days later. Every call is wrapped: a WebView with storage
 * disabled, or a quota error, must never break typing.
 */

export const CHAT_DRAFT_KEY = "nexus:chat-draft";
const NOTE_TURN_KEY = "nexus:chat-draft:note-turn";
export const NOTE_REPLY_CONFIRMED = "nexus:note-reply-confirmed";

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultStorage(): DraftStorage | null {
    if (typeof window === "undefined") return null;
    try {
        return window.sessionStorage;
    } catch {
        return null;
    }
}

export function readChatDraft(storage: DraftStorage | null = defaultStorage()): string {
    try {
        return storage?.getItem(CHAT_DRAFT_KEY) ?? "";
    } catch {
        return "";
    }
}

/** Persist the current text; an empty draft removes the key. */
export function writeChatDraft(text: string, storage: DraftStorage | null = defaultStorage()): void {
    try {
        storage?.removeItem(NOTE_TURN_KEY);
        if (text) storage?.setItem(CHAT_DRAFT_KEY, text);
        else storage?.removeItem(CHAT_DRAFT_KEY);
    } catch {
        /* storage unavailable or full: the draft only lives in React state */
    }
}

// Only the unchanged composer draft in the tab that submitted this turn can
// be cleared by a later history receipt. The next keystroke breaks the binding.
export function bindNoteReply(id: string, reply: string) {
    const storage = defaultStorage();
    try {
        if (reply && readChatDraft(storage).trim() === reply) storage?.setItem(NOTE_TURN_KEY, id);
    } catch { /* The send callback still handles a directly acknowledged draft. */ }
}

export function confirmNoteReply(id: string) {
    const storage = defaultStorage();
    try {
        if (storage?.getItem(NOTE_TURN_KEY) !== id) return;
        const draft = readChatDraft(storage);
        clearChatDraft(storage);
        window.dispatchEvent(new window.CustomEvent(NOTE_REPLY_CONFIRMED, { detail: draft }));
    } catch { /* Storage unavailable. */ }
}

export function clearChatDraft(storage: DraftStorage | null = defaultStorage()): void {
    writeChatDraft("", storage);
}
