/**
 * StatusDock: the small dock at the bottom left of every page (task 488d899a).
 *
 * It replaces the bottom event ticker, which ran every Praxis event along the
 * foot of the screen, unattached to the work it described; a task's working
 * steps now show on its Tactical card. The dock keeps what the ticker carried
 * that is not about one task:
 *   - the connection state, Live or Offline, always shown. Live needs a
 *     transport that is up and an API that answers: a transport can read open
 *     after the API has gone (the SSE stream rides next dev's /api proxy,
 *     which keeps the browser's side open when the API process dies, and the
 *     relay's heartbeat is an SSE comment the page never sees), so the
 *     connection lifecycle's probe has the last word, the same phase that
 *     puts "Nexus unreachable" in the connection banner;
 *   - the alert, on every page: input needed (amber), a recent task failure or
 *     a critical request (red), with its text and its link;
 *   - a link to pending input the alert is not about, and to the Inbox when
 *     the request list cannot be read;
 *   - the full event log (every event in the live buffer, each linked to where
 *     it can be followed up) and the display size control.
 * lib/floating-controls places it and keeps the mini player, the voice dock
 * and the feedback launcher clear of it; the alert rules live in
 * lib/event-log. Component-only exports: the root layout mounts it, and a
 * value export here would make every save reload every open page.
 */
"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { AlertTriangle, ScrollText, Siren } from "lucide-react";
import { DisplayScaleControl } from "@/components/display-scale";
import { HudModal } from "@/components/bridge/hud";
import { useLiveBoardState } from "@/components/live-board-state";
import { MAX_RECENT_EVENTS } from "@/components/live-board-state-logic";
import { useHitlInbox } from "@/hooks/use-hitl-inbox";
import { eventLogLines, fmtClock, selectDockAlert } from "@/lib/event-log";
import { FLOATING_EDGE, FLOATING_GAP, floatingControlRef } from "@/lib/floating-controls";

const FRAME = {
  red: "border-red-500/60 bg-red-950/90 shadow-[0_0_24px_rgba(239,68,68,0.3)]",
  amber: "border-amber-500/50 bg-amber-950/90 shadow-[0_0_24px_rgba(245,158,11,0.2)]",
  none: "border-slate-700/70 bg-slate-950/90",
} as const;

export function StatusDock() {
  const { recentEvents, connected: transportUp, phase } = useLiveBoardState();
  const connected = transportUp && phase !== "offline";
  const { pendingRequests, refreshing: inboxLoading, error: inboxError } = useHitlInbox();
  const [logOpen, setLogOpen] = useState(false);
  // A failure keeps the dock red for ten minutes: re-check every 30s so it ends on time without a new event.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const alert = selectDockAlert({ events: recentEvents, pendingRequests, inboxLoading, inboxError, now });
  const lines = logOpen ? eventLogLines(recentEvents) : [];
  const link = "inline-flex shrink-0 items-center text-xs font-semibold underline underline-offset-2";

  return (
    <div
      ref={floatingControlRef("status")}
      role="region"
      aria-label="Nexus status"
      data-status-dock=""
      data-alert={alert.level}
      style={{ left: FLOATING_EDGE, bottom: FLOATING_GAP }}
      className={`fixed z-30 flex max-w-[min(40rem,calc(100vw/var(--nexus-display-scale,1)-0.75rem-var(--nexus-status-right,0.75rem)))] flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border p-1.5 shadow-xl backdrop-blur-md transition-colors duration-500 motion-reduce:transition-none max-lg:[&_a]:min-h-11 max-lg:[&_button]:min-h-11 ${FRAME[alert.level]}`}
    >
      <span
        data-status-connection={connected ? "live" : "offline"}
        title={connected ? "Live: Praxis events arrive as they happen" : "Offline: no live connection to Praxis, so the page shows what it last received"}
        className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900/80 px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-300"
      >
        <span aria-hidden className={`h-2 w-2 rounded-full ${connected ? "bg-cyan-400" : "bg-slate-600"}`} />
        {connected ? "Live" : "Offline"}
      </span>

      {alert.level !== "none" && (
        <>
          <span
            data-status-alert={alert.level}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-1 text-[10px] font-bold uppercase tracking-wider ${
              alert.level === "red"
                ? "border-red-500/60 bg-red-500/15 text-red-300 motion-safe:animate-pulse"
                : "border-amber-500/50 bg-amber-500/15 text-amber-300"
            }`}
          >
            {alert.level === "red" ? <Siren size={11} aria-hidden /> : <AlertTriangle size={11} aria-hidden />}
            {alert.label}
          </span>
          {alert.text && (
            <span
              data-status-alert-text=""
              title={alert.text}
              className={`line-clamp-2 min-w-0 flex-1 basis-48 text-xs [overflow-wrap:anywhere] ${alert.level === "red" ? "text-red-100" : "text-amber-100"}`}
            >
              {alert.text}
            </span>
          )}
          <Link href={alert.href} data-status-alert-link="" className={`${link} text-cyan-200`}>
            {alert.linkLabel} →
          </Link>
        </>
      )}
      {alert.otherPendingHref && (
        <Link href={alert.otherPendingHref} className={`${link} text-amber-200`}>
          Review pending input →
        </Link>
      )}
      {alert.inboxUnavailable && (
        <Link href="/inbox" className={`${link} text-amber-200`}>
          Request status unavailable: check the Inbox
        </Link>
      )}

      <button
        type="button"
        onClick={() => setLogOpen(true)}
        aria-label="Open full event log"
        aria-haspopup="dialog"
        title="Open full event log"
        className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-slate-600 bg-slate-900 px-2 py-1 text-xs font-medium text-slate-200 hover:border-cyan-300"
      >
        <ScrollText size={14} aria-hidden />
        Event log
      </button>
      <DisplayScaleControl />

      {logOpen && (
        <HudModal
          title="Event log"
          subtitle={`${lines.length} event${lines.length === 1 ? "" : "s"} in the live buffer, which keeps the latest ${MAX_RECENT_EVENTS}`}
          icon={<ScrollText size={15} />}
          accent={alert.level === "red" ? "red" : alert.level === "amber" ? "amber" : "cyan"}
          onClose={() => setLogOpen(false)}
          wide
        >
          <p className="mb-2 text-xs text-slate-400">
            Newest first. A task&apos;s working steps show on its Tactical card; older events, and work that is not a task, are on the Activity page.
          </p>
          <Link href="/activity" className="mb-4 block text-sm text-cyan-300">
            Memory, vault, execution & QA activity →
          </Link>
          {lines.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-500">Awaiting telemetry…</p>
          ) : (
            <ol aria-label="Live events, newest first" className="space-y-1 font-mono text-[11px]">
              {lines.map(line => (
                <li
                  key={line.key}
                  data-event-type={line.event.type}
                  className="flex items-start gap-2 rounded-md border border-slate-800/60 bg-slate-900/40 px-2.5 py-1.5"
                >
                  <span className="shrink-0 tabular-nums text-slate-600">{fmtClock(line.event.at)}</span>
                  <span title={line.event.type} className="w-[118px] shrink-0 truncate text-[10px] uppercase tracking-wide text-slate-500">
                    {line.event.type}
                  </span>
                  <Link
                    href={line.href}
                    className={`min-w-0 flex-1 break-words underline decoration-slate-700 underline-offset-4 hover:text-white ${line.tone}`}
                  >
                    {line.text}
                  </Link>
                </li>
              ))}
            </ol>
          )}
        </HudModal>
      )}
    </div>
  );
}
