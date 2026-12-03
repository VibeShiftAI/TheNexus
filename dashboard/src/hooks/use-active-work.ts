/**
 * useActiveWork: the name of what is executing right now, for the surfaces
 * that describe the core in words (the Praxis Core activity modal and the
 * orb's accessible name, ambient mode).
 *
 * The name is read from TASK-CORRELATED dispatch telemetry
 * (`GET /api/dispatches/active`): the in-flight `task_dispatches` row whose
 * outcome is still 'running'. Presence (the shared live-board context) and crew
 * activity (already-open connections) supply the name when Praxis itself, or a
 * crew executor with no dispatch row, is the one working. The only traffic of
 * its own is a small `/dispatches/active` poll, paused when the tab is hidden,
 * with memoized output to avoid flicker. The poll is event-driven
 * (useLiveRefetch) with the interval kept as the fallback, so a live transport
 * makes it prompt and a dead one makes it slow.
 */
"use client";

import { useMemo } from "react";
import { useLiveBoardState, useLiveRefetch } from "@/components/live-board-state";
import { useCrewActivity } from "./use-crew-activity";
import { createSharedPoll } from './shared-poll';
import type { PresenceActivity } from "@praxis/contract";

/** What this hook reads of an in-flight dispatch row from /api/dispatches/active. */
interface ActiveDispatch {
  taskId: string;
  kind: string;
  title: string | null;
}
interface ActiveResponse {
  active?: ActiveDispatch[];
}

// Light poll of the active-dispatch endpoint (matches the crew-strip cadence).
const POLL_MS = 10_000;
// Presence activities that mean Praxis itself is doing work.
const PRAXIS_BUSY: PresenceActivity[] = ["thinking", "executing", "waiting", "blocked"];

export interface ActiveWork {
  /** human-readable name of the task/activity in flight, if known */
  taskLabel: string | null;
}

const activeDispatches = createSharedPoll(async () => {
  const res = await fetch("/api/dispatches/active?limit=5", { cache: "no-store" });
  if (!res.ok) throw new Error(`active dispatches HTTP ${res.status}`);
  return ((await res.json()) as ActiveResponse).active ?? [];
});

export function useActiveWork(): ActiveWork {
  // P3-30 phase 2: presence and connectedness come from the ONE shared live
  // subscription rather than this hook's own EventSource.
  const { presence, connected } = useLiveBoardState();
  const { crew } = useCrewActivity();
  const { value: active } = activeDispatches.useSnapshot(POLL_MS);
  useLiveRefetch(["task", "dispatch"], activeDispatches.refresh, { immediate: false, fallbackPollMs: 0 });

  return useMemo(() => {
    const activity: PresenceActivity = connected ? (presence?.activity ?? "offline") : "offline";

    // Freshest in-flight dispatch is the authoritative source for the name.
    const dispatch = active?.[0] ?? null;
    const busyCrew = crew.filter((m) => m.state === "active");

    let taskLabel: string | null = null;
    if (dispatch) {
      const base = dispatch.title ?? `task ${dispatch.taskId.slice(0, 8)}`;
      taskLabel = dispatch.kind === "follow_up" ? `${base} · follow-up` : base;
    } else if (PRAXIS_BUSY.includes(activity) && presence?.summary) {
      // Praxis itself is working; there is no dispatch row to name.
      taskLabel = presence.summary;
    } else if (busyCrew.length > 0) {
      const m = busyCrew[0];
      taskLabel = m.detail ? `${m.label} · ${m.detail}` : m.label;
    } else if (presence?.summary) {
      taskLabel = presence.summary;
    }

    return { taskLabel };
  }, [presence, crew, active, connected]);
}
