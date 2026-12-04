/**
 * The live event log and the alert the status dock raises (task 488d899a).
 *
 * The bottom ticker that scrolled every event along the foot of each page is
 * gone: a task's working steps now show on its Tactical card. What the ticker
 * carried that is not about one task stays, in the status dock: the alert
 * (input needed, a recent failure, a critical request) with its link, the
 * connection state, the display size control and this log of every event in
 * the live buffer, each line linked to where it can be followed up.
 *
 * Pure on purpose: the dock renders it and the tests read it directly. Lines
 * are never cut here; the dock clamps the alert line with CSS and keeps the
 * whole text in its title, and the log wraps.
 */
import type { HITLRequest, StreamEvent } from "@praxis/contract";
import { activityFromStream, taskActivityHref } from "@/lib/bridge-activity";
import { describeHitlAction, selectPendingAlert } from "@/lib/alert-action";
import { pendingRequestTickerText } from "@/lib/ticker-text";

/** How long a task failure keeps the dock red (the ticker's window, unchanged). */
export const FAILURE_ALERT_WINDOW_MS = 10 * 60 * 1000;

/** One line of the event log for any event the live buffer holds; a type this list does not know yet shows its type name. */
export function describeEvent(e: StreamEvent): string {
    switch (e.type) {
        case "presence.changed":
            return `presence → ${e.presence.activity}${e.presence.summary ? `: ${e.presence.summary}` : ""}`;
        case "task.created":
            return `task created: ${e.task?.title ?? e.task?.id ?? "untitled"}`;
        case "task.updated":
            return "task updated";
        case "task.started":
            return `task ${e.taskId} started on ${e.executor}`;
        case "task.completed":
            return `task ${e.taskId} ${e.result?.outcome ?? "completed"}${e.result?.summary ? `: ${e.result.summary}` : ""}`;
        case "task.failed":
            return `task ${e.taskId} FAILED: ${e.error}`;
        case "task.blocked":
            return `task ${e.taskId} blocked: ${e.reason}`;
        case "hitl.created":
            return `Input requested: ${e.request?.question ?? "approval requested"}`;
        case "hitl.resolved":
            return `input resolved (${e.requestId})`;
        case "thinking.trace":
            return `thinking: ${e.content}`;
        case "schedule.updated":
            return `schedule updated: ${e.scheduledTasks.length} task${e.scheduledTasks.length === 1 ? "" : "s"}`;
        case "executor.progress":
            return `${e.progress.executor} · ${e.progress.phase}${
                e.progress.progressPct != null ? ` ${Math.round(e.progress.progressPct)}%` : ""
            }${e.progress.message ? `: ${e.progress.message}` : ""}`;
        case "council.update":
            return `council ${e.council.phase}: ${e.council.topic}`;
        case "trade.signal":
            return `trade signal ${e.signal.ticker} ${e.signal.direction}: ${e.signal.summary}`;
        case "trade.filled":
            return `trade filled ${e.fill.side} ${e.fill.qty} ${e.fill.ticker} at ${e.fill.px} (${e.fill.paperOrLive})`;
        case "trade.blocked":
            return `trade blocked ${e.ticker}${e.reason ? `: ${e.reason}` : ""}`;
        case "stream.reset":
            return "stream reset: resynchronizing";
        default:
            return (e as { type: string }).type;
    }
}

/** Where a log line leads: the request in the inbox, the task's activity, the council session, else the Activity page. */
export function eventHref(e: StreamEvent): string {
    if (e.type === "hitl.created") return `/inbox#${encodeURIComponent(e.request.id)}`;
    if (e.type === "hitl.resolved") return `/inbox#${encodeURIComponent(e.requestId)}`;
    const activity = activityFromStream(e)?.href;
    if (activity) return activity;
    if (e.type === "thinking.trace" && e.taskId) return taskActivityHref(e.taskId);
    if (e.type === "council.update") return `/council?session=${encodeURIComponent(e.council.sessionId)}`;
    return "/activity";
}

export function eventTone(e: StreamEvent): string {
    switch (e.type) {
        case "task.failed":
        case "task.blocked":
        case "trade.blocked":
            return "text-red-300";
        case "hitl.created":
            return "text-amber-300";
        case "task.completed":
            return "text-emerald-300";
        case "thinking.trace":
            return "text-violet-300";
        case "executor.progress":
        case "task.started":
            return "text-cyan-300";
        default:
            return "text-slate-300";
    }
}

export function fmtClock(iso: string): string {
    return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export interface EventLogLine {
    key: string;
    event: StreamEvent;
    text: string;
    href: string;
    tone: string;
}

/** Every event in the buffer, newest first as the buffer holds them. */
export function eventLogLines(events: readonly StreamEvent[]): EventLogLine[] {
    return events.map((event, i) => ({
        key: event.eventId ?? `at-${i}`,
        event,
        text: describeEvent(event),
        href: eventHref(event),
        tone: eventTone(event),
    }));
}

export type AlertLevel = "none" | "amber" | "red";

export interface DockAlert {
    level: AlertLevel;
    /** The chip's words: "input needed", "recent failure" or "request pending". */
    label: string | null;
    text: string | null;
    href: string;
    linkLabel: string;
    /** The pending request the alert is about, when it is one. */
    requestId: string | null;
    /** Pending requests exist but the alert is about something else (a failure outranks an ordinary request): link to the first. */
    otherPendingHref: string | null;
    /** The inbox could not be read, so no request alert can be trusted. */
    inboxUnavailable: boolean;
}

/**
 * The ticker's alert rules, unchanged: a task failure in the last ten minutes
 * turns the dock red; a pending request turns it amber, or red when it is
 * critical, and a critical request outranks a failure. The inbox snapshot is
 * the authority on what is still open: the bounded event ring cannot prove a
 * request is unanswered, and a transport error must not resurrect old asks.
 */
export function selectDockAlert({
    events,
    pendingRequests,
    inboxLoading,
    inboxError,
    now = Date.now(),
}: {
    events: readonly StreamEvent[];
    pendingRequests: readonly HITLRequest[];
    inboxLoading: boolean;
    inboxError: unknown;
    now?: number;
}): DockAlert {
    const alert: DockAlert = {
        level: "none",
        label: null,
        text: null,
        href: "/activity",
        linkLabel: "Review event details",
        requestId: null,
        otherPendingHref: null,
        inboxUnavailable: Boolean(inboxError),
    };
    const failure = events.find(
        (e): e is Extract<StreamEvent, { type: "task.failed" }> =>
            e.type === "task.failed" && now - new Date(e.at).getTime() < FAILURE_ALERT_WINDOW_MS,
    );
    if (failure) {
        alert.level = "red";
        alert.label = "recent failure";
        alert.text = describeEvent(failure);
        alert.href = taskActivityHref(failure.taskId);
        alert.linkLabel = "Review current task status";
    }
    const readable = !inboxLoading && !inboxError;
    const request = readable ? selectPendingAlert([...pendingRequests], alert.level === "red") : undefined;
    if (request) {
        const action = describeHitlAction(request);
        alert.level = request.priority === "critical" ? "red" : "amber";
        alert.label = request.priority === "critical" ? "request pending" : "input needed";
        alert.text = pendingRequestTickerText(request);
        alert.href = action.href;
        alert.linkLabel = action.linkLabel;
        alert.requestId = request.id;
    } else if (readable && pendingRequests.length > 0) {
        alert.otherPendingHref = `/inbox#${encodeURIComponent(pendingRequests[0].id)}`;
    }
    return alert;
}
