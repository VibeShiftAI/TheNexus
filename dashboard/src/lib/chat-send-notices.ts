import type { Message } from "@/components/cortex-provider";

/** A local row for a send whose transport failed. A status reply can fill its
 * place until the canonical chat row (with any audio and metadata) arrives. */
interface TurnNotice {
    turnId: string;
    conversationId: string | null;
    row: Message;
    offscreenText?: string;
}

export function replyTurnId(message: Message): string | undefined {
    if (message.role !== "assistant" || message.metadata?.relayError) return;
    return message.metadata?.replyTo ?? (message.id?.endsWith(":reply") ? message.id.slice(0, -":reply".length) : undefined);
}

export function createChatSendNotices() {
    const awaiting = new Map<string, string | null>();
    let notices: TurnNotice[] = [];
    const listeners = new Set<() => void>();
    function publish(next: TurnNotice[]) {
        notices = next;
        listeners.forEach(listener => listener());
    }

    return {
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        snapshot: () => notices,
        begin(id: string, conversationId: string | null, history: Message[]) {
            if (history.some(row => replyTurnId(row) === id) || notices.some(item => replyTurnId(item.row) === id)) return;
            awaiting.set(id, conversationId);
        },
        delivered(id: string) {
            awaiting.delete(id);
            if (!notices.some(item => item.turnId === id)) return false;
            publish(notices.filter(item => item.turnId !== id));
            return true;
        },
        failed(id: string, row: Message, offscreenText?: string) {
            if (!awaiting.has(id)) return false;
            const conversationId = awaiting.get(id) ?? null;
            awaiting.delete(id);
            publish([...notices.filter(item => item.turnId !== id), { turnId: id, conversationId, row: { ...row, id: id + ":notice" }, offscreenText }]);
            return true;
        },
        recovered(id: string, content: string) {
            const notice = notices.find(item => item.turnId === id);
            if (!notice && !awaiting.has(id)) return;
            const conversationId = notice?.conversationId ?? awaiting.get(id) ?? null;
            awaiting.delete(id);
            const row: Message = { id: id + ":reply", role: "assistant", content, timestamp: new Date(), metadata: { replyTo: id, unsaved: true } };
            publish([...notices.filter(item => item.turnId !== id), { turnId: id, conversationId, row }]);
        },
        dismissBanner(id: string) {
            publish(notices.map(item => item.turnId === id ? { ...item, offscreenText: undefined } : item));
        },
    };
}

/** Keep local diagnostics out of saved history and future request bodies. */
export function transcriptWithNotices(messages: Message[], conversationId: string | null, entries: TurnNotice[]) {
    let rows = messages;
    for (const { turnId, conversationId: origin, row } of entries) {
        if (origin !== conversationId && !(origin === null && messages.some(message => message.id === turnId))) continue;
        if (messages.some(message => replyTurnId(message) === turnId)) continue;
        if (rows === messages) rows = [...messages];
        const after = rows.findIndex(message => message.timestamp > row.timestamp);
        rows.splice(after < 0 ? rows.length : after, 0, row);
    }
    return rows;
}

export function sendFailureMessage(id: string, error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    const link = `[Check this saved turn](/chat/turns/${encodeURIComponent(id)})`;
    if (/429|Too many/.test(detail)) return `The request reached a rate limit (429).\n\n${link} before sending it again.`;
    if (/failed to fetch|fetch failed|network|load failed|^terminated$/i.test(detail)) {
        return `Connection lost while waiting for Praxis.\n\n${link} before resending; its work may still be running.`;
    }
    return `Reply could not be confirmed: ${detail}\n\n${link} before sending it again.`;
}
