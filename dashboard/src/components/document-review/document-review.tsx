"use client";

/**
 * Shared reviewer for every registered deliverable: Markdown and text, code,
 * JSON, HTML prototypes, SVG, images, video, audio, PDF and design packages
 * (contract docs/contracts/review-media-and-design-packages.md).
 *
 * Layout (desktop): a compact header with the document's identity, status,
 * revision and actions; a navigator rail (headings for text, comment markers
 * for media); the stage, which is the viewer for the media type or the editor
 * when editing; and the review rail with the decision, the comment thread and
 * Finish review. On the phone the header scrolls away, the rails become drawers opened from a fixed bottom bar, and the composer a
 * bottom sheet.
 *
 * Every piece of review state lives on the server: comments and the summary
 * save as they are entered (with a visible saving / saved / failed state and
 * retry), so a draft survives refresh and other devices. "Finish review"
 * creates one durable submission and shows its delivery state truthfully.
 * Editing (text media only) writes a new revision through the server; it is
 * the one way this page changes the document, and it never changes a
 * decision: the new revision needs its own.
 *
 * The page always opens on the latest registered revision. The reviewed
 * revision stays one explicit click away and its comments stay attached to it.
 * The latest version is marked as such and shows only the comments written on
 * it; an earlier version is labelled as not the latest.
 */

import { Breadcrumbs } from "@/components/breadcrumbs";
import { PresentDocumentButton } from "@/components/presentation/presentation-controller";
import { OPEN_DOCUMENT_REFRESH_MS, rememberOpenDocument } from "@/lib/presentation-open-document";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import Link from "next/link";
import {
    AlertTriangle,
    Check,
    CheckCircle2,
    Clock,
    CornerDownRight,
    Download,
    FileCheck2,
    FileCode,
    FileText,
    History as HistoryIcon,
    ListTree,
    Loader2,
    MessageSquare,
    MessageSquarePlus,
    Pencil,
    RefreshCw,
    Send,
    ShieldCheck,
    Trash2,
    X,
    XCircle,
} from "lucide-react";
import {
    addComment,
    assetUrl,
    clearDecisionAnswer,
    deleteComment,
    finishReview,
    formatSeconds,
    getDocument,
    getDocumentHistory,
    getReview,
    getSubmission,
    mediaLabel,
    mediaTypeOf,
    newClientId,
    openReview,
    replacementStateLabel,
    rawDocumentUrl,
    retryDelivery,
    saveDecisionAnswer,
    saveEdit,
    saveSummary,
    setCommentResolved,
    updateComment,
    DocumentApiError,
    MEDIA_COMMENT_KINDS,
    type CommentKind,
    type DecisionAnswer,
    type DocumentResponse,
    type MediaAnchor,
    type MediaType,
    type Region,
    type ReviewComment,
    type ReviewView,
    type RevisionAsset,
    type RevisionMeta,
    type SubmissionView,
} from "@/lib/document-review";
import { readReviewDraft, reconcileReviewDraft, writeReviewDraft, REVIEW_DRAFT_MAX_RECOVERED, type ComposerDraft, type RecoveredDraft, type RecoveredReason, type ReviewDraft } from "@/lib/review-drafts";
import { blockElementId, excerpt, extractOutline, quoteLines } from "@/lib/document-outline";
import { REVIEW_TAP_TARGETS } from "@/lib/review-tap-targets";
import { CONFIRM_ON_THIS_MAC, confirmsOnThisMac } from "@/lib/local-operator-session";
import { suggestionHighlight } from "@/lib/suggestion-highlight";
import { useDraftWriter } from "@/hooks/use-draft-writer";
import { useInlineSuggestions, InlineSuggestionControls, InlineSuggestionApplications, InlineCommentConversion } from "./inline-suggestions";
import { DocumentMarkdown, type BlockRef } from "./document-markdown";
import { DecisionCard, ReplacementDetail } from "./decision-card";
import { ReviewRequirements } from "./review-requirements";
import { DocumentChoices, StaleAnswersNotice } from "./document-choices";
import { choicesView, unsendableDraftAnswers } from "@/lib/document-choices";
import { OutgoingCard } from "./outgoing-card";
import { NamedAsReplacedNotice, ReplacesPanel, RetirementBanner } from "./retirement-panel";
import { ArchiveBanner, ArchivedRecordsNotice } from "./archive-panel";
import { DocumentStatusBadge } from "./deliverable-row";
import { HumanBriefBlock } from "@/components/human-brief";
import { briefFromMetadata } from "@/lib/human-brief";
import { EvidenceDrawer, type LoadStates } from "./evidence-drawer";
import { MediaIcon, mediaTone } from "./viewers/media-icon";
import { ImageViewer, type ImagePin } from "./viewers/image-viewer";
import { VideoViewer, type TimeMarker } from "./viewers/video-viewer";
import { PdfViewer, type PageMarker } from "./viewers/pdf-viewer";
import { PrototypeViewer, type PointPin } from "./viewers/prototype-viewer";
import { DesignPackageViewer } from "./viewers/design-package-viewer";
import { TextEditor } from "./viewers/text-editor";

const SUBMISSION_POLL_MS = 3000;
const SUMMARY_DEBOUNCE_MS = 700;

type SaveStatus = { state: "idle" | "saving" | "saved" | "error"; message?: string; retry?: () => void };

interface Composer {
    clientId: string;
    kind: CommentKind;
    block?: BlockRef;
    quote?: string;
    selection?: string;
    anchor?: MediaAnchor;
    /** Human label for a media anchor ("S1 Statement · 1a · light", "0:42"). */
    label?: string;
    parentId?: string;
    text: string;
    error?: string;
    saving: boolean;
    /** The revision whose content the anchor refers to, captured when the composer opened. */
    revisionId: string | null;
    /** Put back from this browser's storage after a reload; nothing is saved until "Save comment". */
    restored?: boolean;
    /**
     * A saved comment with this text at this place, found on an API that reports no client ids, so the server
     * could not confirm it is this draft's own save: the reader decides whether to cancel or save.
     */
    sameAs?: string;
}

