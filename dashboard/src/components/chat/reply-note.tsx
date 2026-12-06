"use client";

import { useState, useSyncExternalStore } from "react";
import { CornerDownRight } from "lucide-react";
import type { Message } from "@/components/cortex-provider";
import type { ReplyNoteStore } from "@/lib/chat-reply-notes";

export function ReplyNoteEditor({ message, history, store }: { message: Message; history: Message[]; store: ReplyNoteStore }) {
    const [opened, setOpened] = useState(false);
    const [blank, setBlank] = useState("");
    const text = useSyncExternalStore(store.subscribe,
        () => store.get()?.notes.find(note => note.messageId === message.id)?.text ?? "", () => "");
    if (!opened && !text) return (
        <button type="button" className="mt-1 inline-flex min-h-11 items-center gap-1.5 text-xs text-cyan-300 hover:underline"
            onClick={() => { setBlank(""); setOpened(true); }}><CornerDownRight size={14} />Add note</button>
    );
    return (
        <div className="mt-2 border-t border-slate-600 pt-2">
            <div className="flex items-center justify-between gap-3 text-xs">
                <span className="font-medium text-cyan-300">Reply note</span>
                <button type="button" className="min-h-11 text-slate-300 hover:underline" onClick={() => {
                    store.edit(message, "", history);
                    setOpened(false);
                }}>Remove note</button>
            </div>
            <textarea autoFocus={opened} aria-label="Reply note" rows={2} value={text || blank}
                placeholder="Write a note…"
                className="block w-full min-w-0 rounded-md border border-slate-600 bg-slate-900 px-3 py-2 text-base text-white focus:border-cyan-400 focus:outline-none"
                onChange={event => {
                    store.edit(message, event.target.value, history);
                    const empty = !event.target.value.trim();
                    setBlank(empty ? event.target.value : "");
                    setOpened(empty);
                }} />
        </div>
    );
}

export function SendNotesButton({ store, disabled, onSend }: { store: ReplyNoteStore; disabled: boolean; onSend: () => void }) {
    const count = useSyncExternalStore(store.subscribe, () => store.get()?.notes.length ?? 0, () => 0);
    const sending = useSyncExternalStore(store.subscribe, store.isSending, () => false);
    if (!count) return null;
    return (
        <div className="mb-1 flex justify-end">
            <button type="button" disabled={disabled || sending} onClick={onSend}
                className="inline-flex min-h-11 items-center gap-2 rounded px-3 text-sm font-medium text-cyan-300 hover:bg-cyan-500/10 disabled:opacity-50">
                Send notes <span className="rounded-full bg-cyan-500/15 px-2">{count}</span>
            </button>
        </div>
    );
}
