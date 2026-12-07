"use client"

import { createContext, useContext, useState, useEffect, useRef, ReactNode, Dispatch, SetStateAction, useCallback } from "react";
import type { Socket } from "socket.io-client";
import { acquireLiveSocket } from "@/lib/live-socket";
import { Pause, Play, Volume2, X } from "lucide-react";
import { bindMediaSpeech, claimMediaSpeech } from "@/lib/speech-ownership";
import { reportClientActivity } from "@/lib/active-client";
import type { ChatAudioItem } from "@/lib/chat-audio";
import { floatingControlRef } from "@/lib/floating-controls";
import { chatTurnSteps } from "@/lib/chat-turn-steps";
import { createChatSendNotices, replyTurnId } from "@/lib/chat-send-notices";
import { reconcileReplyNotes } from "@/lib/chat-reply-notes";

// ────────────────────────────────────────────────────────────
// Shared types (also used by ai-terminal.tsx)
// ────────────────────────────────────────────────────────────

export interface MessageAttachment {
    type: string;
    url?: string;
    name?: string;
    mimeType?: string;
    kind?: string;
    durationMs?: number;
}

export interface Message {
    id?: string;
    conversation_id?: string;
    role: 'user' | 'assistant' | 'system';
    content: string;
    timestamp: Date;
    artifact?: CortexArtifact;
    voiceData?: { audio: string; mimeType: string }[];
    attachments?: MessageAttachment[];
    metadata?: Record<string, any>;
}

export interface CortexArtifact {
    type: 'PLAN_DRAFT' | 'PLAN_REVISED' | 'COUNCIL_REVIEW' | 'COMPILED_PLAN' | 'CHAT_RESPONSE' | 'STATUS_UPDATE' | 'READY_FOR_REVIEW' | 'UNKNOWN_ARTIFACT';
    data: PlanDraftData | VoteSummaryData | CompiledPlanData | ChatResponseData | StatusUpdateData | UnknownArtifactData | any;
}

export interface PlanDraftData {
    title: string;
    version?: number;
    markdown?: string;
    rationale?: string;
    diff?: string;
    goal?: string;
    nodes?: { id: string; type: string; description: string }[];
    status?: 'draft' | 'approved' | 'rejected';
    thread_id?: string;
    revision?: number;
    is_final?: boolean;
}

export interface CompiledPlanData {
    title: string;
    goal: string;
    nodes: { id: string; type: string; description: string; workflow?: string }[];
    thread_id?: string;
}

export interface ChatResponseData {
    response: string;
    thread_id?: string;
}

export interface LineCommentData {
    voter: string;
    line_number: number;
    line_content: string;
    comment: string;
    suggestion?: string;
}

export interface VoteSummaryData {
    votes: { voter: string; decision: string; reasoning: string; line_comments?: LineCommentData[] }[];
    thread_id?: string;
}

export interface StatusUpdateData {
    status: string;
    message?: string;
    preview?: string;
    thread_id?: string;
}

export interface UnknownArtifactData {
    node_name: string;
    data: string;
    requires_attention: boolean;
    thread_id?: string;
}

// ────────────────────────────────────────────────────────────
// Conversation type
// ────────────────────────────────────────────────────────────

export interface ChatConversation {
    id: string;
    title: string;
    mode: string;
    is_active: boolean;
    message_count?: number;
    first_message?: string;
    created_at: string;
    updated_at: string;
}

interface ChatMessageEvent {
    conversationId?: string;
    mode?: string;
    message?: {
        id?: string;
        conversation_id?: string;
        role?: 'user' | 'assistant' | 'system';
        content?: string;
        created_at?: string;
        metadata?: Record<string, any>;
        voiceData?: { audio: string; mimeType: string }[];
        attachments?: MessageAttachment[];
    };
}

/** Top-level attachments first (the server hoists them), metadata fallback. */
function mapAttachments(source: {
    attachments?: unknown;
    metadata?: Record<string, any>;
}): MessageAttachment[] | undefined {
    const fromTop = Array.isArray(source.attachments) ? source.attachments : undefined;
    const fromMeta = Array.isArray(source.metadata?.attachments) ? source.metadata!.attachments : undefined;
    const attachments = fromTop ?? fromMeta;
    return attachments && attachments.length > 0 ? attachments : undefined;
}