function formatWhen(iso: string | null | undefined): string {
    if (!iso) return "";
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

function messageOf(err: unknown): string {
    if (err instanceof DocumentApiError) return err.message;
    return err instanceof Error ? err.message : "Request failed";
}

/**
 * Refusals that mean the version on screen no longer takes review actions (contract §12): the tab is stale, replacement
 * work was accepted, the round was closed as superseded, or the current revision is not ready. Nothing was recorded on
 * any of them, so the page reloads and shows the document as it is now; the reader's unsaved text stays where it is.
 */
function closedByVersion(err: unknown): boolean {
    return err instanceof DocumentApiError && ["stale_revision", "replacement_in_progress", "review_superseded", "revision_not_ready"].includes(err.code ?? "");
}

/** What a stored composer draft was written for, in the words the composer header used. */
function draftLabel(c: ComposerDraft): string {
    if (c.parent_id) return c.label ?? "Reply";
    if (c.kind === "passage" && c.block) return c.block.start === c.block.end ? `Comment on line ${c.block.start}` : `Comment on lines ${c.block.start}–${c.block.end}`;
    if (c.kind === "document") return "Note about the whole document";
    return `Comment on ${c.label ?? c.kind}`;
}

function recoveredReasonText(reason: RecoveredReason): string {
    switch (reason) {
        case "revision": return "written for an earlier revision of this document and not moved to the current one";
        case "review": return "written for a review that has since been finished or superseded";
        case "parent": return "a reply to a comment that is no longer in this review";
        default: return "an edit of a comment that has since changed or been removed";
    }
}

function commentLabel(comment: ReviewComment): string {
    if (MEDIA_COMMENT_KINDS.has(comment.kind)) return comment.target_label || comment.anchor_target?.asset_key || comment.kind;
    if (comment.kind !== "passage" || !comment.start_line) return "Whole document";
    return comment.start_line === comment.end_line ? `Line ${comment.start_line}` : `Lines ${comment.start_line}–${comment.end_line}`;
}

function AnchorChip({ comment, changed }: { comment: ReviewComment; changed: boolean }) {
    if (!changed || comment.kind === "document") return null;
    const state = comment.anchor?.state;
    if (state === "orphaned") {
        return <span className="rounded-full border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 text-[10px] text-rose-200">{comment.kind === "passage" ? "passage no longer in current revision" : "asset no longer in current revision"}</span>;
    }
    if (state === "moved") {
        return <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-200">{comment.kind === "passage" ? `now at line ${comment.anchor?.current_start_line}` : `now ${comment.anchor?.current_asset_key}`}</span>;
    }
    return null;
}

/** The delivery outcome is still open: queued, relaying, or failed with an automatic retry scheduled. */
function deliveryPending(submission: SubmissionView): boolean {
    const status = submission.delivery_status;
    return status === "queued" || status === "relaying" || (status === "failed" && Boolean(submission.next_attempt_at));
}

function DeliveryBadge({ submission }: { submission: SubmissionView }) {
    const status = submission.delivery_status;
    if (status === "delivered") {
        return <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-200"><CheckCircle2 size={12} /> Praxis notified</span>;
    }
    if (status === "failed") {
        if (submission.next_attempt_at) return <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold text-amber-200"><RefreshCw size={12} /> Delivery failed · retry scheduled</span>;
        return <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 text-[11px] font-semibold text-rose-200"><XCircle size={12} /> Delivery failed</span>;
    }
    return <span className="inline-flex items-center gap-1 rounded-full border border-cyan-500/40 bg-cyan-500/10 px-2 py-0.5 text-[11px] font-semibold text-cyan-200"><Clock size={12} /> {status === "relaying" ? "Delivering to Praxis…" : "Queued for delivery"}</span>;
}

/** Numbered pins per asset for the media viewers, from the comments that carry a media anchor. */
function pinsFor(comments: ReviewComment[]) {
    const byAsset: Record<string, (ImagePin & { point?: { x: number; y: number } | null; viewport?: string | null })[]> = {};
    const time: Record<string, TimeMarker[]> = {};
    const pages: Record<string, PageMarker[]> = {};
    let index = 0;
    for (const comment of comments) {
        if (comment.parent_id || !MEDIA_COMMENT_KINDS.has(comment.kind) || !comment.anchor_target) continue;
        index += 1;
        const anchor = comment.anchor_target as Record<string, unknown> & { asset_key: string };
        const key = anchor.asset_key;
        const base = { id: comment.id, index, label: comment.body, resolved: comment.resolved };
        if (comment.kind === "time") {
            (time[key] ||= []).push({ ...base, t_start: Number(anchor.t_start), t_end: typeof anchor.t_end === "number" ? anchor.t_end : null });
        } else if (comment.kind === "page") {
            (pages[key] ||= []).push({ ...base, page: Number(anchor.page) });
        } else if (comment.kind === "point") {
            (byAsset[key] ||= []).push({ ...base, point: { x: Number(anchor.x), y: Number(anchor.y) }, viewport: typeof anchor.viewport === "string" ? anchor.viewport : null });
        } else if (comment.kind === "screen") {
            (byAsset[key] ||= []).push({ ...base, region: (anchor.region as Region | undefined) ?? null, point: anchor.region ? null : { x: 0.02, y: 0.02 } });
        } else {
            (byAsset[key] ||= []).push({ ...base, region: { x: Number(anchor.x), y: Number(anchor.y), w: Number(anchor.w), h: Number(anchor.h) } });
        }
    }
    const indexOf: Record<string, number> = {};
    for (const list of [...Object.values(byAsset), ...Object.values(time), ...Object.values(pages)]) for (const pin of list) indexOf[pin.id] = pin.index;
    return { byAsset, time, pages, indexOf };
}

function PlainText({ content, mono, onLine, counts, selected }: { content: string; mono: boolean; onLine?: (line: number) => void; counts: Record<number, number>; selected: BlockRef | null }) {
    const lines = content.split("\n");
    return (
        <div className={`overflow-x-auto rounded-xl border border-slate-800 bg-slate-950 ${mono ? "font-mono text-xs leading-6" : "text-sm leading-7"} text-slate-200`} data-plain-text="">
            {lines.map((line, i) => {
                const n = i + 1;
                const count = counts[n] || 0;
                return (
                    <div key={n} id={blockElementId(n)} data-review-block="" data-block-start={n} data-block-end={n} className={`group flex ${selected?.start === n ? "bg-cyan-500/10" : count ? "bg-amber-500/5" : ""}`}>
                        {/* The line-number gutter is sized by the line it numbers (WCAG 2.5.8's line-height exception), so the
                            review surface's 44px floor leaves it out ([data-line-gutter], lib/review-tap-targets): a 44px row
                            per line spread a code file to twice its length on a phone. It is 48px wide and grows with wraps. */}
                        <button type="button" onClick={() => onLine?.(n)} disabled={!onLine} aria-label={`Comment on line ${n}`} data-block-comment-button="" data-line-gutter="" className={`w-12 shrink-0 select-none border-r border-slate-800 pr-2 text-right text-[11px] ${count ? "text-amber-200" : "text-slate-600"} ${onLine ? "hover:text-cyan-200" : ""}`}>
                            {count ? `${n} ·${count}` : n}
                        </button>
                        <pre className="min-w-0 flex-1 whitespace-pre-wrap break-words px-3">{line || " "}</pre>
                    </div>
                );
            })}
        </div>
    );
}

export interface DocumentReviewPageProps {
    documentId: string;
    /** Test hook: shorten the delivery poll and summary autosave timers. */
    timings?: { pollMs?: number; summaryDebounceMs?: number };
}

export function DocumentReviewPage({ documentId, timings }: DocumentReviewPageProps) {
    const pollMs = timings?.pollMs ?? SUBMISSION_POLL_MS;
    const summaryDebounceMs = timings?.summaryDebounceMs ?? SUMMARY_DEBOUNCE_MS;
    const [data, setData] = useState<DocumentResponse | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    /** Why a review action was refused by the version lifecycle (a stale tab, accepted replacement work); shown until dismissed, since the reload that follows clears loadError. */
    const [versionNotice, setVersionNotice] = useState<string | null>(null);
    const [review, setReview] = useState<ReviewView | null>(null);
    const [submission, setSubmission] = useState<SubmissionView | null>(null);
    /** current: the latest revision; pinned: the earlier revision the review covers; older: another earlier revision opened for its executor comments. */
    const [viewRevision, setViewRevision] = useState<"current" | "pinned" | "older">("current");
    /** An earlier revision holding executor comments but not the review, read when "View earlier version" opens it. */
    const [olderView, setOlderView] = useState<{ revision: RevisionMeta; content: string } | null>(null);
    const [earlierError, setEarlierError] = useState<string | null>(null);
    const [showSource, setShowSource] = useState(false);
    const [editing, setEditing] = useState(false);
    const [evidenceOpen, setEvidenceOpen] = useState(false);
    const [loadStates, setLoadStates] = useState<LoadStates>({});
    const [composer, setComposer] = useState<Composer | null>(null);
    const [summary, setSummary] = useState("");
    const [summaryStatus, setSummaryStatus] = useState<SaveStatus>({ state: "idle" });
    const [commentStatus, setCommentStatus] = useState<SaveStatus>({ state: "idle" });
    const [editingComment, setEditingComment] = useState<{ id: string; text: string; base: string; saving: boolean; error?: string } | null>(null);
    /** Unsaved text from before a reload whose binding no longer holds; shown until the reader places or discards it. */
    const [recovered, setRecovered] = useState<RecoveredDraft[]>([]);
    const [summaryRestored, setSummaryRestored] = useState(false);
    /** Drafts are written to storage only once the stored draft for this document has been reconciled, so the empty initial state never wipes it. */
    const [draftPhase, setDraftPhase] = useState<"pending" | "ready">("pending");
    const [finishOpen, setFinishOpen] = useState(false);
    const [finishing, setFinishing] = useState(false);
    const [finishError, setFinishError] = useState<string | null>(null);
    // Robert's approve checkbox, sent with Finish review: it approves the version he reviewed and keeps his note (task 282c64fa).
    const [approveAtFinish, setApproveAtFinish] = useState(false);
    const [retrying, setRetrying] = useState(false);
    const [outlineOpen, setOutlineOpen] = useState(false);
    const [reviewOpen, setReviewOpen] = useState(false);
    const [selected, setSelected] = useState<BlockRef | null>(null);
    const [selectedComment, setSelectedComment] = useState<string | null>(null);
    const [focusAsset, setFocusAsset] = useState<string | null>(null);
    const [seekTo, setSeekTo] = useState<number | null>(null);
    const [requestedPage, setRequestedPage] = useState<number | null>(null);
    const [linkCopied, setLinkCopied] = useState(false);
    /** The sticky header's height: the rails stick just below it, at the spot they start from, so their bottom edge never moves. */
    const [headerHeight, setHeaderHeight] = useState<number | null>(null);
    const headerRef = useCallback((el: HTMLElement | null) => {
        if (!el) return;
        const measure = () => setHeaderHeight(el.offsetHeight);
        measure();
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, []);
    /**
     * Desktop rails stick only when the window leaves them their 8rem minimum between the header and the floating
     * controls. A shorter window (the screenshot's 389px at 125% or 150%) would push the floor of a sticky rail under
     * the mini player, so they scroll with the page instead (QA round 1 of task 7fe1005f).
     */
    const [railsFlow, setRailsFlow] = useState(false);
    /**
     * How far the rail columns reach past the grid, down to the top of the floating controls' reserve. Below the grid the
     * page still has its bottom padding and the site footer, and a sticky rail cannot outlast its column: at the end of the
     * page the rails rode up under the header by that much (69px at 100%, Robert's screenshot of task 3f8d291a). Body units.
     */
    const [railTail, setRailTail] = useState(0);
    const gridRef = useRef<HTMLDivElement | null>(null);
    useEffect(() => {
        if (headerHeight === null) return;
        const root = window.document.documentElement;
        const check = () => {
            // Body units, like the header height and the reserve: the window is divided by the display scale.
            const zoom = parseFloat(getComputedStyle(window.document.body).zoom) || 1;
            const rem = parseFloat(getComputedStyle(root).fontSize) || 16;
            const reserve = parseFloat(getComputedStyle(root).getPropertyValue("--nexus-floating-bottom")) || 6 * rem;
            setRailsFlow(root.clientHeight / zoom - (headerHeight + 1.25 * rem) - reserve < 8 * rem);
            // The page scroller and client rects are window px (outside the body zoom); padding and the reserve are body units.
            const grid = gridRef.current;
            if (grid) {
                const below = (root.scrollHeight - (grid.getBoundingClientRect().bottom + window.scrollY)) / zoom;
                setRailTail(Math.max(0, Math.round(below + (parseFloat(getComputedStyle(grid).paddingBottom) || 0) - reserve)));
            }
        };
        check();
        window.addEventListener("resize", check);
        // The footer and the page padding below the grid settle after the first paint, and the grid itself grows and
        // shrinks without the body changing height on a short page (the layout's min-height holds it), so watch both.
        const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(check);
        resize?.observe(window.document.body);
        if (gridRef.current) resize?.observe(gridRef.current);
        // lib/floating-controls republishes the reserve on <html>; the display scale arrives on <body>.
        const observer = new MutationObserver(check);
        observer.observe(root, { attributes: true, attributeFilter: ["style"] });
        observer.observe(window.document.body, { attributes: true, attributeFilter: ["style"] });
        return () => {
            window.removeEventListener("resize", check);
            observer.disconnect();
            resize?.disconnect();
        };
    }, [headerHeight]);
    const summaryTimer = useRef<number | null>(null);
    const summaryDirty = useRef(false);
    /** Phone: the review drawer was closed to make room for the composer; reopen it when the composer closes. */
    const reopenDrawer = useRef(false);
    const reviewRef = useRef<ReviewView | null>(null);
    reviewRef.current = review;

    const dataRef = useRef(data);
    dataRef.current = data;
    const documentIdRef = useRef(documentId);
    documentIdRef.current = documentId;
    const loadSequence = useRef(0);
    /** The document whose stored draft has been reconciled; a composer left over from another id is never written under this one. */
    const draftRestoredFor = useRef<string | null>(null);
    const scheduleDraft = useDraftWriter<ReviewDraft>(documentId, (id, record) => { writeReviewDraft(id, record); });
    /** Whether this page owns the stored draft (it wrote one, or reconciled its own); only then may an empty state clear storage. */
    const ownsDraft = useRef(false);
    /** Bumps when a comment or summary write is applied locally; a read that started before it must not replace the review with its older copy. */
    const writeSequence = useRef(0);
    const load = useCallback(async (onlyNewRevision = false) => {
        const sequence = ++loadSequence.current;
        const writesBefore = writeSequence.current;
        try {
            const response = await getDocument(documentId);
            if (documentId !== documentIdRef.current || sequence !== loadSequence.current) return;
            if (onlyNewRevision && response.revision?.id === dataRef.current?.revision?.id) {
                if (JSON.stringify(response.inline_comments) !== JSON.stringify(dataRef.current?.inline_comments)) setData(prev => prev ? {...prev, inline_comments: response.inline_comments} : prev);
                return;
            }
            setData(response);
            setLoadError(null);
            // A comment or summary write landed while this read was in flight: the read's copy of the review predates it.
            if (writeSequence.current !== writesBefore) return;
            const current = reviewRef.current;
            if (response.review && (!current || current.id === response.review.id || current.status === "submitted")) {
                setReview(response.review);
                setSubmission(response.review.submission);
                if (!summaryDirty.current) setSummary(response.review.summary || "");
            }
        } catch (err) {
            if (documentId === documentIdRef.current && sequence === loadSequence.current) setLoadError(messageOf(err));
        }
    }, [documentId]);

    useEffect(() => {
        // Every document opens on its latest revision, also when the route reuses this page for another id.
        setViewRevision("current");
        setOlderView(null);
        setEarlierError(null);
        setEditing(false);
        setLoadStates({});
        // Nothing of a previous document may carry over: its review, submission, unsaved text, selection or pending summary save.
        if (summaryTimer.current) { window.clearTimeout(summaryTimer.current); summaryTimer.current = null; }
        reviewRef.current = null;
        summaryDirty.current = false;
        // The stored draft is reconciled again once this document's own read lands, also on a quick return to it.
        draftRestoredFor.current = null;
        setReview(null);
        setSubmission(null);
        setComposer(null);
        setEditingComment(null);
        setSummary("");
        setSummaryStatus({ state: "idle" });
        setCommentStatus({ state: "idle" });
        setSelected(null);
        setSelectedComment(null);
        setFinishOpen(false);
        setFinishError(null);
        setRecovered([]);
        setSummaryRestored(false);
        setVersionNotice(null);
        setDraftPhase("pending");
        void load();
    }, [load]);

    // Delivery state polling while the outcome is still open.
    useEffect(() => {
        if (!review || review.status !== "submitted" || !submission) return;
        if (!deliveryPending(submission)) return;
        const timer = window.setInterval(async () => {
            try { setSubmission(await getSubmission(review.id)); } catch { /* keep the last known state; the next tick retries */ }
        }, pollMs);
        return () => window.clearInterval(timer);
    }, [review, submission, pollMs]);

    // Executor findings can arrive while the human's own draft remains open.
    useEffect(() => {
        if (review?.status !== "draft" || editing) return;
        let active = true;
        const refresh = async () => {
            try {
                const response = await getDocument(documentId);
                if (active && response.revision?.id === dataRef.current?.revision?.id && JSON.stringify(response.inline_comments) !== JSON.stringify(dataRef.current?.inline_comments)) {
                    setData(prev => prev ? {...prev, inline_comments: response.inline_comments} : prev);
                }
            } catch { /* Existing findings and drafts remain available until the next refresh. */ }
        };
        const timer = window.setInterval(refresh, timings?.pollMs ?? 15_000);
        window.addEventListener("focus", refresh);
        return () => { active = false; window.clearInterval(timer); window.removeEventListener("focus", refresh); };
    }, [documentId, review?.status, editing, timings?.pollMs]);

    // Keep discovering new revisions, without replacing an unfinished review. A superseded round polls too: its document
    // is getting a new version, and the page should show that version (and reopen review) when it is ready.
    useEffect(() => {
        if (review && review.status === "draft") return;
        if (editing) return;
        const refresh = () => { if (!summaryDirty.current) void load(true); };
        const timer = window.setInterval(refresh, timings?.pollMs ?? 15_000);
        window.addEventListener("focus", refresh);
        return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); };
    }, [load, review?.status, timings?.pollMs, editing]);

    const doc = data?.document ?? null;
    const mediaType: MediaType = mediaTypeOf(data);
    const currentContent = data?.content ?? "";
    const documentChanged = Boolean(review?.document_changed);
    const showingPinned = documentChanged && viewRevision === "pinned" && typeof review?.pinned_content === "string";
    const showingOlder = !showingPinned && viewRevision === "older" && olderView !== null && olderView.revision.id !== data?.revision?.id;
    /** An earlier revision is on screen (the reviewed one or another), never the latest: labelled so, read-only for decisions. */
    const showingEarlier = showingPinned || showingOlder;
    const shownContent = showingPinned ? (review?.pinned_content as string) : showingOlder ? olderView.content : currentContent;
    const shownRevision = showingPinned ? review?.pinned_revision ?? null : showingOlder ? olderView.revision : data?.revision ?? null;
    /** New comments go on the revision the review covers, and only while that revision is on screen. */
    const onReviewRevision = showingPinned || (!documentChanged && !showingOlder);
    const reviewedHash = review?.pinned_revision?.content_hash.slice(0, 8) ?? "?";
    const shownHash = shownRevision?.content_hash.slice(0, 8) ?? "?";
    const latestHash = data?.revision?.content_hash.slice(0, 8) ?? "?";
    // Version lifecycle (contract §12): while a new version is being produced, or the current revision is not ready, this
    // version takes no review actions. A round the server closed as `superseded` stays readable with its comments but takes
    // no edits. An API that predates the field is reviewable.
    const reviewable = data?.reviewable ? data.reviewable.ok : true;
    const replacement = data?.replacement ?? null;
    const superseded = review?.status === "superseded";
    const isDraft = (!review || review.status === "draft") && reviewable;
    const canAnnotate = isDraft && onReviewRevision && !showSource && !editing;
    const roundBadge = superseded
        ? { key: "superseded", text: "Superseded", tone: "border-slate-700 bg-slate-800/40 text-slate-400" }
        : !review || review.status === "draft"
            ? reviewable
                ? { key: "draft", text: "Draft", tone: "border-amber-500/40 bg-amber-500/10 text-amber-200" }
                : { key: "closed", text: review ? "Closed to changes" : "Not open", tone: "border-slate-700 bg-slate-800/40 text-slate-400" }
            : { key: "finished", text: "Finished", tone: "border-emerald-500/40 bg-emerald-500/10 text-emerald-200" };
    // The last attempt's failure or cancellation is worth showing while the document is still at the version it was meant to
    // replace, and while its unaccepted bytes are the current revision (the version is then closed until a recovery delivers).
    const closedByFailure = data?.reviewable?.reason === "replacement_failed";
    const showReplacement = Boolean(replacement && (replacement.open || closedByFailure || ((replacement.state === "failed" || replacement.state === "cancelled") && (replacement.base_revision_id === data?.revision?.id || replacement.result_revision_id === data?.revision?.id))));
    // The decisions card (task 50aa5747): answerable on the latest version, on a draft round pinned to it.
    const choices = choicesView({ decisions: data?.decision_items, review, currentRevisionId: data?.revision?.id ?? null, showingEarlier, reviewable });
    const draftAnswers = review?.status === "draft" ? review.decision_answers ?? [] : [];
    // Saved answers Finish would refuse (QA repair): an earlier version's, or ones whose decision changed or went.
    const unsendable = unsendableDraftAnswers(review, data?.decision_items, data?.revision?.id ?? null);
    const sendableCount = draftAnswers.length - unsendable.length;
    const onEarlierVersion = unsendable.length > 0 && unsendable.every((s) => s.reason === "revision_changed");
    // The open card shows its own decisions' stale answers inline (answer again or clear); the rest need a notice of their own.
    const listedInCard = (decisionId: string) => choices?.state === "open" && choices.showItems && Boolean(data?.decision_items?.items.some((item) => item.id === decisionId));
    const answerAgain = unsendable.some((s) => listedInCard(s.decision_id));
    const staleOutsideCard = onEarlierVersion ? [] : unsendable.filter((s) => !listedInCard(s.decision_id));
    const textual = ["markdown", "text", "code", "json", "html", "svg", "design"].includes(mediaType);
    const assets: RevisionAsset[] = useMemo(() => {
        const list = data?.assets ?? [];
        if (list.length) return list;
        return doc && data?.revision ? [{ asset_key: "primary", role: "primary", path: doc.path, media_type: mediaType, mime_type: data.mime_type ?? "text/markdown", byte_length: data.revision.byte_length, content_hash: data.revision.content_hash, label: doc.path.split("/").pop() ?? "primary", direction: null, appearance: null, viewport: null, state: null, before_asset_key: null, order: -1, width: data.revision.width ?? null, height: data.revision.height ?? null }] : [];
    }, [data, doc, mediaType]);
    const primary = assets.find((a) => a.asset_key === "primary") ?? null;
    const outline = useMemo(() => (mediaType === "markdown" ? extractOutline(shownContent) : []), [shownContent, mediaType]);
    const currentRevisionId = data?.revision?.id ?? null;
    // The latest version starts with a clean slate (task 381916df): only comments written on the revision on screen show,
    // in the rail, the phone drawer and its count, and as markers. Comments written on an earlier revision are never
    // changed or removed; they stay with that revision, which is one click away ("View earlier version") and in History.
    const comments = useMemo(() => {
        const own = showingPinned || (!showingEarlier && !documentChanged) ? review?.comments ?? [] : [];
        const inline = (data?.inline_comments ?? []).filter(c => showingEarlier ? c.revision_id === shownRevision?.id : !c.historical && (!c.revision_id || c.revision_id === currentRevisionId));
        const all = [...own, ...inline].filter((c,index,items)=>items.findIndex(other=>other.id===c.id)===index);
        const converted = new Set(all.map(c=>c.source_comment_id).filter(Boolean));
        return all.filter(c=>!converted.has(c.id)).map(c=>c.source_comment_id ? {...c,source_comment:all.find(source=>source.id===c.source_comment_id)} : c);
    }, [review?.comments, data?.inline_comments, showingPinned, showingEarlier, documentChanged, shownRevision?.id, currentRevisionId]);
    /** The earlier revision the review covers can be opened in place, with its comments. */
    const canViewEarlier = documentChanged && typeof review?.pinned_content === "string";
    /** Earlier revisions that hold comments kept off the latest version: the reviewed one first, then any with executor comments. */
    const earlierTargets = useMemo(() => {
        const ids: string[] = [];
        if (canViewEarlier && review) ids.push(review.revision_id);
        for (const c of data?.inline_comments ?? []) if (c.revision_id && c.revision_id !== currentRevisionId && !ids.includes(c.revision_id)) ids.push(c.revision_id);
        return ids;
    }, [canViewEarlier, review, data?.inline_comments, currentRevisionId]);
    /** On the latest version, the review belongs to an earlier revision: it is pointed to, its comments are not shown. */
    const earlierReview = Boolean(review) && documentChanged && !showingEarlier;
    /** The review is not on the revision on screen: its summary and comment count stay with its own revision (delivery status does not). */
    const reviewOffScreen = Boolean(review) && !showingPinned && (documentChanged || showingOlder);
    /** On an earlier version, another earlier revision that also holds comments, if any. */
    // Steps through every earlier revision with comments in order and wraps around, so each one is reachable (QA round 1:
    // picking "the first one that is not on screen" bounced between the first two and never reached a third).
    const earlierIndex = showingEarlier && shownRevision ? earlierTargets.indexOf(shownRevision.id) : -1;
    const nextEarlier = showingEarlier && earlierTargets.length > 1
        ? earlierTargets[(earlierIndex + 1) % earlierTargets.length] ?? null
        : showingEarlier && earlierTargets.length === 1 && earlierIndex === -1 ? earlierTargets[0] : null;
    /**
     * Opens an earlier revision with its comments. The reviewed revision comes with the review; any other one (executor
     * comments only) is read on demand: its metadata from History and, for text media, its exact bytes. Reading only.
     */
    const openEarlier = async (revisionId: string) => {
        setEarlierError(null);
        if (canViewEarlier && review?.revision_id === revisionId) { setViewRevision("pinned"); return; }
        const forDocument = documentId;
        try {
            const [history, content] = await Promise.all([
                getDocumentHistory(forDocument),
                textual
                    ? fetch(rawDocumentUrl(forDocument, { revision: revisionId }), { cache: "no-store" }).then((res) => {
                        if (!res.ok) throw new Error(`The earlier version could not be read (HTTP ${res.status}).`);
                        return res.text();
                    })
                    : Promise.resolve(""),
            ]);
            if (forDocument !== documentIdRef.current) return;
            const revision = [...history.revisions, ...(history.drafts ?? [])].find((r) => r.id === revisionId);
            if (!revision) throw new Error("That earlier version is not in this document's history.");
            setOlderView({ revision, content });
            setViewRevision("older");
        } catch (err) {
            if (forDocument === documentIdRef.current) setEarlierError(messageOf(err));
        }
    };
    const suggestions = useInlineSuggestions(documentId, comments, load);
    const sourceSelection = useMemo(() => {
        const comment=comments.find(c=>c.id===selectedComment);
        if(!comment?.suggestion)return {target:null,reason:null};
        const detail=comment.agent_review_id ? suggestions.details[comment.agent_review_id] : null;
        return suggestionHighlight(comment,shownContent,shownRevision?.id??null,detail?{revisionId:detail.revision.id,content:detail.revision.content}:undefined);
    },[comments,selectedComment,shownContent,shownRevision?.id,suggestions.details]);
    const sourceHighlight = useMemo(() => sourceSelection.target, [sourceSelection.target?.start,sourceSelection.target?.end,sourceSelection.target?.original]);
    const [highlightSelectionSerial,setHighlightSelectionSerial]=useState(0);
    useEffect(() => {
        if(!sourceHighlight)return;
        const target=window.document.querySelector<HTMLElement>("[data-stage] [data-suggestion-highlight]");
        if(target){target.style.scrollMarginTop="calc(var(--review-rail-top, 6rem) + 1rem)";target.scrollIntoView({behavior:"smooth",block:"start"});}
    },[sourceHighlight,highlightSelectionSerial,shownRevision?.id]);

    const roots = comments.filter((c) => !c.parent_id).sort((a,b) => {
        const rank = (c: ReviewComment) => c.kind === "document" ? 0 : c.historical && c.anchor?.state === "orphaned" ? 3 : c.kind === "passage" ? 1 : 2;
        return rank(a)-rank(b) || (a.anchor?.current_start_line ?? a.start_line ?? Number.MAX_SAFE_INTEGER)-(b.anchor?.current_start_line ?? b.start_line ?? Number.MAX_SAFE_INTEGER) || (a.suggestion?.start ?? 0)-(b.suggestion?.start ?? 0);
    });
    const repliesOf = (id: string) => comments.filter((c) => c.parent_id === id || (comments.find(root=>root.id===id)?.source_comment_id && c.parent_id === comments.find(root=>root.id===id)?.source_comment_id));
    const passageComments = useMemo(() => comments.filter((c) => c.kind === "passage"), [comments]);
    const mediaComments = comments.filter((c) => MEDIA_COMMENT_KINDS.has(c.kind) && !c.parent_id);
    const documentNotes = comments.filter((c) => c.kind === "document" && !c.parent_id);
    const commentCounts = useMemo(() => {
        const counts: Record<number, number> = {};
        for (const comment of passageComments) {
            const line = comment.agent_review_id && !showingEarlier ? (comment.anchor?.state === "orphaned" ? null : comment.anchor?.current_start_line ?? comment.start_line) : showingEarlier || !documentChanged ? comment.start_line : comment.anchor?.current_start_line ?? null;
            if (line) counts[line] = (counts[line] || 0) + 1;
        }
        return counts;
    }, [passageComments, showingEarlier, documentChanged]);
    const pins = useMemo(() => pinsFor(comments), [comments]);
    const directions = data?.manifest?.directions ?? [];
    const selectedDirection = data?.current_decision?.applies_to_current_revision && data.current_decision.decision === "approve" ? data.current_decision.selection?.direction ?? null : null;
    // The checkbox approves this exact version at finish. Where the server could only refuse that, the panel says why instead of offering it.
    const approvalBlocked = data?.review_status === "reference" ? "reference" as const
        : documentChanged ? "changed" as const
        : directions.length >= 2 && !selectedDirection ? "direction" as const
        : null;
    const approving = approveAtFinish && !approvalBlocked;
    const mediaLoad = useCallback((assetKey: string, state: "loaded" | "failed") => setLoadStates((prev) => (prev[assetKey] === state ? prev : { ...prev, [assetKey]: state })), []);

    // Once per document, after its first read: put back the text this browser was holding when the page last went
    // away (a full reload of the dev server, a crash, a closed tab), but only where its binding still holds. Anything
    // written for another revision, a finished review or a vanished comment is kept as recovered text for the reader
    // to place; nothing is saved by restoring (task 1390fc34).
    useEffect(() => {
        if (!data || data.document.id !== documentId || draftRestoredFor.current === documentId) return;
        draftRestoredFor.current = documentId;
        const stored = readReviewDraft(documentId);
        const kept: RecoveredDraft[] = [];
        if (stored) {
            const plan = reconcileReviewDraft(stored, {
                document_id: documentId,
                revision_id: data.revision?.id ?? null,
                reviewer_id: data.viewer?.id ?? null,
                inline_comments: data.inline_comments,
                review: review ? { id: review.id, status: review.status, summary: review.summary || "", comments: review.comments } : null,
            });
            if (!plan.foreign) {
                ownsDraft.current = true;
                const now = new Date().toISOString();
                kept.push(...stored.recovered);
                const keep = (item: RecoveredDraft) => { if (!kept.some((r) => r.id === item.id)) kept.push(item); };
                if (plan.composer && "restore" in plan.composer) {
                    const c = plan.composer.restore;
                    const sameAs = plan.composer.same_as;
                    setComposer((prev) => (prev && prev.text.trim() ? prev : { clientId: c.client_id, kind: c.kind, block: c.block, quote: c.quote, selection: c.selection, anchor: c.anchor, label: c.label, parentId: c.parent_id, text: c.text, saving: false, revisionId: stored.revision_id, restored: true, ...(sameAs ? { sameAs } : {}) }));
                    if (c.kind === "passage" && c.block) setSelected(c.block);
                    if (c.parent_id) setSelectedComment(c.parent_id);
                } else if (plan.composer && "recovered" in plan.composer) {
                    const c = plan.composer.recovered;
                    keep({ id: `draft-${c.client_id}`, text: c.text, label: draftLabel(c), reason: plan.composer.reason, revision_id: stored.revision_id, saved_at: now });
                }
                if (plan.edit && "restore" in plan.edit) {
                    const e = plan.edit.restore;
                    setEditingComment({ id: e.comment_id, text: e.text, base: e.base_body, saving: false });
                } else if (plan.edit && "recovered" in plan.edit) {
                    const e = plan.edit.recovered;
                    keep({ id: `edit-${e.comment_id}`, text: e.text, label: "Edit of a comment", reason: plan.edit.reason, revision_id: stored.revision_id, saved_at: now });
                }
                if (plan.summary && "restore" in plan.summary) {
                    summaryDirty.current = true;
                    setSummary(plan.summary.restore);
                    setSummaryRestored(true);
                } else if (plan.summary) {
                    // Typed for a round that was closed as superseded before the autosave landed: never sent, kept to place.
                    keep({ id: "summary", text: plan.summary.recovered, label: "Review summary", reason: plan.summary.reason, revision_id: stored.revision_id, saved_at: now });
                }
            }
        }
        setRecovered(kept.slice(-REVIEW_DRAFT_MAX_RECOVERED));
        setDraftPhase("ready");
    }, [data, documentId, review]);

    // Composer, comment edit and summary drafts are batched in browser storage, bound to this
    // document, revision and reviewer, until the server acknowledges it or the reader discards it.
    useEffect(() => {
        if (draftPhase !== "ready" || draftRestoredFor.current !== documentId || !data || data.document.id !== documentId) return;
        const record: ReviewDraft = {
            document_id: documentId,
            revision_id: composer?.revisionId ?? data.revision?.id ?? null,
            content_hash: data.revision?.content_hash ?? null,
            reviewer_id: data.viewer?.id ?? null,
            review_id: review?.id ?? null,
            composer: composer && composer.text.trim()
                ? { client_id: composer.clientId, kind: composer.kind, text: composer.text, block: composer.block, quote: composer.quote, selection: composer.selection, anchor: composer.anchor, label: composer.label, parent_id: composer.parentId }
                : null,
            edit: editingComment && editingComment.text.trim() && editingComment.text !== editingComment.base
                ? { comment_id: editingComment.id, base_body: editingComment.base, text: editingComment.text }
                : null,
            summary: summaryDirty.current ? { text: summary, base: review?.summary ?? "" } : null,
            recovered,
            saved_at: new Date().toISOString(),
        };
        const empty = !record.composer && !record.edit && !record.summary && recovered.length === 0;
        // An empty state clears storage only when this page put the draft there; another reviewer's draft in a shared browser is left alone.
        if (empty && !ownsDraft.current) return;
        scheduleDraft(record, empty || recovered.length > 0);
        ownsDraft.current = !empty;
    }, [draftPhase, documentId, data, review, composer, editingComment, summary, summaryStatus.state, recovered, scheduleDraft]);

    const ensureReview = useCallback(async (): Promise<ReviewView> => {
        const current = reviewRef.current;
        if (current && current.status === "draft") return current;
        let opened: ReviewView;
        try {
            // Named revision: a tab showing an older version is refused (stale_revision) instead of given a round on bytes it has not seen.
            opened = await openReview(documentId, dataRef.current?.revision?.id ?? null);
        } catch (err) {
            if (closedByVersion(err)) void load();
            throw err;
        }
        writeSequence.current += 1;
        reviewRef.current = opened;
        setReview(opened);
        setSubmission(opened.submission);
        return opened;
    }, [documentId, load]);

    const applyComment = (comment: ReviewComment) => {
        writeSequence.current += 1;
        setReview((prev) => {
            if (!prev) return prev;
            const exists = prev.comments.some((c) => c.id === comment.id);
            return { ...prev, comments: exists ? prev.comments.map((c) => (c.id === comment.id ? { ...c, ...comment, anchor: comment.anchor ?? c.anchor } : c)) : [...prev.comments, comment] };
        });
    };

    // Decision answers (task 50aa5747): saved on the draft round, pinned to the revision on screen, sent with Finish review.
    // Two decisions answered before any round exists share one request that opens it.
    const openingRound = useRef<Promise<ReviewView> | null>(null);
    const draftForAnswers = () => {
        if (!openingRound.current) openingRound.current = ensureReview().finally(() => { openingRound.current = null; });
        return openingRound.current;
    };
    // `touched` was just saved against the decision on screen, or cleared: it no longer counts among the read's stale answers.
    const applyAnswers = (reviewId: string, answers: DecisionAnswer[], touched: string) => {
        writeSequence.current += 1;
        const apply = (prev: ReviewView): ReviewView => ({ ...prev, decision_answers: answers, stale_answers: prev.stale_answers?.filter((s) => s.decision_id !== touched) });
        if (reviewRef.current?.id === reviewId) reviewRef.current = apply(reviewRef.current);
        setReview((prev) => (prev && prev.id === reviewId ? apply(prev) : prev));
    };
    const saveAnswer = async (decisionId: string, answer: string) => {
        const revision = dataRef.current?.revision;
        if (!revision) throw new Error("This document has no revision to answer on.");
        try {
            const draft = await draftForAnswers();
            const result = await saveDecisionAnswer(draft.id, decisionId, { answer, revision_id: revision.id, content_hash: revision.content_hash });
            applyAnswers(draft.id, result.decision_answers, decisionId);
        } catch (err) {
            // A newer version or replacement work: reload so the card shows what this version takes; nothing was saved.
            if (closedByVersion(err)) void load();
            throw err;
        }
    };
    const clearAnswer = async (decisionId: string) => {
        const current = reviewRef.current;
        if (!current) return;
        const result = await clearDecisionAnswer(current.id, decisionId);
        applyAnswers(current.id, result.decision_answers, decisionId);
    };
    /** Clear answers Finish would refuse (an earlier version's, or a decision that changed or went); the comments stay. */
    const clearAnswers = async (decisionIds: string[]) => {
        for (const decisionId of decisionIds) await clearAnswer(decisionId);
    };
    const clearUnsendableAnswers = async (decisionIds: string[]) => {
        setFinishError(null);
        try {
            await clearAnswers(decisionIds);
        } catch (err) {
            setFinishError(messageOf(err));
        }
    };
    /** Send answers: open Finish review where it is on screen (the rail, or the review drawer on a phone). */
    const openFinishForAnswers = () => {
        setFinishOpen(true);
        if (typeof window.matchMedia === "function" && !window.matchMedia("(min-width: 1024px)").matches) setReviewOpen(true);
        window.requestAnimationFrame(() => {
            const panels = [...window.document.querySelectorAll<HTMLElement>("[data-finish-panel]")].filter((panel) => panel.getClientRects().length > 0);
            panels.at(-1)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        });
    };

    const shownRevisionId = shownRevision?.id ?? null;
    // Chat-directed presenting (lib/presentation-open-document): while this review is on
    // screen, publish the exact revision shown (ids and hash only) so "display this document"
    // in the Praxis chat pins it. The entry is deliberately not erased on unmount: in the
    // single-webview shells the chat lives on another route, so this review has already
    // unmounted by the time Robert asks. It ages out 30 minutes after the last publish or is
    // replaced by the next review opened.
    const shownContentHash = shownRevision?.content_hash ?? null;
    const openDocumentId = doc?.id ?? null;
    const openDocumentTitle = doc?.title ?? null;
    useEffect(() => {
        if (!openDocumentId || !shownRevisionId || !shownContentHash) return;
        const publish = () => rememberOpenDocument({ documentId: openDocumentId, revisionId: shownRevisionId, contentHash: shownContentHash, ...(openDocumentTitle ? { title: openDocumentTitle } : {}) });
        publish();
        const timer = window.setInterval(publish, OPEN_DOCUMENT_REFRESH_MS);
        window.addEventListener("focus", publish);
        return () => { window.clearInterval(timer); window.removeEventListener("focus", publish); };
    }, [openDocumentId, shownRevisionId, shownContentHash, openDocumentTitle]);
    const openComposer = (next: Omit<Composer, "clientId" | "text" | "saving" | "revisionId"> & { text?: string }) => {
        setComposer(() => ({ clientId: newClientId(), saving: false, revisionId: shownRevisionId, ...next, text: next.text ?? "" }));
        if (reviewOpen) { reopenDrawer.current = true; setReviewOpen(false); }
    };

    const startPassageComment = useCallback(
        (block: BlockRef, extra?: { selection?: string }) => {
            if (suggestions.selectingFor) {
                const target=comments.find(comment=>comment.id===suggestions.selectingFor);
                const exact=target?.agent_review_id ? suggestions.details[target.agent_review_id]?.revision.content : undefined;
                if (exact === undefined) { setCommentStatus({state:"error",message:"The assigned snapshot is unavailable. Reload before choosing a passage."}); return; }
                const lines=exact.split("\n");
                const start=lines.slice(0,block.start-1).reduce((offset,line)=>offset+line.length+1,0);
                const original=lines.slice(block.start-1,block.end).join("\n").replace(/\r$/, "");
                suggestions.selectConversionRange({start,end:start+original.length,original});
                setSelected(block);setSelectedComment(suggestions.selectingFor);setComposer(null);setReviewOpen(true);return;
            }
            if (!canAnnotate) return;
            setSelected(block);
            setSelectedComment(null);
            setComposer((prev) => {
                const sameBlock = prev && prev.kind === "passage" && prev.block?.start === block.start;
                return {
                    clientId: sameBlock ? prev.clientId : newClientId(),
                    kind: "passage",
                    block,
                    quote: quoteLines(shownContent, block.start, block.end),
                    selection: extra?.selection ?? (sameBlock ? prev.selection : undefined),
                    text: sameBlock ? prev.text : "",
                    saving: false,
                    revisionId: shownRevisionId,
                };
            });
            setReviewOpen(false);
        },
        [canAnnotate, shownContent, shownRevisionId, suggestions.selectingFor, suggestions.details, comments],
    );

    /** Recovered text the reader wants as a note about the whole document: it opens a composer, it is not saved. */
    const placeRecovered = (item: RecoveredDraft) => {
        setRecovered((list) => list.filter((r) => r.id !== item.id));
        setSelected(null);
        setSelectedComment(null);
        openComposer({ kind: "document", text: item.text, restored: true });
    };
    const discardRecovered = (item: RecoveredDraft) => setRecovered((list) => list.filter((r) => r.id !== item.id));
    const copyRecovered = async (item: RecoveredDraft) => {
        try { await navigator.clipboard.writeText(item.text); } catch { /* clipboard blocked; the text stays on screen */ }
    };

    const startDocumentNote = () => {
        setSelected(null);
        setSelectedComment(null);
        openComposer({ kind: "document" });
    };

    const startReply = (parent: ReviewComment) => {
        setSelectedComment(parent.id);
        openComposer({ kind: "document", parentId: parent.id, label: `Reply to ${commentLabel(parent)}` });
    };

    const assetLabel = (key: string) => {
        const asset = assets.find((a) => a.asset_key === key);
        if (!asset) return key;
        if (asset.role === "primary") return asset.label ?? key;
        return [asset.label, asset.direction, asset.appearance].filter(Boolean).join(" · ");
    };

    const startRegion = (assetKey: string, region: Region) => {
        if (!canAnnotate) return;
        const asset = assets.find((a) => a.asset_key === assetKey);
        const kind: CommentKind = asset?.role === "screen" ? "screen" : "region";
        const anchor: MediaAnchor = kind === "screen" ? { asset_key: assetKey, region } : { asset_key: assetKey, ...region };
        setSelectedComment(null);
        openComposer({ kind, anchor, label: `${assetLabel(assetKey)} at (${Math.round(region.x * 100)}%, ${Math.round(region.y * 100)}%) ${Math.round(region.w * 100)}×${Math.round(region.h * 100)}%` });
    };
    const startPoint = (assetKey: string, point: { x: number; y: number; viewport: string }) => {
        if (!canAnnotate) return;
        setSelectedComment(null);
        openComposer({ kind: "point", anchor: { asset_key: assetKey, x: point.x, y: point.y, viewport: point.viewport }, label: `${assetLabel(assetKey)} at (${Math.round(point.x * 100)}%, ${Math.round(point.y * 100)}%) on ${point.viewport}` });
    };
    const startTimestamp = (range: { t_start: number; t_end?: number }) => {
        if (!canAnnotate || !primary) return;
        setSelectedComment(null);
        openComposer({ kind: "time", anchor: { asset_key: primary.asset_key, t_start: range.t_start, ...(range.t_end !== undefined ? { t_end: range.t_end } : {}) }, label: range.t_end !== undefined ? `${formatSeconds(range.t_start)}–${formatSeconds(range.t_end)}` : formatSeconds(range.t_start) });
    };
    const startPage = (page: number) => {
        if (!canAnnotate || !primary) return;
        setSelectedComment(null);
        openComposer({ kind: "page", anchor: { asset_key: primary.asset_key, page }, label: `page ${page}` });
    };

    const closeComposer = () => {
        setComposer(null);
        setSelected(null);
        if (reopenDrawer.current) {
            reopenDrawer.current = false;
            setReviewOpen(true);
        }
    };

    const submitComposer = async () => {
        if (!composer || !composer.text.trim()) return;
        setComposer({ ...composer, saving: true, error: undefined });
        setCommentStatus({ state: "saving" });
        try {
            const parent = composer.parentId ? comments.find(c => c.id === composer.parentId) ?? data?.inline_comments?.find(c => c.id === composer.parentId) : null;
            const draftId = parent?.agent_review_id && parent.review_id ? parent.review_id : (await ensureReview()).id;
            const created = await addComment(draftId, {
                client_id: composer.clientId,
                kind: composer.kind,
                body: composer.text.trim(),
                ...(composer.parentId ? { parent_id: composer.parentId } : {}),
                ...(composer.kind === "passage" && composer.block
                    ? { start_line: composer.block.start, end_line: composer.block.end, quote: composer.quote, selection: composer.selection ?? null }
                    : {}),
                ...(composer.anchor ? { anchor: composer.anchor } : {}),
            });
            if (parent?.agent_review_id) await load(); else applyComment(created);
            setCommentStatus({ state: "saved" });
            closeComposer();
        } catch (err) {
            const message = messageOf(err);
            setComposer((prev) => (prev ? { ...prev, saving: false, error: message } : prev));
            setCommentStatus({ state: "error", message, retry: () => void submitComposer() });
            // The round was closed or the version moved on: show the document as it is now; the composer keeps its text.
            if (closedByVersion(err)) void load();
        }
    };

    const saveCommentEdit = async () => {
        if (!editingComment || !review || !editingComment.text.trim()) return;
        setEditingComment({ ...editingComment, saving: true, error: undefined });
        setCommentStatus({ state: "saving" });
        try {
            const updated = await updateComment(review.id, editingComment.id, editingComment.text.trim());
            applyComment({ ...updated, anchor: review.comments.find((c) => c.id === updated.id)?.anchor });
            setCommentStatus({ state: "saved" });
            setEditingComment(null);
        } catch (err) {
            const message = messageOf(err);
            setEditingComment((prev) => (prev ? { ...prev, saving: false, error: message } : prev));
            setCommentStatus({ state: "error", message, retry: () => void saveCommentEdit() });
            if (closedByVersion(err)) void load();
        }
    };

    const removeComment = async (comment: ReviewComment) => {
        if (!review) return;
        setCommentStatus({ state: "saving" });
        try {
            await deleteComment(review.id, comment.id);
            writeSequence.current += 1;
            setReview((prev) => (prev ? { ...prev, comments: prev.comments.filter((c) => c.id !== comment.id && c.parent_id !== comment.id) } : prev));
            setCommentStatus({ state: "saved" });
        } catch (err) {
            const message = messageOf(err);
            setCommentStatus({ state: "error", message, retry: () => void removeComment(comment) });
            if (closedByVersion(err)) void load();
        }
    };

    const toggleResolved = async (comment: ReviewComment) => {
        const roundId = comment.agent_review_id ? comment.review_id : review?.id;
        if (!roundId) return;
        try {
            const updated = await setCommentResolved(roundId, comment.id, !comment.resolved);
            if (comment.agent_review_id) await load(); else applyComment({ ...updated, anchor: comment.anchor });
        } catch (err) {
            setCommentStatus({ state: "error", message: messageOf(err), retry: () => void toggleResolved(comment) });
            if (closedByVersion(err)) void load();
        }
    };

    const persistSummary = useCallback(
        async (value: string) => {
            setSummaryStatus({ state: "saving" });
            try {
                const draft = await ensureReview();
                const updated = await saveSummary(draft.id, value);
                summaryDirty.current = false;
                writeSequence.current += 1;
                setReview((prev) => (prev ? { ...prev, summary: updated.summary, updated_at: updated.updated_at } : updated));
                setSummaryRestored(false);
                setSummaryStatus({ state: "saved" });
            } catch (err) {
                const message = messageOf(err);
                setSummaryStatus({ state: "error", message, retry: () => void persistSummary(value) });
                // The typed summary stays in the box (summaryDirty is still set); the page shows why it cannot be saved here.
                if (closedByVersion(err)) void load();
            }
        },
        [ensureReview, load],
    );

    const onSummaryChange = (value: string) => {
        setSummary(value);
        summaryDirty.current = true;
        if (summaryTimer.current) window.clearTimeout(summaryTimer.current);
        summaryTimer.current = window.setTimeout(() => void persistSummary(value), summaryDebounceMs);
    };

    useEffect(() => () => { if (summaryTimer.current) window.clearTimeout(summaryTimer.current); }, []);

    const adoptFinished = (finished: ReviewView, sub: SubmissionView | null) => {
        setApproveAtFinish(false);
        summaryDirty.current = false;
        writeSequence.current += 1;
        setSummaryRestored(false);
        reviewRef.current = finished;
        setReview(finished);
        setSubmission(sub ?? finished.submission);
        setFinishOpen(false);
        setComposer(null);
        setSelected(null);
        // The finish recorded his approval: read it back so the decision card shows it with its note.
        if (finished.approval_decision_id) void load();
    };

    const finish = async () => {
        setFinishing(true);
        setFinishError(null);
        if (summaryTimer.current) { window.clearTimeout(summaryTimer.current); summaryTimer.current = null; }
        let draftId: string | null = null;
        try {
            const draft = await ensureReview();
            draftId = draft.id;
            const result = await finishReview(draft.id, summary, { approveAfterChanges: approving });
            adoptFinished(result.review, result.submission);
        } catch (err) {
            const message = messageOf(err);
            if (!draftId) {
                setFinishError(`${message} — nothing was sent; your draft is intact.`);
                return;
            }
            try {
                const current = await getReview(draftId);
                if (current.status === "submitted") { adoptFinished(current, current.submission); return; }
                if (current.status === "superseded") {
                    // Replacement work was accepted while this round was open: the server closed it read-only (contract §12).
                    writeSequence.current += 1;
                    reviewRef.current = current;
                    setReview(current);
                    setFinishOpen(false);
                    setFinishError("This round was closed, read-only, when revision work on this document was accepted. Nothing was sent; your comments are kept and the new version opens a fresh review.");
                    void load();
                    return;
                }
                // The version or its decisions moved under the draft: reload so the decisions card shows what can be answered now.
                if (err instanceof DocumentApiError && ["decisions_changed", "stale_revision", "answers_changed", "operator_confirmation_mismatch"].includes(err.code ?? "")) void load();
                setFinishError(`${message} — nothing was sent; your draft is intact.`);
            } catch {
                setFinishError(`${message} — could not confirm whether the review was sent; reload this page before sending again.`);
            }
        } finally {
            setFinishing(false);
        }
    };

    const retry = async () => {
        if (!review) return;
        setRetrying(true);
        try { setSubmission(await retryDelivery(review.id)); }
        catch (err) { setSubmission((prev) => (prev ? { ...prev, last_error: messageOf(err) } : prev)); }
        finally { setRetrying(false); }
    };

    const startNewReview = async () => {
        ++loadSequence.current;
        try {
            // The round is for the revision on screen; a stale tab or accepted replacement work is refused and nothing opens.
            const opened = await openReview(documentId, dataRef.current?.revision?.id ?? null);
            ++loadSequence.current;
            reviewRef.current = opened;
            setReview(opened);
            setSubmission(opened.submission);
            setSummary(opened.summary || "");
            setViewRevision("current");
            setVersionNotice(null);
            await load();
        } catch (err) {
            if (closedByVersion(err)) {
                setVersionNotice(messageOf(err));
                void load();
                return;
            }
            setLoadError(messageOf(err));
        }
    };

    const jumpTo = (line: number | null | undefined) => {
        if (!line) return;
        const target = window.document.getElementById(blockElementId(line)) ?? [...window.document.querySelectorAll<HTMLElement>("[data-stage] [data-review-block]")].find(block=>Number(block.dataset.blockStart)<=line && Number(block.dataset.blockEnd)>=line);
        if (target) {
            target.scrollIntoView({ behavior: "smooth", block: "start" });
            const end = Number(target.dataset.blockEnd) || line;
            setSelected({ start: Number(target.dataset.blockStart) || line, end });
        }
        setOutlineOpen(false);
        setReviewOpen(false);
    };

    /** A comment tapped in the rail: show its spot on the stage. */
    const jumpToComment = (comment: ReviewComment) => {
        setSelectedComment(comment.id);
        if(comment.suggestion) {
            setHighlightSelectionSerial(value=>value+1);
            const detail=comment.agent_review_id ? suggestions.details[comment.agent_review_id] : null;
            const selection=suggestionHighlight(comment,shownContent,shownRevision?.id??null,detail?{revisionId:detail.revision.id,content:detail.revision.content}:undefined);
            if(selection.target)jumpTo(shownContent.slice(0,selection.target.start).split("\n").length);
            else setSelected(null);
            return;
        }
        if (comment.kind === "passage") {
            if (comment.agent_review_id && !showingEarlier) { if (comment.anchor?.state !== "orphaned") jumpTo(comment.anchor?.current_start_line ?? comment.start_line); }
            else jumpTo(showingEarlier || !documentChanged ? comment.start_line : comment.anchor?.current_start_line ?? comment.start_line);
            return;
        }
        const anchor = comment.anchor_target as (Record<string, unknown> & { asset_key: string }) | null | undefined;
        if (!anchor) return;
        setFocusAsset(anchor.asset_key);
        if (comment.kind === "time") setSeekTo(Number(anchor.t_start));
        if (comment.kind === "page") setRequestedPage(Number(anchor.page));
        setOutlineOpen(false);
        setReviewOpen(false);
        if (typeof window !== "undefined") window.document.querySelector("[data-stage]")?.scrollIntoView({ behavior: "smooth", block: "start" });
    };

    const copyLink = async () => {
        const url = data?.links.review_url || window.location.href;
        try {
            await navigator.clipboard.writeText(url);
            setLinkCopied(true);
            window.setTimeout(() => setLinkCopied(false), 1500);
        } catch { /* clipboard blocked; the URL is in the address bar */ }
    };

    const onEditSave = async (content: string, editSummary: string) => {
        if (!data?.revision) return;
        await saveEdit(documentId, { base_revision_id: data.revision.id, content, client_edit_id: newClientId(), summary: editSummary || undefined });
        setEditing(false);
        await load();
    };

    const task = data?.source.task ?? null;
    const project = data?.source.project ?? null;
    const asOf = typeof doc?.metadata?.as_of === "string" ? (doc.metadata.as_of as string) : null;
    // The human brief Praxis registered with the document (Praxis
    // docs/human-brief.md): which project, what this is, what the reviewer
    // decides. Shown under the title; absent on documents registered before it.
    const brief = briefFromMetadata(doc?.metadata);
    const canEdit = Boolean(data?.editable) && !showingEarlier && data?.file_state === "ok" && !editing && reviewable;

    const saveIndicator = (() => {
        const states = [summaryStatus, commentStatus];
        if (states.some((s) => s.state === "saving")) return <span className="inline-flex items-center gap-1 text-[11px] text-cyan-200"><Loader2 size={12} className="animate-spin" /> Saving…</span>;
        const failed = states.find((s) => s.state === "error");
        if (failed) {
            return (
                <span role="alert" className="inline-flex flex-wrap items-center gap-1 text-[11px] text-rose-200">
                    <AlertTriangle size={12} /> Save failed: {failed.message}
                    {failed.retry && <button type="button" onClick={failed.retry} className="ml-1 underline">Retry</button>}
                </span>
            );
        }
        if (states.some((s) => s.state === "saved")) return <span className="inline-flex items-center gap-1 text-[11px] text-emerald-200"><Check size={12} /> Saved</span>;
        return <span className="text-[11px] text-slate-500">{review ? "Draft saved on the server" : "Nothing saved yet"}</span>;
    })();

    const composerTitle = (c: Composer) => {
        if (c.parentId) return c.label ?? "Reply";
        if (c.kind === "passage" && c.block) return c.block.start === c.block.end ? `Comment on line ${c.block.start}` : `Comment on lines ${c.block.start}–${c.block.end}`;
        if (c.kind === "document") return "Note about the whole document";
        return `Comment on ${c.label ?? c.kind}`;
    };

    const composerPanel = composer && (
        <div className="rounded-lg border border-cyan-500/40 bg-slate-950 p-3" data-composer="" data-composer-kind={composer.kind}>
            <div className="mb-2 flex items-center justify-between gap-2 text-xs text-cyan-100">
                <span className="font-semibold">{composerTitle(composer)}</span>
                <button type="button" onClick={closeComposer} aria-label="Cancel comment" className="rounded p-1 text-slate-400 hover:text-white"><X size={14} /></button>
            </div>
            {composer.kind === "passage" && (
                <blockquote className="mb-2 max-h-28 overflow-y-auto whitespace-pre-wrap border-l-2 border-cyan-500/50 pl-2 font-mono text-[11px] text-slate-400">
                    {composer.selection ? composer.selection : excerpt(composer.quote, 400)}
                </blockquote>
            )}
            <textarea
                value={composer.text}
                onChange={(e) => setComposer((prev) => (prev ? { ...prev, text: e.target.value } : prev))}
                placeholder={composer.parentId ? "Your reply" : composer.kind === "document" ? "Your note about the document as a whole" : "What should change here?"}
                autoFocus
                aria-label="Comment text"
                className="h-24 w-full resize-y rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-cyan-500/60"
            />
            {composer.error && (
                <p role="alert" className="mt-1 flex items-start gap-1 text-[11px] text-rose-200"><AlertTriangle size={12} className="mt-0.5 shrink-0" /> {composer.error} — your text is kept; try again.</p>
            )}
            {composer.restored && !composer.error && (
                <p role="status" data-composer-restored="" {...(composer.sameAs ? { "data-composer-same-as": composer.sameAs } : {})} className="mt-1 text-[11px] text-amber-200">
                    Restored from this browser after the page reloaded; not saved until you save it.
                    {composer.sameAs && " A saved comment with the same text is already at this place; cancel this draft if it is the same one."}
                </p>
            )}
            <div className="mt-2 flex justify-end gap-2">
                <button type="button" onClick={closeComposer} className="rounded-md border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:border-slate-500">Cancel</button>
                <button type="button" onClick={() => void submitComposer()} disabled={composer.saving || !composer.text.trim()} className="inline-flex items-center gap-1 rounded-md border border-cyan-500/50 bg-cyan-500/20 px-3 py-1.5 text-xs font-semibold text-cyan-100 disabled:opacity-50">
                    {composer.saving ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />} Save comment
                </button>
            </div>
        </div>
    );

    const commentBody = (comment: ReviewComment) => (
        editingComment?.id === comment.id ? (
            <div>
                <textarea value={editingComment.text} onChange={(e) => setEditingComment((prev) => (prev ? { ...prev, text: e.target.value } : prev))} aria-label="Edit comment" className="h-20 w-full resize-y rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-100 outline-none focus:border-cyan-500/60" />
                {editingComment.error && <p role="alert" className="mt-1 text-[11px] text-rose-200">{editingComment.error}</p>}
                <div className="mt-1 flex justify-end gap-2">
                    <button type="button" onClick={() => setEditingComment(null)} className="rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-300">Cancel</button>
                    <button type="button" onClick={() => void saveCommentEdit()} disabled={editingComment.saving || !editingComment.text.trim()} className="rounded border border-cyan-500/50 bg-cyan-500/20 px-2 py-1 text-[11px] text-cyan-100 disabled:opacity-50">Save</button>
                </div>
            </div>
        ) : (
            <p className={`whitespace-pre-wrap text-sm ${comment.resolved ? "text-slate-400 line-through decoration-slate-600" : "text-slate-200"}`}>{comment.body}</p>
        )
    );

    const commentActions = (comment: ReviewComment, root: boolean) => (
        (isDraft || comment.agent_review_id) && editingComment?.id !== comment.id && (
            <div className="my-2 flex flex-wrap gap-2 text-[11px] text-slate-400" data-comment-actions="">
                {root && comment.agent_review_id && !comment.suggestion && (suggestions.conversions[comment.id] ? <>
                    <button type="button" disabled={!!suggestions.busy || (comment.kind !== "passage" && !suggestions.conversions[comment.id].range)} onClick={() => void suggestions.convert(comment)} className="rounded border border-cyan-600 px-2 py-1 text-cyan-200 disabled:opacity-40">Accept edit</button>
                    <button type="button" onClick={() => {suggestions.setConversions(prev=>{const next={...prev};delete next[comment.id];return next;});suggestions.setSelectingFor(null);}}>Cancel edit</button>
                    {comment.kind !== "passage" && <button type="button" onClick={()=>{suggestions.setSelectingFor(comment.id);setReviewOpen(false);}}>Choose passage</button>}
                </> : <button type="button" disabled={!!suggestions.busy || suggestions.details[comment.agent_review_id]?.review.status === "applied"} onClick={() => void suggestions.generate(comment,!!suggestions.proposalErrors[comment.id])} className="rounded border border-cyan-700 px-2 py-1 text-cyan-200 disabled:opacity-40">{suggestions.generating===comment.id ? "Praxis is proposing…" : suggestions.proposalErrors[comment.id] ? "Retry generation" : "Turn into suggested edit"}</button>)}
                {root && <button type="button" onClick={() => startReply(comment)} className="inline-flex items-center gap-1 hover:text-white" data-comment-reply=""><CornerDownRight size={11} /> Reply</button>}
                {root && !suggestions.conversions[comment.id] && <button type="button" onClick={() => void toggleResolved(comment)} className={`inline-flex items-center gap-1 hover:text-white ${comment.resolved ? "text-emerald-300" : ""}`} data-comment-resolve="" aria-pressed={Boolean(comment.resolved)}><Check size={11} /> {comment.resolved ? "Resolved" : "Resolve"}</button>}
                {!comment.agent_review_id && <button type="button" onClick={() => setEditingComment({ id: comment.id, text: comment.body, base: comment.body, saving: false })} className="inline-flex items-center gap-1 hover:text-white"><Pencil size={11} /> Edit</button>}
                {!comment.agent_review_id && <button type="button" onClick={() => void removeComment(comment)} className="inline-flex items-center gap-1 hover:text-rose-200"><Trash2 size={11} /> Delete</button>}
            </div>
        )
    );

    const commentList = (
        <ul className="space-y-2" data-comment-list="">
            {comments.length === 0 && earlierReview && (
                <li className="text-xs italic text-slate-500" data-latest-empty="">No comments on the latest version yet.</li>
            )}
            {comments.length === 0 && !earlierReview && (
                <li className="text-xs italic text-slate-500">
                    {mediaType === "markdown" || mediaType === "text" || mediaType === "code" || mediaType === "json"
                        ? "No comments yet. Tap a passage's comment control, select text, or add a note about the whole document."
                        : mediaType === "video" || mediaType === "audio" ? "No comments yet. Pause at a moment (or mark in/out) and use Comment at this time, or add a note about the whole file."
                            : mediaType === "pdf" ? "No comments yet. Use Comment on page, or add a note about the whole file."
                                : "No comments yet. Drag on an image to comment on a region, or add a note about the whole deliverable."}
                </li>
            )}
            {roots.map((comment) => {
                const index = pins.indexOf[comment.id];
                const isSelected = selectedComment === comment.id;
                return (
                    <li key={comment.id} className={`rounded-md border p-2.5 ${isSelected ? "border-cyan-500/60 bg-cyan-500/5" : "border-slate-800 bg-slate-950/70"}`} data-comment-id={comment.id} data-comment-kind={comment.kind} onClick={event=>{const target=event.target as HTMLElement;if(target.closest("button,a,input,textarea,select,details,[role=button]"))return;jumpToComment(comment);}}>
                        <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                            {index && <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-400 px-1 text-[10px] font-bold text-slate-950">{index}</span>}
                            {comment.kind === "document" ? (
                                <span className="font-semibold text-slate-200">{commentLabel(comment)}</span>
                            ) : (
                                <button type="button" onClick={() => jumpToComment(comment)} disabled={!!comment.agent_review_id && !comment.suggestion && comment.anchor?.state === "orphaned" && !showingEarlier} className="font-semibold text-cyan-200 hover:underline disabled:cursor-default disabled:text-slate-400" data-comment-jump="">{commentLabel(comment)}</button>
                            )}
                            {comment.author && <span className="rounded border border-cyan-800/50 px-1 text-cyan-200">{comment.author.name ?? comment.author.id}</span>}
                            {comment.provenance?.task_id && <Link href={`/task/${encodeURIComponent(comment.provenance.task_id)}`} className="text-cyan-300 hover:underline">Review task</Link>}
                            <AnchorChip comment={comment} changed={documentChanged || !!comment.historical} />
                            {comment.historical && <span className="text-amber-200">earlier snapshot</span>}
                            {comment.resolved && !comment.suggestion && <span className="rounded-full border border-emerald-500/40 px-1.5 text-[10px] text-emerald-200">resolved</span>}
                            <span className="ml-auto">{formatWhen(comment.created_at)}</span>
                        </div>
                        {comment.kind === "passage" && !comment.suggestion && (
                            <blockquote className="mb-1.5 whitespace-pre-wrap border-l-2 border-slate-700 pl-2 font-mono text-[11px] text-slate-500">
                                {comment.selection ? comment.selection : excerpt(comment.quote, 200)}
                            </blockquote>
                        )}
                        {comment.suggestion ? <InlineSuggestionControls comment={comment} state={suggestions} onReply={() => startReply(comment)} /> : <>
                            <p className="text-xs font-semibold text-slate-300">Comment — no text change</p>
                            {commentActions(comment, true)}
                            {suggestions.generating===comment.id && <p role="status" className="text-xs text-cyan-200">Praxis is drafting a proposed change. Nothing will be accepted or applied automatically.</p>}
                            {suggestions.proposalErrors[comment.id] && <p role="alert" className="text-xs text-amber-200">{suggestions.proposalErrors[comment.id]} Your existing edits are kept.</p>}
                            <InlineCommentConversion comment={comment} state={suggestions} />
                            {commentBody(comment)}
                        </>}
                        {isSelected && sourceSelection.reason && <p role="status" className="mt-2 text-xs text-amber-200" data-highlight-unavailable="">{sourceSelection.reason}</p>}
                        {repliesOf(comment.id).length > 0 && (
                            <ul className="mt-2 space-y-1.5 border-l-2 border-slate-800 pl-2.5" data-comment-replies="">
                                {repliesOf(comment.id).map((reply) => (
                                    <li key={reply.id} data-comment-id={reply.id}>
                                        <div className="mb-0.5 flex items-center gap-1.5 text-[10px] text-slate-500"><CornerDownRight size={10} /> {reply.author?.name ?? reply.author?.id ?? "Reply"} · {formatWhen(reply.created_at)}</div>
                                        {commentBody(reply)}
                                        {commentActions(reply, false)}
                                    </li>
                                ))}
                            </ul>
                        )}
                    </li>
                );
            })}
        </ul>
    );

    // The approval's note is his summary and comments, so with neither there is no note to mention.
    const approvalHasNote = Boolean(review?.summary?.trim() || review?.comments?.length);

    const submissionCard = submission && (
        <div className="rounded-lg border border-slate-700 bg-slate-950/80 p-3" data-submission-card="">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <DeliveryBadge submission={submission} />
                <span className="text-[11px] text-slate-500">Finished {formatWhen(review?.submitted_at)}</span>
            </div>
            {review?.approval_decision_id ? (approvalHasNote ? (
                <p className="mt-2 text-[11px] text-emerald-200" data-approved-with-note="">
                    Approved with your note: this version is approved, and your summary and comments stay with it. No revision was started and it needs no second review.
                </p>
            ) : (
                <p className="mt-2 text-[11px] text-emerald-200" data-approved-no-note="">
                    Approved: this version is approved. No revision was started and it needs no second review.
                </p>
            )) : review?.approval_delegated ? (
                <p className="mt-2 text-[11px] text-slate-300" data-approval-delegated="">
                    Finished under the earlier approve-after-changes rule. Revision work already started for this review finishes the way it began.
                </p>
            ) : null}
            {submission.delivery_status === "delivered" && submission.receipt && (
                <p className="mt-2 text-[11px] text-slate-400">
                    Receipt: Praxis notified {formatWhen(submission.receipt.delivered_at)}. {review?.approval_decision_id ? (approvalHasNote ? "Your approval and its note stay with this document." : "Your approval stays with this document.") : "Feedback remains saved with this document; notification does not mean revision work is complete."}
                </p>
            )}
            {submission.delivery_status === "failed" && (
                <div className="mt-2 text-[11px] text-rose-200" role="alert">
                    <p>{submission.last_error || "Delivery failed."}</p>
                    <p className="mt-1 text-slate-400">Attempts: {submission.delivery_attempts}. {submission.next_attempt_at ? `Automatic retry at ${formatWhen(submission.next_attempt_at)}; this page keeps watching until it lands.` : "No automatic retry; retry when Praxis is reachable."}</p>
                </div>
            )}
            {(submission.delivery_status === "queued" || submission.delivery_status === "relaying") && (
                <p className="mt-2 text-[11px] text-slate-400">{review?.approval_decision_id ? (approvalHasNote ? "Your approval and its note are stored." : "Your approval is stored.") : "Your feedback is stored."} It will show as notified once Praxis confirms receipt (attempt {submission.delivery_attempts}).</p>
            )}
            {submission.delivery_status !== "delivered" && (
                <button type="button" onClick={() => void retry()} disabled={retrying} className="mt-2 inline-flex items-center gap-1 rounded-md border border-slate-600 px-2.5 py-1 text-[11px] text-slate-200 hover:border-cyan-500/60 disabled:opacity-50">
                    <RefreshCw size={11} className={retrying ? "animate-spin" : ""} /> Retry delivery
                </button>
            )}
        </div>
    );

    const finishPanel = finishOpen && isDraft && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3" data-finish-panel="">
            <p className="text-xs text-emerald-100">
                Finishing saves your comments and the exact reviewed revision, then notifies Praxis to retrieve them directly. Finishing with no comments is fine.
            </p>
            <p className="mt-1 text-[11px] text-emerald-100/70" data-finish-scope="">
                {approving
                    ? "This approves the version you reviewed, now. Your summary and comments stay with it as a note. It starts no revision and no second review, and nothing goes to anyone else or gets published."
                    : "This is feedback only: it does not approve the document, and nothing goes to anyone else or gets published."}
            </p>
            {unsendable.length > 0 && (
                <p className="mt-1 text-[11px] text-amber-100" data-finish-answers="stale">
                    {onEarlierVersion
                        ? `Your ${unsendable.length === 1 ? "decision answer is" : `${unsendable.length} decision answers are`} for an earlier version and cannot be sent.`
                        : `${unsendable.length === 1 ? "One decision answer" : `${unsendable.length} decision answers`} cannot be sent: the decisions changed or were withdrawn after you answered.`}{" "}
                    <button type="button" onClick={() => void clearUnsendableAnswers(unsendable.map((s) => s.decision_id))} className="underline" data-clear-stale-answers="">Clear {unsendable.length === 1 ? "it" : "them"}</button>
                    {` to send your comments${sendableCount > 0 ? " and your other answers" : " alone"}${answerAgain ? ", or answer again in the decisions card" : ""}.`}
                </p>
            )}
            {sendableCount > 0 && (
                <p className="mt-1 text-[11px] text-emerald-100/90" data-finish-answers="">
                    {sendableCount === 1 ? "Your decision answer goes" : `Your ${sendableCount} decision answers go`} with it. Praxis carries out each chosen action; an answer does not approve, edit, publish or send the document.
                </p>
            )}
            {approvalBlocked ? (
                <p className="mt-2 text-[11px] text-emerald-100/70" data-approve-with-note-unavailable={approvalBlocked}>
                    {approvalBlocked === "direction"
                        ? "To approve this design package, choose a direction with Approve document first. You can then finish here to keep your note with that approval."
                        : approvalBlocked === "changed"
                            ? "The document changed after this round opened, so finishing it cannot approve the current version. Send it as feedback, or decide on the current version under Your decision."
                            : "This is a reference document, so there is nothing to approve."}
                </p>
            ) : (
                <label className="mt-2 flex items-start gap-2 text-[11px] text-emerald-100/90 max-lg:min-h-11 max-lg:items-center" data-approve-with-note="">
                    <input type="checkbox" checked={approveAtFinish} onChange={(e) => setApproveAtFinish(e.target.checked)} className="mt-0.5 accent-emerald-400" />
                    <span>Approve this version and keep my summary and comments with it as a note. Needs your verified session.</span>
                </label>
            )}
            <label className="mt-2 block text-[11px] font-semibold text-slate-300" htmlFor="review-summary-final">Summary (optional)</label>
            <textarea id="review-summary-final" value={summary} onChange={(e) => onSummaryChange(e.target.value)} className="mt-1 h-20 w-full resize-y rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-100 outline-none focus:border-emerald-500/60" />
            {finishError && <p role="alert" className="mt-1 text-[11px] text-rose-200">{finishError}</p>}
            {/* The approval and decision answers are confirmed in a native dialog on this Mac (task 5e513530); plain feedback is not. */}
            {finishing && (approving || sendableCount > 0) && confirmsOnThisMac() && (
                <p role="status" className="mt-1 text-[11px] text-cyan-100" data-finish-confirm-on-mac="">{CONFIRM_ON_THIS_MAC}</p>
            )}
            <div className="mt-2 flex justify-end gap-2">
                <button type="button" onClick={() => setFinishOpen(false)} className="rounded-md border border-slate-700 px-3 py-1.5 text-xs text-slate-300">Keep reviewing</button>
                <button type="button" onClick={() => void finish()} disabled={finishing} className="inline-flex items-center gap-1 rounded-md border border-emerald-500/50 bg-emerald-500/20 px-3 py-1.5 text-xs font-semibold text-emerald-100 disabled:opacity-50">
                    {finishing ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />} Send to Praxis
                </button>
            </div>
        </div>
    );

    const noteButtonLabel = textual && mediaType !== "design" ? "Add a note about the whole document" : "Add a note about the whole deliverable";
    const canNote = isDraft && onReviewRevision && !showSource && !editing;

    // Unsaved text from before a reload that cannot go back where it was written. It is the reader's words, shown
    // verbatim with where they were meant for; placing it opens a composer, discarding it is the only way it goes away.
    const recoveredCard = recovered.length > 0 && (
        <div role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-100" data-recovered-drafts="">
            <p className="font-semibold">Unsaved text from before this page reloaded</p>
            <p className="mt-0.5 text-[11px] text-amber-100/80">It was never saved and has not been moved; place it yourself or discard it.</p>
            <ul className="mt-2 space-y-2">
                {recovered.map((item) => (
                    <li key={item.id} className="rounded-md border border-amber-500/30 bg-slate-950/60 p-2" data-recovered-draft={item.id} data-recovered-reason={item.reason}>
                        <div className="text-[11px] text-amber-200/90">{item.label} · {recoveredReasonText(item.reason)}</div>
                        <pre className="mt-1 whitespace-pre-wrap font-sans text-sm text-slate-100" data-recovered-text="">{item.text}</pre>
                        <div className="mt-1.5 flex flex-wrap justify-end gap-2 text-[11px]">
                            {canNote && <button type="button" onClick={() => placeRecovered(item)} className="rounded border border-cyan-500/50 bg-cyan-500/15 px-2 py-1 text-cyan-100 hover:bg-cyan-500/25">Use as a note about the whole {textual && mediaType !== "design" ? "document" : "deliverable"}</button>}
                            <button type="button" onClick={() => void copyRecovered(item)} className="rounded border border-slate-700 px-2 py-1 text-slate-300 hover:border-slate-500">Copy</button>
                            <button type="button" onClick={() => discardRecovered(item)} className="rounded border border-slate-700 px-2 py-1 text-slate-300 hover:border-rose-400 hover:text-rose-200">Discard</button>
                        </div>
                    </li>
                ))}
            </ul>
        </div>
    );

    const reviewPanel = (
        <div className="space-y-3" data-review-panel="">
            {/* An archived record takes no decision until it is restored (contract §16). */}
            {data && !data.archive && <DecisionCard data={data} viewedRevision={shownRevision} viewingCurrent={!showingEarlier} onRefresh={load} directions={directions} compact />}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-100"><MessageSquare size={15} className="text-cyan-300" /> {superseded || (documentChanged && !isDraft) ? "Previous review" : "Your review"}</h2>
                <span className={`rounded-full border px-2 py-0.5 text-[11px] ${roundBadge.tone}`} data-review-round={roundBadge.key}>{roundBadge.text}</span>
            </div>
            {superseded && review && (
                // Closed read-only by accepted replacement work (contract §12): the comments stay readable here and in the history, nothing was sent.
                <p role="status" className="rounded-md border border-slate-700 bg-slate-900/60 p-2 text-[11px] text-slate-300" data-review-superseded={review.replacement_id ?? ""}>
                    This feedback round was closed, read-only, when revision work on this document was accepted{review.closed_at ? ` on ${formatWhen(review.closed_at)}` : ""}.
                    {reviewOffScreen
                        ? " Its comments are kept with the earlier version and were not sent."
                        : <>{" "}Its {review.comments.length} comment{review.comments.length === 1 ? " is" : "s are"} kept and {review.comments.length === 1 ? "was" : "were"} not sent.</>}
                    {" "}The new version opens a fresh review.
                </p>
            )}
            {earlierReview && review && (
                // The latest version starts clean; the review that covers an earlier revision is pointed to, never shown here.
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-400" data-earlier-review-note="">
                    <span className="min-w-0 flex-1">{review.status === "draft" ? "Your draft review" : "Your last review"} is on an earlier version (rev {reviewedHash}); its comments stay with that version.</span>
                    {canViewEarlier && <button type="button" onClick={() => void openEarlier(review.revision_id)} className="shrink-0 text-cyan-300 underline hover:text-cyan-100" data-view-earlier="">View earlier version</button>}
                </p>
            )}
            {superseded && summary.trim() && summary !== (review?.summary || "") && (
                // The summary typed in this page before the round closed: never saved, never sent, and not thrown away.
                <div role="status" className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-[11px] text-amber-100" data-unsaved-summary="">
                    <p className="font-semibold">Your unsaved summary text</p>
                    <p className="mt-0.5 text-amber-100/80">The round closed before it was saved, so it was not sent. Copy it for the new version&apos;s review.</p>
                    <pre className="mt-1 whitespace-pre-wrap font-sans text-sm text-slate-100">{summary}</pre>
                    <button type="button" onClick={() => { navigator.clipboard?.writeText(summary)?.catch(() => undefined); }} className="mt-1 rounded border border-slate-700 px-2 py-1 text-slate-300 hover:border-slate-500">Copy</button>
                </div>
            )}
            <div>{saveIndicator}</div>
            {recoveredCard}
            {/* Delivery status and Retry stay visible on every version: the card carries no comments or counts. */}
            {submissionCard}
            {!isDraft && review && reviewable && (
                <button type="button" onClick={() => void startNewReview()} className="text-[11px] text-cyan-300 hover:underline">Start a new review of this {mediaLabel(mediaType).toLowerCase()}</button>
            )}
            {!reviewable && (
                <p className="text-[11px] text-slate-400" data-review-closed={data?.reviewable?.reason ?? ""}>
                    {data?.reviewable?.reason === "archived"
                        ? "This record is archived, so no review can start on it. Restore it (at the top of the page) to review it again."
                        : data?.reviewable?.reason === "replacement_in_progress"
                        ? "No review can start on this version while a new version is being produced. Review reopens on the new version when it is ready. If the work fails or is cancelled before registering new bytes, it reopens on this one only when no failed result governs the current version; if an earlier failed or cancelled attempt registered this version, or the work registered bytes first, review waits for an explicit recovery."
                        : data?.reviewable?.reason === "replacement_failed"
                            ? "No review can start on this version: its bytes were registered by a revision attempt that failed or was cancelled and were never declared ready. Review reopens on the new version an explicit recovery delivers."
                            : "No review can start until the current revision is ready."}
                </p>
            )}
            {canNote && (
                <button type="button" onClick={startDocumentNote} className="inline-flex w-full items-center justify-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-xs max-lg:min-h-11 text-slate-200 hover:border-cyan-500/50">
                    <MessageSquarePlus size={13} /> {noteButtonLabel}
                </button>
            )}
            <div className="hidden lg:block">{composerPanel}</div>
            {isDraft && (
                <div>
                    <label className="block text-[11px] font-semibold text-slate-300" htmlFor="review-summary">Summary (optional, saved as you type)</label>
                    <textarea id="review-summary" value={summary} onChange={(e) => onSummaryChange(e.target.value)} placeholder="Overall impression, decisions, what to do next…" className="mt-1 h-20 w-full resize-y rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-100 outline-none focus:border-cyan-500/60" />
                    {summaryRestored && (
                        <p role="status" data-summary-restored="" className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-amber-200">
                            Summary restored from this browser after the page reloaded; it is not saved yet.
                            <button type="button" onClick={() => { if (summaryTimer.current) { window.clearTimeout(summaryTimer.current); summaryTimer.current = null; } void persistSummary(summary); }} className="underline">Save now</button>
                        </p>
                    )}
                </div>
            )}
            {!isDraft && !reviewOffScreen && review?.summary && (
                <div>
                    <div className="text-[11px] font-semibold text-slate-300">Summary</div>
                    <p className="mt-1 whitespace-pre-wrap text-sm text-slate-200">{review.summary}</p>
                </div>
            )}
            <div>
                <div className="mb-1.5 text-[11px] font-semibold text-slate-300">
                    Comments ({comments.length})
                    {[passageComments.length > 0 && `${passageComments.length} passage`, mediaComments.length > 0 && `${mediaComments.length} on media`, documentNotes.length > 0 && `${documentNotes.length} whole-document`].filter(Boolean).length > 1
                        ? ` · ${[passageComments.length > 0 && `${passageComments.length} passage`, mediaComments.length > 0 && `${mediaComments.length} on media`, documentNotes.length > 0 && `${documentNotes.length} whole-document`].filter(Boolean).join(", ")}`
                        : ""}
                </div>
                {commentList}
            <InlineSuggestionApplications state={suggestions} comments={comments} />
            </div>
            {isDraft && !finishOpen && (
                <button type="button" onClick={() => setFinishOpen(true)} className="inline-flex w-full items-center justify-center gap-1 rounded-md border border-emerald-500/50 bg-emerald-500/15 px-3 py-2 text-sm font-semibold text-emerald-100 hover:bg-emerald-500/25 max-lg:min-h-11" data-finish-button="">
                    <Send size={14} /> Finish review
                </button>
            )}
            {finishPanel}
            {data && !data.archive && <ReviewRequirements key={data.document.id} document={data.document} onRefresh={load} />}
        </div>
    );

    const navigatorTitle = mediaType === "markdown" ? "Contents" : mediaType === "design" ? "Screens" : "Markers";
    const outlinePanel = (
        <nav aria-label={navigatorTitle} className="text-xs" data-outline="">
            <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500"><ListTree size={12} /> {navigatorTitle}</div>
            {mediaType === "markdown" ? (
                outline.length === 0 ? <p className="text-slate-500">No headings.</p> : (
                    <ul className="space-y-1">
                        {outline.map((entry) => (
                            <li key={entry.id} style={{ paddingLeft: `${Math.max(0, entry.level - 1) * 10}px` }}>
                                <button type="button" onClick={() => jumpTo(entry.line)} className="w-full truncate text-left text-slate-300 hover:text-cyan-200" title={entry.text}>{entry.text}</button>
                            </li>
                        ))}
                    </ul>
                )
            ) : mediaType === "design" ? (
                <ul className="space-y-1" data-navigator-screens="">
                    {assets.filter((a) => a.role === "screen").map((a) => (
                        <li key={a.asset_key}>
                            <button type="button" onClick={() => { setFocusAsset(a.asset_key); setOutlineOpen(false); }} className={`w-full truncate text-left hover:text-cyan-200 ${focusAsset === a.asset_key ? "text-cyan-200" : "text-slate-300"}`} title={a.label ?? a.asset_key}>
                                {a.label} <span className="text-slate-500">{[a.direction, a.appearance].filter(Boolean).join(" · ")}</span>
                                {pins.byAsset[a.asset_key]?.length ? <span className="ml-1 rounded-full bg-amber-400/20 px-1 text-[10px] text-amber-200">{pins.byAsset[a.asset_key].length}</span> : null}
                            </button>
                        </li>
                    ))}
                </ul>
            ) : (
                <ul className="space-y-1" data-navigator-markers="">
                    {mediaComments.length === 0 && <li className="text-slate-500">No markers yet.</li>}
                    {mediaComments.map((c) => (
                        <li key={c.id}>
                            <button type="button" onClick={() => jumpToComment(c)} className="flex w-full items-center gap-1.5 text-left text-slate-300 hover:text-cyan-200">
                                <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-400 px-1 text-[10px] font-bold text-slate-950">{pins.indexOf[c.id]}</span>
                                <span className="truncate">{commentLabel(c)}</span>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </nav>
    );

    /** The stage for the current media type and revision. */
    const stage = (() => {
        if (!data || !doc) return null;
        if (editing && data.revision) {
            return <TextEditor content={currentContent} mediaType={mediaType} baseRevisionHash={data.revision.content_hash} onSave={onEditSave} onCancel={() => setEditing(false)} onReload={() => { setEditing(false); void load(); }} />;
        }
        const revisionId = shownRevision?.id ?? null;
        const src = primary ? assetUrl(doc.id, primary.asset_key, { revision: revisionId }) : rawDocumentUrl(doc.id, { revision: revisionId });
        if (showSource && textual) {
            return <PlainText content={shownContent} mono counts={commentCounts} selected={selected} />;
        }
        switch (mediaType) {
            case "markdown":
                return <DocumentMarkdown content={shownContent} sourceHighlight={sourceHighlight} selected={selected} commentCounts={commentCounts} interactive={canAnnotate || !!suggestions.selectingFor} onBlockSelect={startPassageComment} />;
            case "text":
            case "code":
            case "json":
                return <PlainText content={shownContent} mono={mediaType !== "text"} counts={commentCounts} selected={selected} onLine={canAnnotate ? (n) => startPassageComment({ start: n, end: n }) : undefined} />;
            case "html":
                return primary ? <PrototypeViewer src={src} assetKey={primary.asset_key} title={doc.title} pins={(pins.byAsset[primary.asset_key] ?? []).filter((p) => p.point).map((p) => ({ id: p.id, index: p.index, x: p.point!.x, y: p.point!.y, viewport: p.viewport, label: p.label, resolved: p.resolved }) as PointPin)} selectedPinId={selectedComment} onSelectPin={setSelectedComment} annotate={canAnnotate} onPoint={(point) => startPoint(primary.asset_key, point)} onLoadState={mediaLoad} /> : null;
            case "image":
            case "svg":
                return primary ? <ImageViewer src={src} alt={doc.title} assetKey={primary.asset_key} width={primary.width} height={primary.height} pins={pins.byAsset[primary.asset_key] ?? []} selectedPinId={selectedComment} onSelectPin={setSelectedComment} annotate={canAnnotate} onRegion={(region) => startRegion(primary.asset_key, region)} onLoadState={mediaLoad} /> : null;
            case "video":
            case "audio":
                return primary ? <VideoViewer src={src} assetKey={primary.asset_key} kind={mediaType} mimeType={primary.mime_type} markers={pins.time[primary.asset_key] ?? []} selectedMarkerId={selectedComment} onSelectMarker={setSelectedComment} annotate={canAnnotate} onTimestamp={startTimestamp} onLoadState={mediaLoad} seekTo={seekTo} /> : null;
            case "pdf":
                return primary ? <PdfViewer src={src} assetKey={primary.asset_key} markers={pins.pages[primary.asset_key] ?? []} selectedMarkerId={selectedComment} onSelectMarker={setSelectedComment} annotate={canAnnotate} onPage={startPage} onLoadState={mediaLoad} requestedPage={requestedPage} /> : null;
            case "design":
                return data.manifest ? (
                    <DesignPackageViewer
                        documentId={doc.id}
                        revisionId={revisionId}
                        manifest={data.manifest}
                        assets={assets}
                        pins={{ byAsset: pins.byAsset, selectedId: selectedComment, onSelect: setSelectedComment }}
                        annotate={canAnnotate}
                        onScreenRegion={startRegion}
                        onPreviewPoint={startPoint}
                        onLoadState={mediaLoad}
                        requestedAssetKey={focusAsset}
                        selectedDirection={selectedDirection}
                    />
                ) : <PlainText content={shownContent} mono counts={commentCounts} selected={selected} />;
            default:
                return <DocumentMarkdown content={shownContent} sourceHighlight={sourceHighlight} selected={selected} commentCounts={commentCounts} interactive={canAnnotate || !!suggestions.selectingFor} onBlockSelect={startPassageComment} />;
        }
    })();

    // The rails stick where they start, just below the header, and end above the floating status dock, audio, voice and
    // feedback controls (lib/floating-controls), so their last controls, Finish review among them, scroll into open space
    // whether or not the page has scrolled. vh is divided by the display scale: under the body zoom 100vh is taller than
    // the window. Too short a window for that and they scroll with the page, which ends past the controls (layout
    // paddingBottom, root scroll padding); the header's height as scroll margin keeps focus from parking a control under it.
    const railPosition = railsFlow
        ? "[&_*]:scroll-mt-[var(--review-rail-top,6rem)]"
        : "sticky top-[var(--review-rail-top,6rem)] max-h-[max(8rem,calc(100vh/var(--nexus-display-scale,1)-var(--review-rail-top,6rem)-var(--nexus-floating-bottom,6rem)))] overflow-y-auto";

    return (
        <main className={`min-h-screen bg-slate-950 text-slate-200 selection:bg-cyan-500/30 ${REVIEW_TAP_TARGETS}`} data-document-review-page="" data-media-type={mediaType} style={headerHeight === null ? undefined : ({ "--review-rail-top": `calc(${headerHeight}px + 1.25rem)`, "--review-rail-tail": `${railsFlow ? 0 : railTail}px` } as CSSProperties)}>
            {/* A slim bar: where you are, what you can do, what this is. Sticky on desktop only; on a phone and a tablet it
                scrolls away and the bottom bar below keeps the drawers reachable (2026-10-24). The brief is not in here: pinned,
                it covered half the window at 100% and three quarters at 150% (task 3f8d291a), so it opens the stage column below
                and scrolls away with the page, and the rails, measured from this bar alone, stick just under it. */}
            <header ref={headerRef} className="z-40 border-b border-slate-800 bg-slate-950/90 backdrop-blur-md lg:sticky lg:top-0" data-review-header="">
                {/* Row 1: where you are and what you can do. Row 2: what this is. */}
                <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-x-3 gap-y-1.5 px-4 pt-2">
                    <div className="hidden min-w-0 lg:block">
                        <Breadcrumbs
                            parents={doc?.task_id
                                ? [{ label: "Task Board", href: "/task-board" }, { label: task?.title || "Task", href: `/task/${doc.task_id}` }]
                                : doc?.project_id
                                    ? [{ label: project?.name || "Project", href: `/project/${doc.project_id}` }]
                                    : [{ label: "Reviews", href: "/documents" }]}
                            current={doc?.title || "Document"}
                        />
                    </div>
                    {/* Phone and tablet: one step back instead of the full trail, as a full-height tap target. */}
                    <Link href={doc?.task_id ? `/task/${doc.task_id}` : doc?.project_id ? `/project/${doc.project_id}` : "/documents"} className="flex min-h-11 min-w-0 max-w-[55%] items-center text-sm text-slate-400 hover:text-white lg:hidden" data-back-link="">
                        {/* The ellipsis belongs on a block inside the flex link: a flex container does not draw one. */}
                        <span className="truncate">← {doc?.task_id ? task?.title || "Task" : doc?.project_id ? project?.name || "Project" : "Reviews"}</span>
                    </Link>
                    <Link href="/documents" className="flex shrink-0 items-center gap-1 text-sm text-slate-400 hover:text-white max-lg:min-h-11" data-all-documents-link="">
                        <FileCheck2 size={14} /> Reviews
                    </Link>
                    <div className="ml-auto flex max-w-full shrink-0 items-center gap-1.5 overflow-x-auto text-xs [scrollbar-width:none] sm:flex-wrap sm:overflow-visible" data-header-actions="">
                        {canEdit && (
                            <button type="button" onClick={() => { setEditing(true); setShowSource(false); setComposer(null); }} className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border max-lg:min-h-11 border-cyan-500/50 bg-cyan-500/10 px-2.5 py-1.5 text-cyan-100 hover:bg-cyan-500/20" data-edit-button="">
                                <Pencil size={13} /> Edit
                            </button>
                        )}
                        {textual && !editing && (
                            <button type="button" onClick={() => setShowSource((v) => !v)} className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border max-lg:min-h-11 px-2.5 py-1.5 ${showSource ? "border-cyan-500/60 text-cyan-200" : "border-slate-700 text-slate-300 hover:border-slate-500"}`} aria-pressed={showSource}>
                                {showSource ? <FileText size={13} /> : <FileCode size={13} />} {showSource ? "Rendered" : "Source"}
                            </button>
                        )}
                        {data && (
                            <button type="button" onClick={() => setEvidenceOpen(true)} className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border max-lg:min-h-11 border-slate-700 px-2.5 py-1.5 text-slate-300 hover:border-slate-500" data-evidence-button="">
                                <ShieldCheck size={13} /> Evidence
                            </button>
                        )}
                        {doc && (
                            <>
                            {shownRevision && ['markdown', 'pdf', 'image', 'video'].includes(mediaType) && <PresentDocumentButton documentId={doc.id} revisionId={shownRevision.id} contentHash={shownRevision.content_hash} />}
                            <a href={rawDocumentUrl(doc.id, { revision: showingEarlier ? shownRevision?.id : null, download: true })} className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border max-lg:min-h-11 border-slate-700 px-2.5 py-1.5 text-slate-300 hover:border-slate-500">
                                <Download size={13} /> Download
                            </a>
                            </>
                        )}
                        <button type="button" onClick={() => void copyLink()} className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border max-lg:min-h-11 border-slate-700 px-2.5 py-1.5 text-slate-300 hover:border-slate-500">
                            {linkCopied ? <Check size={13} className="text-emerald-300" /> : null} {linkCopied ? "Link copied" : "Copy link"}
                        </button>
                    </div>
                </div>
                <div className="mx-auto max-w-[1600px] px-4 pb-2.5 pt-1.5">
                    <div className="flex min-w-0 items-center gap-2">
                        <span className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ${mediaTone(mediaType)}`} data-media-chip="">
                            <MediaIcon type={mediaType} size={12} /> {mediaLabel(mediaType)}
                        </span>
                        <h1 className="min-w-0 truncate text-base font-semibold leading-snug text-white" title={doc?.title}>{doc?.title || "Document"}</h1>
                    </div>
                    {/* One line on desktop, so the pinned bar stays slim at every display scale: the long task title truncates. */}
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 lg:flex-nowrap lg:overflow-hidden lg:whitespace-nowrap" data-header-status="">
                        <DocumentStatusBadge status={data?.review_status} prefix />
                        {doc?.kind && doc.kind !== mediaType && <span className="uppercase tracking-wide">{doc.kind}</span>}
                        {asOf && <span>as of {asOf}</span>}
                        {shownRevision && (
                            <span title={shownRevision.content_hash} data-revision-chip="" data-version={shownRevision.version ?? undefined}>
                                {shownRevision.version ? `v${shownRevision.version} · ` : ""}rev {shownRevision.content_hash.slice(0, 8)} · captured {formatWhen(shownRevision.captured_at)}{shownRevision.source === "nexus_edit" ? " · edited in Nexus" : ""}{showingEarlier ? " · earlier version" : ""}
                            </span>
                        )}
                        {data?.readiness && (
                            <span className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-px ${data.readiness.ready ? "border-emerald-500/40 text-emerald-200" : "border-rose-500/40 text-rose-200"}`} data-readiness-chip={data.readiness.ready ? "ready" : "not-ready"} title="Whether every required visual of this revision is servable">
                                {data.readiness.ready ? <CheckCircle2 size={10} /> : <AlertTriangle size={10} />} visuals {data.readiness.required_ok}/{data.readiness.required_total}
                            </span>
                        )}
                        {task && (
                            <span className="lg:flex lg:min-w-0 lg:items-center lg:gap-1">
                                from <Link href={`/task/${task.id}`} className="text-cyan-300 hover:underline max-lg:inline-flex max-lg:min-h-11 max-lg:items-center lg:min-w-0 lg:truncate" title={task.title || task.id}>{task.title || task.id}</Link>
                                {(task.status || task.status_message) && (
                                    <span className="ml-1.5 shrink-0 rounded border border-slate-700 px-1.5 py-px text-slate-400" data-task-status="" title="Status of the task that produced this document (execution and QA), not your decision on the document">
                                        Task: {[task.status, task.status_message].filter(Boolean).join(" · ")}
                                    </span>
                                )}
                            </span>
                        )}
                        {project && <span>in <Link href={`/project/${project.id}`} className="text-cyan-300 hover:underline max-lg:inline-flex max-lg:min-h-11 max-lg:items-center">{project.name || project.id}</Link></span>}
                    </div>
                </div>
            </header>

            <div ref={gridRef} className="mx-auto max-w-[1600px] px-4 py-5 max-lg:pb-20 lg:grid lg:grid-cols-[200px_minmax(0,1fr)_380px] lg:gap-6">
                {/* Sticky or in the page flow: see railPosition. The negative margin stretches each rail column over the
                    footer to the floating controls (railTail), so a sticky rail stays below the header to the end of the page. */}
                <aside className="hidden lg:mb-[calc(var(--review-rail-tail,0px)*-1)] lg:block">
                    <div className={`${railPosition} pr-2`} data-rail-position={railsFlow ? "flow" : "sticky"}>{outlinePanel}</div>
                </aside>

                <article className="min-w-0" data-stage="">
                    {/* The brief opens the stage and scrolls away with it, folded to the ask until "Show details": it is never
                        inside the sticky bar, and in the stage column the rails still start where they stick (task 3f8d291a). */}
                    {brief && (
                        <section className="mb-4 max-w-3xl" aria-label="Brief" data-review-brief="">
                            <HumanBriefBlock brief={brief} compact collapsible="always" />
                        </section>
                    )}
                    {/* Decisions first (task 50aa5747): what Robert is asked to decide, answered here, sent with Finish review. */}
                    {staleOutsideCard.length > 0 && <StaleAnswersNotice stale={staleOutsideCard} decisions={data?.decision_items} onClear={clearAnswers} />}
                    {data?.decision_items && choices && (
                        <DocumentChoices decisions={data.decision_items} view={choices} stale={unsendable} onSave={saveAnswer} onClear={clearAnswer} onSend={openFinishForAnswers} onNewRound={() => void startNewReview()} />
                    )}
                    {loadError && (
                        <div role="alert" className="mb-4 flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-200">
                            <AlertTriangle size={16} className="mt-0.5 shrink-0" /> {loadError}
                            <button type="button" onClick={() => void load()} className="ml-auto underline">Retry</button>
                        </div>
                    )}
                    {!data && !loadError && <div className="flex min-h-[320px] items-center justify-center text-cyan-300"><Loader2 className="animate-spin" size={28} /></div>}
                    {versionNotice && (
                        <div role="status" className="mb-4 flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-100" data-version-notice="">
                            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                            <span className="min-w-0 flex-1">{versionNotice} Nothing was recorded; the page now shows the document as it is.</span>
                            <button type="button" onClick={() => setVersionNotice(null)} className="underline">Dismiss</button>
                        </div>
                    )}
                    {data && replacement && showReplacement && (
                        // Replacement work (contract §12), on desktop and phone alike: what is happening to this document, by which task, and what this version still takes.
                        <div role="status" className={`mb-4 flex flex-wrap items-center gap-2 rounded-lg border p-3 text-xs ${replacement.open ? "border-cyan-500/40 bg-cyan-500/10 text-cyan-100" : replacement.state === "failed" ? "border-rose-500/40 bg-rose-500/10 text-rose-100" : "border-slate-700 bg-slate-900/60 text-slate-300"}`} data-replacement-banner={replacement.state}>
                            <span className={`inline-flex shrink-0 items-center rounded-full border px-1.5 py-px ${replacementStateLabel(replacement.state).tone}`}>{replacementStateLabel(replacement.state).text}{replacement.attempt > 1 ? ` · attempt ${replacement.attempt}` : ""}</span>
                            <span className="min-w-0 flex-1">
                                {replacement.open ? (
                                    <>
                                        A new version of this document is being produced
                                        {replacement.task_id ? <> by <Link href={replacement.links?.task_path ?? `/task/${encodeURIComponent(replacement.task_id)}`} className="underline" data-replacement-task-link="">revision task {replacement.task_id.slice(0, 8)}</Link></> : null}
                                        {replacement.detail ? <> (<ReplacementDetail text={replacement.detail} />)</> : null}. You are reading the current version{data.version?.current_version ? ` (v${data.version.current_version})` : ""}; it takes no new review, decision or edit until the new version is ready. If the work fails or is cancelled before registering new bytes, this version reopens only when no failed result governs the current version; if an earlier failed or cancelled attempt registered this version, or the work registered bytes first, review waits for an explicit recovery. Earlier comments and decisions are kept.
                                    </>
                                ) : (
                                    <>
                                        The last attempt to produce a new version {replacement.state === "failed" ? "failed" : "was cancelled"}{replacement.detail ? <>: <ReplacementDetail text={replacement.detail} /></> : null}
                                        {replacement.task_id ? <> (<Link href={replacement.links?.task_path ?? `/task/${encodeURIComponent(replacement.task_id)}`} className="underline" data-replacement-task-link="">revision task {replacement.task_id.slice(0, 8)}</Link>)</> : null}.{" "}
                                        {closedByFailure
                                            ? <>You are reading the bytes that attempt registered{data.version?.current_version ? ` (v${data.version.current_version})` : ""}; they were never declared ready, so this version takes no review, decision or edit. The previous version and its decisions stay on record in History. Review reopens on the new version an explicit recovery delivers, never by reopening this one.</>
                                            : <>This version stays current and reviewable; a retry is a new attempt, never a silent reopening of the old one.</>}
                                    </>
                                )}
                            </span>
                        </div>
                    )}
                    {/* Retiring replaced documents (contract §13): what replaced this one, what this one replaced, and who
                        named this one but left it waiting, with every reason. A manual close shows in the same form. */}
                    {/* Archiving (contract §16): an archived record says so, names the record that stands and offers Restore;
                        the record that stands names the records archived in its favour. */}
                    {data?.archive && <ArchiveBanner archive={data.archive} documentId={data.document.id} onRestored={() => load()} />}
                    {data?.archived_records && <ArchivedRecordsNotice records={data.archived_records} />}
                    {data?.retirement && <RetirementBanner retirement={data.retirement} />}
                    {data?.named_as_replaced && <NamedAsReplacedNotice items={data.named_as_replaced} />}
                    {data?.replaces && <ReplacesPanel replaces={data.replaces} />}
                    {/* An archived record shows its stored revision without reading the file; that is not a missing file. */}
                    {data && data.file_state !== "ok" && !data.archive && (
                        <div role="status" className="mb-4 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-100">
                            The file on disk is currently unavailable ({data.file_error || data.file_state}). Showing the last captured revision{VISUAL_NOTE(mediaType)}.
                        </div>
                    )}
                    {/* Which version is on screen (task 381916df). The latest gets a calm check-mark badge and nothing to read;
                        an earlier one says plainly that it is not the latest, with the way back. */}
                    {data && showingEarlier && (
                        <div role="status" className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-100" data-version-marker="earlier" data-earlier-revision={shownRevision?.id ?? ""}>
                            <HistoryIcon size={14} className="shrink-0" aria-hidden="true" />
                            <span className="min-w-0 flex-1"><strong className="font-semibold">Earlier version, not the latest</strong> (rev {shownHash}{earlierIndex >= 0 && earlierTargets.length > 1 ? <span data-earlier-position="">; {earlierIndex + 1} of {earlierTargets.length} earlier versions with comments</span> : null}). Comments shown are the ones written on this version; decisions apply to the latest (rev {latestHash}).</span>
                            {nextEarlier && (
                                <button type="button" onClick={() => void openEarlier(nextEarlier)} className="rounded-md border border-amber-400/30 px-2 py-1 text-amber-100/80 hover:bg-amber-500/20" data-next-earlier="">
                                    Another earlier version
                                </button>
                            )}
                            <button type="button" onClick={() => setViewRevision("current")} className="rounded-md border border-amber-400/50 px-2 py-1 text-amber-100 hover:bg-amber-500/20" data-view-latest="">
                                Back to latest version
                            </button>
                        </div>
                    )}
                    {data?.revision && !showingEarlier && !editing && (
                        <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2" data-version-marker="latest">
                            <span role="status" className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/50 bg-emerald-500/15 px-3 py-1 text-sm font-semibold text-emerald-100" data-latest-version-badge="">
                                <CheckCircle2 size={16} className="shrink-0 text-emerald-300" aria-hidden="true" /> Latest version
                            </span>
                            {earlierTargets.length > 0 && (
                                <button type="button" onClick={() => void openEarlier(earlierTargets[0])} className="inline-flex items-center text-xs text-slate-400 underline decoration-slate-600 underline-offset-2 hover:text-slate-200" data-view-earlier="">
                                    View earlier version
                                </button>
                            )}
                            {documentChanged && !isDraft && reviewable && (
                                <button type="button" onClick={() => void startNewReview()} className="rounded-md border border-cyan-400/50 px-2 py-1 text-xs text-cyan-100 hover:bg-cyan-500/20">Review this revision</button>
                            )}
                            {earlierError && <span role="alert" className="text-xs text-rose-200" data-earlier-error="">{earlierError}</span>}
                        </div>
                    )}
                    {data && <OutgoingCard data={data} viewingCurrent={!showingEarlier} onRefresh={load} />}
                    {/* The decision heads the review rail (desktop) and the Review & decide drawer (phone), so the stage stays the visual. */}
                    {stage}
                </article>

                <aside className="hidden lg:mb-[calc(var(--review-rail-tail,0px)*-1)] lg:block">
                    <div className={`${railPosition} rounded-xl border border-slate-800 bg-slate-900/40 p-3`} data-rail-position={railsFlow ? "flow" : "sticky"}>{reviewPanel}</div>
                </aside>
            </div>

            {/* Phone bar: the navigator and the review open from here, so they stay one tap away however far the page has
                scrolled. It sits on the floating controls' reserve (lib/floating-controls), above the status and voice docks,
                and under the sheets and drawers, whose overlays cover it. */}
            <div className="fixed inset-x-0 z-[60] flex gap-2 border-t border-slate-800/80 bg-slate-950/95 px-4 py-2 backdrop-blur-md lg:hidden" style={{ bottom: "var(--nexus-floating-bottom, 0px)" }} data-phone-bar="">
                <button type="button" onClick={() => setOutlineOpen(true)} className="inline-flex min-h-11 flex-1 items-center justify-center gap-1 rounded-md border border-slate-700 bg-slate-900 py-2 text-xs text-slate-200" data-open-navigator="">
                    <ListTree size={13} /> {navigatorTitle}
                </button>
                <button type="button" onClick={() => setReviewOpen(true)} className="inline-flex min-h-11 flex-1 items-center justify-center gap-1 rounded-md border border-cyan-500/40 bg-cyan-500/10 py-2 text-xs text-cyan-100" data-open-review="">
                    <MessageSquare size={13} /> Review &amp; decide ({comments.length})
                </button>
            </div>

            {/* Phone sheets and drawers pad their ends past the mini player and feedback launcher, which stay on top of them,
                and at least 4.5rem past the bottom-left issue pill (Next's dev indicator on the supervised :3000, about 4rem
                tall with its inset), so Finish review and Send to Praxis end in open space (task 3f8d291a); the scroll padding
                keeps a focused or scrolled-to control out from under them too. */}
            {/* Phone: composer sheet */}
            {composer && (
                <div className="fixed inset-x-0 bottom-0 z-[70] max-h-[calc(70vh/var(--nexus-display-scale,1))] overflow-y-auto border-t border-cyan-500/40 bg-slate-950 p-3 pb-[max(4.5rem,var(--nexus-floating-overlay-bottom,0px))] scroll-pb-[var(--nexus-floating-overlay-bottom,0px)] shadow-2xl lg:hidden" data-composer-sheet="">
                    {composerPanel}
                </div>
            )}

            {/* Phone: navigator drawer */}
            {outlineOpen && (
                <div className="fixed inset-0 z-[80] lg:hidden" role="dialog" aria-label={navigatorTitle}>
                    <button type="button" aria-label={`Close ${navigatorTitle.toLowerCase()}`} onClick={() => setOutlineOpen(false)} className="absolute inset-0 bg-black/60" />
                    <div className="absolute inset-x-0 bottom-0 max-h-[calc(75vh/var(--nexus-display-scale,1))] overflow-y-auto rounded-t-2xl border-t border-slate-700 bg-slate-950 p-4 pb-[max(4.5rem,var(--nexus-floating-overlay-bottom,0px))] scroll-pb-[var(--nexus-floating-overlay-bottom,0px)]">
                        <div className="mb-2 flex justify-end"><button type="button" onClick={() => setOutlineOpen(false)} aria-label="Close" className="inline-flex min-h-11 min-w-11! items-center justify-center rounded text-slate-400"><X size={16} /></button></div>
                        {outlinePanel}
                    </div>
                </div>
            )}

            {/* Phone: review drawer */}
            {reviewOpen && (
                <div className="fixed inset-0 z-[80] lg:hidden" role="dialog" aria-label="Your review">
                    <button type="button" aria-label="Close review" onClick={() => setReviewOpen(false)} className="absolute inset-0 bg-black/60" />
                    <div className="absolute inset-x-0 bottom-0 max-h-[calc(85vh/var(--nexus-display-scale,1))] overflow-y-auto rounded-t-2xl border-t border-slate-700 bg-slate-950 p-4 pb-[max(4.5rem,var(--nexus-floating-overlay-bottom,0px))] scroll-pb-[var(--nexus-floating-overlay-bottom,0px)]" data-review-drawer="">
                        <div className="mb-2 flex justify-end"><button type="button" onClick={() => setReviewOpen(false)} aria-label="Close" className="inline-flex min-h-11 min-w-11! items-center justify-center rounded text-slate-400"><X size={16} /></button></div>
                        {reviewPanel}
                    </div>
                </div>
            )}

            {data && <EvidenceDrawer data={data} assets={assets} loadStates={loadStates} open={evidenceOpen} onClose={() => setEvidenceOpen(false)} />}
        </main>
    );
}

function VISUAL_NOTE(mediaType: MediaType): string {
    return ["markdown", "text", "code", "json"].includes(mediaType) ? "" : "; its assets still serve from the review store";
}