// ────────────────────────────────────────────────────────────
// Context shape
// ────────────────────────────────────────────────────────────

export interface ChatAudioNowPlaying {
    item: ChatAudioItem;
    playing: boolean;
    currentTime: number;
    duration: number;
}

export interface SendConversation {
    id: string | null;
    history: Message[];
    setMessages: Dispatch<SetStateAction<Message[]>>;
    isVisible: () => boolean;
    /** True when a chat switch was pending at submit or has started since. */
    crossedSwitch: () => boolean;
    finish: (reply?: Message) => void;
}

interface ConversationSnapshot {
    id: string;
    history: Message[];
    hasMore: boolean;
}

interface CortexContextValue {
    sendNotices: ReturnType<typeof createChatSendNotices>;
    beginChatSend: (message: Message, expectedConversation?: string) => SendConversation | Promise<SendConversation>;
    messages: Message[];
    setMessages: Dispatch<SetStateAction<Message[]>>;
    pendingConversationId?: string;
    // Conversation management
    conversationId: string | null;
    conversations: ChatConversation[];
    startNewConversation: () => Promise<void>;
    switchConversation: (id: string) => Promise<void>;
    loadConversations: () => Promise<void>;
    deleteConversation: (id: string) => Promise<void>;
    isLoadingHistory: boolean;
    // Pagination
    hasMoreMessages: boolean;
    isLoadingMore: boolean;
    loadMoreMessages: () => Promise<void>;
    // Global chat audio: the element lives HERE (root layout), so playback
    // survives route changes — opening the fullscreen inbox used to unmount
    // AITerminal's inline <audio> mid-briefing (Robert, 2026-08-16).
    chatAudio: ChatAudioNowPlaying | null;
    playChatAudio: (item: ChatAudioItem) => void;
    toggleChatAudio: (item: ChatAudioItem) => void;
    pauseChatAudio: () => void;
    stopChatAudio: () => void;
}

const CortexContext = createContext<CortexContextValue | null>(null);

export function useCortex(): CortexContextValue {
    const ctx = useContext(CortexContext);
    if (!ctx) throw new Error("useCortex must be used within <CortexProvider>");
    return ctx;
}

// ────────────────────────────────────────────────────────────
// Helper: build API base URL
// ────────────────────────────────────────────────────────────

function apiBase(): string {
    if (typeof window === 'undefined') return '';
    const isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
    return isLocal ? 'http://localhost:4000' : '';
}

/** Thread id the retired LangGraph terminal left in browser storage. */
const LEGACY_TERMINAL_THREAD_KEY = 'cortex_thread_id';

/**
 * Merge a freshly fetched tail of the active conversation into the local
 * message list — the reconnect/visibility catch-up. Messages we don't
 * already hold are merged in CHRONOLOGICAL position: dedup by server id when
 * present or by linked turn for a reply, then by exact (role, content) for
 * unlinked messages so optimistic local copies
 * (in-flight sends, streamed replies that never got an id) aren't
 * duplicated.
 *
 * Position matters: the fetched window can be LONGER than what we hold (the
 * mount fetch is a shorter tail than the resync fetch), so additions may be
 * OLDER than existing messages. Blind appending put yesterday's messages at
 * the bottom of the chat after a tab refocus — newest messages stranded
 * mid-list until a hard reload (2026-07-10). The sort is stable: equal
 * timestamps keep their existing relative order, and messages without one
 * (optimistic local sends) sink to the newest end.
 */
export function mergeFetchedMessages(prev: Message[], fetched: Message[]): Message[] {
    if (fetched.length === 0) return prev;
    if (prev.length === 0) return fetched;
    const ids = new Set(prev.map(m => m.id).filter(Boolean));
    const bodies = new Set(prev.map(m => `${m.role}\u0000${m.content}`));
    const repliedTurns = new Set(prev.map(replyTurnId).filter(Boolean));
    const additions = fetched.filter(message => {
        if (message.id && ids.has(message.id)) return false;
        const turnId = replyTurnId(message);
        return turnId ? !repliedTurns.has(turnId) : !bodies.has(`${message.role}\u0000${message.content}`);
    });
    if (additions.length === 0) return prev;
    const at = (m: Message) =>
        m.timestamp instanceof Date && !Number.isNaN(m.timestamp.getTime())
            ? m.timestamp.getTime()
            : Number.MAX_SAFE_INTEGER;
    return [...prev, ...additions].sort((a, b) => at(a) - at(b));
}

// ────────────────────────────────────────────────────────────
// Provider — owns the Socket.IO connection for the app lifetime
// ────────────────────────────────────────────────────────────

export function CortexProvider({ children }: { children: ReactNode }) {
    const [sendNotices] = useState(createChatSendNotices);
    const mapStoredMessage = useCallback((m: any): Message => {
        const message: Message = {
            id: m.id,
            conversation_id: m.conversation_id,
            role: m.role,
            content: m.content,
            timestamp: new Date(m.created_at),
            voiceData: Array.isArray(m.voiceData) ? m.voiceData : undefined,
            attachments: mapAttachments(m ?? {}),
            metadata: m.metadata,
        };
        const turnId = replyTurnId(message);
        if (turnId && sendNotices.delivered(turnId)) chatTurnSteps.fold(turnId, message.id);
        reconcileReplyNotes(message);
        return message;
    }, [sendNotices]);
    const [messages, setMessages] = useState<Message[]>([]);
    const [conversationId, setConversationId] = useState<string | null>(null);
    const [conversations, setConversations] = useState<ChatConversation[]>([]);
    const [isLoadingHistory, setIsLoadingHistory] = useState(true);
    const [hasMoreMessages, setHasMoreMessages] = useState(false);
    const [isLoadingMore, setIsLoadingMore] = useState(false);
    const socketRef = useRef<Socket | null>(null);
    const initialised = useRef(false);
    // Network callbacks can run between adopting a conversation and React's next render.
    const activeConversation = useRef<{ id: string | null; history: Message[] }>({ id: null, history: [] });
    const sending = useRef(new Set<{ conversationId: string | null; rows: Message[] }>());
    const pendingSwitch = useRef<{ id?: string; ready: Promise<ConversationSnapshot>; outgoing: Message[] } | null>(null);
    const [switchPreview, setSwitchPreview] = useState<{ id?: string; outgoing: Message[] } | null>(null);
    const navigationRevision = useRef(0);
    const lastResyncAtRef = useRef(0);

    const showConversation = useCallback((id: string, history: Message[], hasMore: boolean) => {
        activeConversation.current = { id, history };
        setConversationId(id);
        setMessages(history);
        setHasMoreMessages(hasMore);
    }, []);

    // ── Catch-up resync ──
    // The socket drops whenever the backend restarts (Praxis kickstarts are
    // routine) and whenever the tab sleeps — anything emitted in that window
    // is gone from the UI until a manual reload. This re-fetches the active
    // conversation's tail and merges the missed messages in. Called on every
    // socket (re)connect and whenever the tab becomes visible again.
    const resyncActiveConversation = useCallback(async (reason: string) => {
        if (pendingSwitch.current) return;
        const revision = navigationRevision.current;
        const now = Date.now();
        if (now - lastResyncAtRef.current < 4000) return; // connect+focus often fire together
        lastResyncAtRef.current = now;
        try {
            const base = apiBase();
            const res = await fetch(`${base}/api/chat/active?mode=praxis&limit=30`);
            if (!res.ok) return;
            const data = await res.json();
            if (!data.conversation || revision !== navigationRevision.current) return;
            const fetched: Message[] = (data.messages || []).map(mapStoredMessage);
            if (activeConversation.current.id && activeConversation.current.id === data.conversation.id) {
                setMessages(prev => {
                    const merged = mergeFetchedMessages(prev, fetched);
                    if (merged !== prev) {
                        console.log(`[CortexProvider] Resync (${reason}): caught up ${merged.length - prev.length} missed message(s)`);
                    }
                    return merged;
                });
            } else {
                // The active conversation changed while we were away (started
                // from mobile / another surface) — adopt it wholesale.
                console.log(`[CortexProvider] Resync (${reason}): active conversation changed — reloading`);
                showConversation(data.conversation.id, fetched, data.hasMore ?? false);
            }
        } catch (e) {
            console.warn('[CortexProvider] Resync failed:', e);
        }
    }, [showConversation, mapStoredMessage]);

    // ── Fetch active conversation + history from server on mount ──
    useEffect(() => {
        const base = apiBase();

        const revision = navigationRevision.current;
        async function loadActiveConversation() {
            try {
                setIsLoadingHistory(true);
                // Same window as the focus/reconnect resync (limit=30) — a
                // shorter mount tail is what let the resync surface OLDER
                // messages as "additions" in the first place.
                const res = await fetch(`${base}/api/chat/active?mode=praxis&limit=30`);
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const data = await res.json();

                if (data.conversation && revision === navigationRevision.current) {
                    showConversation(data.conversation.id, (data.messages || []).map(mapStoredMessage), data.hasMore ?? false);
                }
            } catch (e) {
                console.warn('[CortexProvider] Failed to load chat history from server:', e);
                // Fallback: try localStorage for backward compat
                if (revision !== navigationRevision.current) return;
                const stored = localStorage.getItem('cortex_chat_history');
                if (stored) {
                    try {
                        const parsed = JSON.parse(stored);
                        setMessages(parsed.map((m: any) => ({ ...m, timestamp: new Date(m.timestamp) })));
                    } catch { /* ignore */ }
                }
            } finally {
                setIsLoadingHistory(false);
            }
        }

        loadActiveConversation();

        // A browser may still hold the thread id of the decommissioned LangGraph
        // terminal. Its pending-plan lookup (/api/terminal/state) has no server
        // any more, so drop the stale key instead of asking for it.
        localStorage.removeItem(LEGACY_TERMINAL_THREAD_KEY);
    }, [showConversation, mapStoredMessage]);

    // ── Load conversation list ──
    const loadConversations = useCallback(async () => {
        try {
            const base = apiBase();
            const res = await fetch(`${base}/api/chat/conversations?mode=praxis`);
            if (!res.ok) return;
            const data = await res.json();
            setConversations(data.conversations || []);
        } catch (e) {
            console.warn('[CortexProvider] Failed to load conversations:', e);
        }
    }, []);

    // A send belongs to the selection in effect at submit. Show it immediately,
    // but wait for that selection's id and history before posting the turn.
    const beginChatSend = (message: Message, expectedConversation?: string): SendConversation | Promise<SendConversation> => {
        const revision = navigationRevision.current;
        const forConversation = (id: string | null, history: Message[]): SendConversation => {
            const turn = { conversationId: id, rows: [message] };
            sending.current.add(turn);
            // On first mount a legacy send can precede the initial active id.
            const isActive = () => activeConversation.current.id === id || (id === null && revision === navigationRevision.current);
            return {
                id, history,
                setMessages: update => { if (isActive()) setMessages(update); },
                isVisible: () => !pendingSwitch.current && isActive(),
                crossedSwitch: () => Boolean(pending) || revision !== navigationRevision.current,
                finish: reply => {
                    if (reply) turn.rows.push(reply);
                    sending.current.delete(turn);
                },
            };
        };
        const pending = pendingSwitch.current;
        if (expectedConversation && expectedConversation !== (pending ? pending.id : activeConversation.current.id)) {
            return Promise.reject(new Error("The note conversation changed before submission."));
        }
        if (pending) {
            pending.outgoing = [...pending.outgoing, message];
            setSwitchPreview({ id: pending.id, outgoing: pending.outgoing });
            return pending.ready.then(({ id, history }) => forConversation(id, history));
        }
        setMessages(prev => message.id && prev.some(row => row.id === message.id) ? prev : [...prev, message]);
        const active = activeConversation.current;
        return forConversation(active.id, active.id === conversationId ? messages : active.history);
    };

    const openConversation = useCallback(async (id?: string) => {
        const previous = pendingSwitch.current;
        navigationRevision.current++;
        const ready = (async (): Promise<ConversationSnapshot> => {
            // Mutations change the server's active thread. Process rapid picks in click order.
            if (previous) await previous.ready.catch(() => {});
            // A repeat pick can read history before an accepted POST is saved. Take
            // these rows now, since the send may finish before that snapshot returns.
            const concurrentTurns = [...sending.current].filter(turn => turn.conversationId === id);
            const url = `${apiBase()}/api/chat/conversations`;
            const res = id === undefined
                ? await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ mode: 'praxis' }),
                })
                : await fetch(`${url}/${encodeURIComponent(id)}/switch`, { method: 'PUT' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json();
            if (!data.conversation?.id) throw new Error('Missing conversation id');
            const history: Message[] = (data.messages || []).map(mapStoredMessage);
            const storedIds = new Set(history.map(row => row.id));
            for (const row of concurrentTurns.flatMap(turn => turn.rows)) {
                if (row.id && !storedIds.has(row.id)) {
                    history.push(row);
                    storedIds.add(row.id);
                }
            }
            return {
                id: data.conversation.id,
                history,
                hasMore: data.hasMore ?? false,
            };
        })();
        const pending = { id, ready, outgoing: [] as Message[] };
        pendingSwitch.current = pending;
        setSwitchPreview({ id: pending.id, outgoing: pending.outgoing });
        try {
            const selected = await ready;
            // Even a superseded success is now active on the server. Keep its
            // transcript behind the newer preview in case that next pick fails.
            const savedIds = new Set(selected.history.map(row => row.id));
            showConversation(selected.id, [...selected.history, ...pending.outgoing.filter(row => !row.id || !savedIds.has(row.id))], selected.hasMore);
            if (pendingSwitch.current !== pending) return;
        } catch (error) {
            if (pendingSwitch.current !== pending) return;
            console.error('[CortexProvider] Failed to open conversation:', error);
            setMessages(prev => [...prev, { role: 'system', content: 'Could not open the conversation. Please try again.', timestamp: new Date() }]);
        } finally {
            if (pendingSwitch.current === pending) {
                pendingSwitch.current = null;
                setSwitchPreview(null);
            }
        }
        await loadConversations();
    }, [loadConversations, showConversation, mapStoredMessage]);

    const startNewConversation = useCallback(() => openConversation(), [openConversation]);

    // ── Delete a conversation ──
    const deleteConversationFn = useCallback(async (id: string) => {
        try {
            const base = apiBase();
            const res = await fetch(`${base}/api/chat/conversations/${id}`, {
                method: 'DELETE',
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            // If we deleted the active one, start a new conversation
            if (id === conversationId) {
                await startNewConversation();
            } else {
                await loadConversations();
            }
        } catch (e) {
            console.error('[CortexProvider] Failed to delete conversation:', e);
        }
    }, [conversationId, startNewConversation, loadConversations]);

    // ── Load older messages (scroll-up pagination) ──
    const loadMoreMessages = useCallback(async () => {
        if (!conversationId || !hasMoreMessages || isLoadingMore) return;
        setIsLoadingMore(true);
        try {
            const base = apiBase();
            const oldestMessage = messages[0];
            const before = oldestMessage?.timestamp?.toISOString();
            const url = `${base}/api/chat/history?conversationId=${conversationId}&limit=10${before ? `&before=${encodeURIComponent(before)}` : ''}`;
            const res = await fetch(url);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json();
            const older: Message[] = (data.messages || []).map(mapStoredMessage);
            if (older.length > 0) {
                setMessages(prev => [...older, ...prev]);
            }
            setHasMoreMessages(data.hasMore ?? false);
        } catch (e) {
            console.warn('[CortexProvider] Failed to load more messages:', e);
        } finally {
            setIsLoadingMore(false);
        }
    }, [conversationId, hasMoreMessages, isLoadingMore, messages, mapStoredMessage]);

    // ── Persistent Socket.IO connection ──
    useEffect(() => {
        // Strict-mode guard: only connect once
        if (initialised.current) return;
        initialised.current = true;

        // ONE Socket.IO connection per tab, shared with LiveBoardStateProvider
        // and any other live surface. lib/live-socket owns what used to live
        // inline here: the local-vs-same-origin url choice (Cloudflare Tunnel
        // has a path ingress rule routing /socket.io/* straight to :4000) and
        // the reconnect policy. Because the socket is SHARED, every listener
        // registered below must be removed by reference on cleanup — a bare
        // socket.off('connect') would also deafen the other holders.
        const handle = acquireLiveSocket();
        if (!handle) {
            initialised.current = false;
            return;
        }
        const socket: Socket = handle.socket;
        socketRef.current = socket;

        let hadConnected = false;
        const onConnect = () => {
            console.log('[CortexProvider] WebSocket connected:', socket.id);
            // A REconnect means we were deaf for a while (backend restart,
            // network blip) — catch up on whatever was said in the gap.
            if (hadConnected) void resyncActiveConversation('reconnect');
            hadConnected = true;
        };
        socket.on('connect', onConnect);

        const onCortexArtifact = (artifact: CortexArtifact) => {
            console.log('[CortexProvider] Artifact:', artifact.type);

            const type = artifact.type?.trim().toUpperCase();

            // STATUS_UPDATE → system message
            if (type === 'STATUS_UPDATE') {
                const statusData = artifact.data as StatusUpdateData;
                setMessages(prev => [...prev, {
                    role: 'system',
                    content: statusData.message || statusData.status,
                    timestamp: new Date(),
                }]);
                return;
            }

            // READY_FOR_REVIEW used to unlock the plan Approve / Critique
            // controls of the retired LangGraph terminal. Those controls are
            // gone, so the signal has nothing to drive; drop it rather than
            // turning it into a chat bubble.
            if (type === 'READY_FOR_REVIEW') return;

            // All other artifacts become chat messages
            const labelMap: Record<string, string> = {
                'PLAN_DRAFT': '📋 Draft Plan',
                'PLAN_REVISED': '✅ Final Plan for Review',
                'COUNCIL_REVIEW': '🗳️ Council Review',
                'COMPILED_PLAN': '🔧 Compiled Plan',
                'CHAT_RESPONSE': '💬 Response',
                'UNKNOWN_ARTIFACT': '⚠️ Unknown Event'
            };

            setMessages(prev => [...prev, {
                role: 'assistant',
                content: labelMap[type] || `📋 ${artifact.type}`,
                timestamp: new Date(),
                artifact: artifact
            }]);
        };
        socket.on('cortex-artifact', onCortexArtifact);

        // ── Praxis Chat Stream ──
        const onChatMessage = (event: ChatMessageEvent) => {
            if (event?.mode && event.mode !== 'praxis') return;
            const incoming = event?.message;
            if (!incoming?.role || !incoming.content) return;
            // Only append messages for the conversation on screen — events
            // for other conversations would silently corrupt the view.
            const eventConversation = incoming.conversation_id || event.conversationId;
            const nextMessage = mapStoredMessage({ ...incoming, conversation_id: eventConversation,
                created_at: incoming.created_at ?? Date.now() });
            if (eventConversation && activeConversation.current.id && eventConversation !== activeConversation.current.id) {
                return;
            }

            // Status report landed → tint the bridge header its condition
            // color (bridge-fx). Presentation-only, fires regardless of which
            // conversation is on screen.
            const meta = incoming.metadata as { eventType?: string; condition?: string } | undefined;
            if (meta?.eventType === 'status_report_ready' && typeof meta.condition === 'string') {
                import("@/components/bridge/bridge-fx")
                    .then(({ dispatchStatusCondition }) => dispatchStatusCondition(meta.condition!))
                    .catch(() => { /* presentation only */ });
            }

            setMessages(prev => {
                if (nextMessage.id && prev.some(message => message.id === nextMessage.id)) {
                    return prev;
                }
                return [...prev, nextMessage];
            });
        };
        socket.on('chat-message', onChatMessage);

        const onSocketDisconnect = () => {
            console.warn('[CortexProvider] WebSocket disconnected');
        };
        socket.on('disconnect', onSocketDisconnect);

        const onConnectError = (error: Error) => {
            // Downgraded from console.error — backend restarts are routine
            // (self_upgrade, launchd respawn, model changes). The socket
            // will auto-reconnect with exponential backoff.
            console.warn('[CortexProvider] WebSocket connection failed:', error.message);
        };
        socket.on('connect_error', onConnectError);

        // Sleeping tabs miss socket traffic even without a formal disconnect
        // (throttled timers, suspended laptops) — resync whenever the tab
        // comes back into view or focus. Throttled inside resync, so the
        // visibility+focus double-fire costs one fetch.
        const onVisible = () => {
            if (document.visibilityState === 'visible') {
                void resyncActiveConversation('visible');
                reportClientActivity();
            }
        };
        const onFocus = () => {
            void resyncActiveConversation('focus');
            reportClientActivity();
        };
        document.addEventListener('visibilitychange', onVisible);
        window.addEventListener('focus', onFocus);

        // Last-active-location heartbeat (see lib/active-client.ts): real user
        // input marks THIS device as where Robert is working, which is where
        // voice announcements auto-play. Throttled inside the lib.
        const onUserInput = () => reportClientActivity();
        window.addEventListener('pointerdown', onUserInput, { passive: true });
        window.addEventListener('keydown', onUserInput, { passive: true });
        if (document.visibilityState === 'visible' && document.hasFocus()) reportClientActivity();

        return () => {
            document.removeEventListener('visibilitychange', onVisible);
            window.removeEventListener('focus', onFocus);
            window.removeEventListener('pointerdown', onUserInput);
            window.removeEventListener('keydown', onUserInput);
            socket.off('connect', onConnect);
            socket.off('cortex-artifact', onCortexArtifact);
            socket.off('chat-message', onChatMessage);
            socket.off('disconnect', onSocketDisconnect);
            socket.off('connect_error', onConnectError);
            handle.release();
            socketRef.current = null;
            initialised.current = false;
        };
    }, [resyncActiveConversation, mapStoredMessage]);

    // ── Global chat audio engine ────────────────────────────────
    // A single detached HTMLAudioElement owned by the provider (root layout):
    // it is never part of any page's React subtree, so navigating between /
    // and /inbox cannot interrupt playback.
    const [chatAudio, setChatAudio] = useState<ChatAudioNowPlaying | null>(null);
    const chatAudioElRef = useRef<HTMLAudioElement | null>(null);
    const chatAudioCleanupRef = useRef<(() => void) | null>(null);
    const chatAudioItemRef = useRef<ChatAudioItem | null>(null);

    const ensureChatAudioEl = useCallback((): HTMLAudioElement => {
        if (!chatAudioElRef.current) {
            const el = new Audio();
            el.preload = "metadata";
            chatAudioCleanupRef.current = bindMediaSpeech(el);
            el.addEventListener("loadedmetadata", () => {
                setChatAudio(prev => prev ? { ...prev, duration: Number.isFinite(el.duration) ? el.duration : 0 } : prev);
            });
            el.addEventListener("timeupdate", () => {
                setChatAudio(prev => prev ? {
                    ...prev,
                    currentTime: el.currentTime,
                    duration: Number.isFinite(el.duration) ? el.duration : prev.duration,
                } : prev);
            });
            el.addEventListener("play", () => {
                setChatAudio(prev => (prev ? { ...prev, playing: true } : prev));
            });
            el.addEventListener("pause", () => {
                setChatAudio(prev => (prev ? { ...prev, playing: false } : prev));
            });
            el.addEventListener("ended", () => {
                setChatAudio(prev => (prev ? { ...prev, playing: false } : prev));
            });
            chatAudioElRef.current = el;
        }
        return chatAudioElRef.current;
    }, []);

    const playChatAudio = useCallback((item: ChatAudioItem) => {
        const el = ensureChatAudioEl();
        if (chatAudioItemRef.current?.key !== item.key) {
            el.src = item.src;
            chatAudioItemRef.current = item;
            setChatAudio({ item, playing: false, currentTime: 0, duration: 0 });
        }
        const lease = claimMediaSpeech(el);
        void el.play().catch(() => { lease?.release(); /* controls remain */ });
    }, [ensureChatAudioEl]);

    const toggleChatAudio = useCallback((item: ChatAudioItem) => {
        const el = ensureChatAudioEl();
        if (chatAudioItemRef.current?.key === item.key && !el.paused) {
            el.pause();
            return;
        }
        playChatAudio(item);
    }, [ensureChatAudioEl, playChatAudio]);

    const pauseChatAudio = useCallback(() => {
        chatAudioElRef.current?.pause();
    }, []);

    const stopChatAudio = useCallback(() => {
        const el = chatAudioElRef.current;
        if (el) {
            el.pause();
            el.removeAttribute("src");
            el.load();
        }
        chatAudioItemRef.current = null;
        setChatAudio(null);
    }, []);

    useEffect(() => () => {
        chatAudioCleanupRef.current?.();
        const el = chatAudioElRef.current;
        if (el) { el.pause(); el.removeAttribute('src'); el.load(); }
    }, []);

    const seekChatAudio = useCallback((seconds: number) => {
        const el = chatAudioElRef.current;
        if (el && Number.isFinite(seconds)) el.currentTime = Math.max(0, seconds);
    }, []);

    return (
        <CortexContext.Provider value={{
            sendNotices,
            pendingConversationId: switchPreview?.id,
            messages: switchPreview?.outgoing ?? messages, setMessages, beginChatSend,
            conversationId: switchPreview === null ? conversationId : null, conversations,
            startNewConversation,
            switchConversation: openConversation,
            loadConversations,
            deleteConversation: deleteConversationFn,
            isLoadingHistory: isLoadingHistory || switchPreview !== null,
            hasMoreMessages: hasMoreMessages && switchPreview === null,
            isLoadingMore,
            loadMoreMessages,
            chatAudio,
            playChatAudio,
            toggleChatAudio,
            pauseChatAudio,
            stopChatAudio,
        }}>
            {children}
            <GlobalAudioMiniPlayer
                nowPlaying={chatAudio}
                onToggle={toggleChatAudio}
                onStop={stopChatAudio}
                onSeek={seekChatAudio}
            />
        </CortexContext.Provider>
    );
}

function formatAudioClock(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
    const whole = Math.floor(seconds);
    const mins = Math.floor(whole / 60);
    const secs = String(whole % 60).padStart(2, "0");
    return `${mins}:${secs}`;
}

/**
 * Slim always-on-top player shown while chat audio is loaded. Rendered by
 * the provider (root layout), so it follows Robert onto /inbox and keeps the
 * briefing controllable while he reads the full task list.
 */
function GlobalAudioMiniPlayer({
    nowPlaying,
    onToggle,
    onStop,
    onSeek,
}: {
    nowPlaying: ChatAudioNowPlaying | null;
    onToggle: (item: ChatAudioItem) => void;
    onStop: () => void;
    onSeek: (seconds: number) => void;
}) {
    if (!nowPlaying) return null;
    const { item, playing, currentTime, duration } = nowPlaying;
    const progress = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
    return (
        // Placed beside or just above the status dock and left of the feedback launcher by lib/floating-controls; it
        // narrows on a phone rather than running off the left edge (task 7fe1005f).
        <div
            ref={floatingControlRef("audio")}
            style={{ bottom: "var(--nexus-audio-bottom, 1rem)", right: "var(--nexus-audio-right, 1rem)" }}
            className="fixed z-[90] flex max-w-[calc(100vw/var(--nexus-display-scale,1)-var(--nexus-audio-right,1rem)-0.75rem)] items-center gap-3 rounded-lg border border-cyan-500/30 bg-slate-900/95 px-3 py-2 shadow-[0_0_18px_rgba(34,211,238,0.15)] backdrop-blur"
        >
            <button
                onClick={() => onToggle(item)}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-cyan-500/40 text-cyan-300 transition hover:bg-cyan-500/20"
                title={playing ? "Pause" : "Play"}
                aria-label={playing ? "Pause" : "Play"}
            >
                {playing ? <Pause size={14} /> : <Play size={14} className="ml-0.5" />}
            </button>
            <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                    <Volume2 size={11} className={playing ? "text-cyan-400 animate-pulse" : "text-cyan-400/60"} />
                    <span className="max-w-[190px] truncate text-[10px] font-bold uppercase tracking-wider text-cyan-300">
                        {item.name}
                    </span>
                </div>
                <div
                    className="mt-1.5 h-1 w-[220px] max-w-full cursor-pointer rounded-full bg-slate-700/70"
                    onClick={(e) => {
                        if (duration <= 0) return;
                        const rect = e.currentTarget.getBoundingClientRect();
                        onSeek(((e.clientX - rect.left) / rect.width) * duration);
                    }}
                    role="slider"
                    aria-label="Seek"
                    aria-valuemin={0}
                    aria-valuemax={Math.round(duration)}
                    aria-valuenow={Math.round(currentTime)}
                >
                    <div className="h-1 rounded-full bg-cyan-400/80" style={{ width: `${progress}%` }} />
                </div>
                <div className="mt-0.5 text-[9px] tabular-nums text-slate-400">
                    {formatAudioClock(currentTime)} / {formatAudioClock(duration)}
                </div>
            </div>
            <button
                onClick={onStop}
                className="rounded p-1 text-slate-500 transition hover:bg-red-500/20 hover:text-red-400"
                title="Stop and dismiss"
                aria-label="Stop and dismiss"
            >
                <X size={12} />
            </button>
        </div>
    );
}
