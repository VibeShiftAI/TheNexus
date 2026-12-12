/**
 * DispatchStation — "Ops": the crew flow graph. The three CLI providers, the
 * local LLM, and the Praxis hub render as one network (see DispatchMap); each
 * provider node expands into one child node per live run (task run, QA review
 * run, council seat), with work flowing along the edges while it runs.
 * Role/progress data comes from the shared SSE stream (executor.progress /
 * task.* events) with a fallback to the run registry from Praxis
 * /api/dispatch/state; council state from /api/praxis/council/sessions,
 * polled fast while a council sits. The local node expands into the queue
 * jobs and direct calls on it (lib/local-activity.ts deriveLocalRows). Click a
 * node for the drill-down popup, the council chip for /council, or through to
 * /ops for the full console. The dispatch queue is the last thing in the panel.
 */
"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Send, ArrowUpRight } from "lucide-react";
import { useBoardState } from "@/hooks/use-board-state";
import { HudPanel } from "@/components/bridge/hud";
import { ExecutorDetailModal, type ExecutorId } from "@/components/bridge/executor-detail";
import { DispatchMap } from "./dispatch-map";
import { useCortex } from "@/components/cortex-provider";
import { useChatActivity } from "@/hooks/use-chat-activity";
import { useBridgeActivity } from "./activity-provider";
import { isDayWellUnderway } from "@/lib/day-underway";
import { useCouncilSessions } from "@/hooks/use-council-sessions";
import { dispatchStateIsFresh, useDispatchState } from "@/hooks/use-dispatch-state";
import { useSlotStages } from "@/hooks/use-slot-stages";
import { deriveCliLane } from "@/lib/cli-lane";
import { agentRunLookupFromBoard } from "@/lib/agent-run";
import { useOvernightProgress } from "@/hooks/use-overnight-progress";
import { deriveLocalRows, describeLocalActivity, localRowsNeedProgress, type LocalActivityQueue, type LocalStudioState, type OvernightProgress } from "@/lib/local-activity";
import type {
  AttemptStallState,
  CliConcurrencyState,
  CliQueueEntry,
  FleetPosture,
} from "@/lib/nexus";
import {
  getCouncilBenches,
  type CouncilBenchState,
  getCouncilArbiter,
  setCouncilArbiter,
  inAutoArbiterRotation,
  isLiveSession,
  type ArbiterSeat,
  type CouncilArbiterState,
} from "@/lib/council";

export interface ExecutorRun {
  /** Best-known model: the served one when the executor reported it, else the requested one. */
  model?: string;
  /** What the dispatch asked the CLI for. Absent on a Praxis that does not record it. */
  requestedModel?: string;
  requestedEffort?: string;
  /** What the executor itself reported it is running. Never inferred. */
  servedModel?: string;
  /** The task's slot for the day; rendered as `S<number>`, nothing when absent. */
  slotNumber?: number;
  /**
   * On a system agent run (kind "agent"): which agent it is and the purpose
   * its caller declared (Praxis run record `agentRun`). Read with
   * lib/agent-run.ts describeAgentRun.
   */
  agentRun?: unknown;
  taskId: string;
  executor: string;
  title: string;
  workspace?: string;
  kind: "task" | "qa" | "agent";
  phase: string;
  status: "active" | "completed" | "failed";
  startedAt: string;
  updatedAt: string;
  summary?: string;
}

/** A CLI conversation tied to a dispatched task (Praxis session-registry). */
export interface CliSession {
  taskId: string;
  executor: string;
  sessionId: string;
  workspace: string;
  model?: string;
  title?: string;
  status: "open" | "closed";
  openedAt: string;
  lastUsedAt: string;
  resumeCount: number;
  closedAt?: string;
  closeReason?: string;
}

/** The permanent chat CLI session for one backend (Praxis chat-cli-session). */
export interface ChatSessionState {
  sessionId?: string;
  openedAt?: string;
  lastActivityAt?: string;
  turns: number;
  pendingSeed?: string;
  compactAttempts?: number;
}

export interface DispatchHistoryRow {
  ts: string;
  caller: string;
  provider: string;
  model: string;
  latency_ms?: number | null;
  success: number | boolean;
  error?: string | null;
}

/** A scheduled job (cron), from the Praxis cron registry. */
export interface CronJob {
  key: string;
  label: string;
  description: string;
  category: "system" | "morning" | "market" | "ingestion" | "content" | "lars";
  cadence: string;
  schedule: string;
  timezone: string;
  paused: boolean;
  running: boolean;
  nextRun: string | null;
  lastRun: string | null;
  lastError: string | null;
}

export interface DispatchStateResponse {
  dispatchLog?: { id: string; title: string; status: string; dispatchedAt: string }[];
  cron?: CronJob[];
  executors?: {
    runs?: ExecutorRun[];
    /** CLI conversations per dispatched task, newest-first (open + recently closed). */
    sessions?: CliSession[];
    /** Safe read-only projection of the persisted continuation ledger. */
    usageWaits?: { available: boolean; items: import('@/lib/current-focus').FocusWait[] };
    history?: DispatchHistoryRow[];
    /** Executor dispatches since local midnight, from the persistent llm_calls log. */
    dispatchedToday?: { total: number; failed: number };
    /**
     * Tasks waiting for the machine-wide CLI slot, in the order Praxis will
     * pull them — index 0 is next out, which is where queue POSITION comes
     * from (Praxis publishes no explicit position field).
     */
    cliQueue?: CliQueueEntry[];
    /** The machine-wide CLI concurrency gate and its reason string. */
    cliConcurrency?: CliConcurrencyState;
    /** Fleet routing posture — which workers are routable right now. */
    posture?: FleetPosture;
    /** Runs that overran their attempt grace window. */
    attemptStalls?: AttemptStallState;
  };
  /** Permanent chat CLI sessions, keyed by backend (e.g. "claude-code"). */
  chatSessions?: Record<string, ChatSessionState>;
  localLlm?: LocalActivityQueue;
  lmStudio?: LocalStudioState;
  /** Mac Studio host snapshot (Praxis runs on the box the models run on). */
  system?: {
    memory?: { totalBytes?: number; availBytes?: number; availPct?: number; swapUsedBytes?: number | null };
  };
  /**
   * The current schedule day and the slot number each task holds on it, from
   * Praxis's day ledger (src/scheduler/slot-numbers.ts). Absent on a Praxis
   * that does not send it yet; runs and queue entries still carry their own.
   */
  slotNumbers?: { day?: string; tasks?: Record<string, number> };
}

/** "38.2 GB" — host-memory readouts. */
export function fmtGb(bytes: number) {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

export function DispatchStation() {
  const { activeItems, items, now: activityNow } = useBridgeActivity();
  // Deck-wide shared dispatch-state poller (see useDispatchState) — the crew
  // strip and task board read the same snapshot from one fetch loop.
  const dispatch = useDispatchState();
  const { state } = dispatch;
  const [inspecting, setInspecting] = useState<ExecutorId | null>(null);

  // Names for the ids an agent run's declared purpose carries (project, task).
  const { projects: boardProjects } = useBoardState();
  const agentLookup = useMemo(() => agentRunLookupFromBoard(boardProjects), [boardProjects]);

  // Council chamber: poll the session store fast while a council sits,
  // lazily otherwise (mirrors the /council page cadence).
  const [benches, setBenches] = useState<CouncilBenchState | null>(null);
  const { value: council } = useCouncilSessions({ followLive: true });
  const councilUpdatedAt = council?.fetchedAt ?? 0;
  const councilSessions = council?.sessions;
  const liveCouncil = useMemo(
    () => councilSessions?.find(isLiveSession) ?? null,
    [councilSessions],
  );
  // Key the poll effect on a stable boolean — keying on the session object
  // would tear the interval down on every fetch (fresh references each time).
  const councilSitting = Boolean(liveCouncil);
  const [arbiter, setArbiter] = useState<CouncilArbiterState | null>(null);
  useEffect(() => {
    let active = true;
    const load = async () => {
      if (document.hidden) return;
      try {
        const arb = await getCouncilArbiter();
        if (!active || document.hidden) return;
        setArbiter(arb);
        const roster = await getCouncilBenches();
        if (active) setBenches(roster);
      } catch {
        // Older Praxis without the endpoint — the badges just don't render.
      }
    };
    load();
    const t = setInterval(load, councilSitting ? 5_000 : 30_000);
    document.addEventListener("visibilitychange", load);
    return () => {
      active = false;
      clearInterval(t);
      document.removeEventListener("visibilitychange", load);
    };
  }, [councilSitting]);

  // Pin a seat as arbiter; clicking the pinned seat releases back to auto.
  const handleSetArbiter = useCallback(
    async (seat: ArbiterSeat) => {
      const target = arbiter?.preference === seat ? "auto" : seat;
      // Un-pinning a seat outside auto's rotation (Antigravity) cannot keep it
      // as the next writer, and only Praxis knows which rotation seat is due:
      // that state waits for Praxis's answer.
      setArbiter((prev) =>
        !prev
          ? prev
          : target !== "auto"
            ? { ...prev, preference: target, next: target }
            : inAutoArbiterRotation(prev, prev.next)
              ? { ...prev, preference: target }
              : prev,
      );
      try {
        setArbiter(await setCouncilArbiter(target));
      } catch {
        // Poll refetch reconciles if the write failed.
      }
    },
    [arbiter],
  );

  const today = state?.executors?.dispatchedToday;
  const memory = state?.system?.memory;

  // A dispatch response can arrive after the activity provider's last tick.
  const now = Math.max(activityNow, Date.now());
  const { conversationId } = useCortex();
  const chat = useChatActivity(conversationId, now);
  const available = dispatchStateIsFresh(dispatch, now);
  // What the local model is on. The overnight step is read only while a row on screen can show it.
  const activity = describeLocalActivity(state?.localLlm, state?.lmStudio, now);
  const localRows = (progress?: OvernightProgress | null) => deriveLocalRows(state?.localLlm, state?.lmStudio, activity, now, progress);
  const overnight = useOvernightProgress(available && localRowsNeedProgress(state?.localLlm, localRows()), dispatch.updatedAt, now);
  const rows = localRows(overnight);
  const councilAvailable = councilUpdatedAt > 0 && now - councilUpdatedAt < 65_000;

  const cliLane = useMemo(() => deriveCliLane(state ?? {}, now), [state, now]);
  // The slot tags on the run nodes and the queue take the colour of the task's stage, the same lookup Tactical's rows use.
  const slotOf = useSlotStages();

  // Zero dispatches since midnight only signals a stalled pipeline once the
  // day's well underway — before dawn it's just an early idle fleet.
  const running = available && (state?.executors?.runs ?? []).some((r) => r.status === "active" && activeItems.some(item => item.taskId === r.taskId));
  const degraded = today?.total === 0 && !running && isDayWellUnderway();

  return (
    <HudPanel
      icon={<Send size={16} />}
      title="OPS — DISPATCH"
      activity={(available && (activeItems.length > 0 || rows.length > 0)) || (councilAvailable && !!liveCouncil) ? "active" : "idle"}
      accent={degraded ? "amber" : "cyan"}
      className="dispatch-station flex h-full flex-col"
      headerRight={
        <>
          {(
            <span
              className={`w-[88px] truncate text-right text-[10px] tabular-nums ${degraded ? "font-semibold text-amber-400" : "text-slate-500"}`}
              title={`${today?.total ?? "Unknown"} dispatches since midnight${today && today.failed > 0 ? ` (${today.failed} failed)` : ""} — persistent count, survives Praxis restarts`}
            >
              {today?.total ?? "—"} today
            </span>
          )}
          <Link href="/ops" className={`flex items-center gap-1 text-[11px] ${degraded ? "text-amber-400 hover:text-amber-300" : "text-cyan-400 hover:text-cyan-300"}`}>
            console <ArrowUpRight size={12} />
          </Link>
        </>
      }
    >
      <DispatchMap
        view={cliLane}
        chat={chat}
        available={available}
        activeItems={activeItems}
        recentItems={items.filter(item => item.status !== "active" && item.channel !== "dispatch" && now - Date.parse(item.at) >= 0 && now - Date.parse(item.at) < 60_000)}
        councilAvailable={councilAvailable}
        bench={benches?.benches.find(b => b.name === (liveCouncil?.metadata?.preset ?? benches.defaultPreset)) ?? null}
        memory={memory}
        council={liveCouncil}
        local={{ summary: activity.summary, busy: rows.some(row => row.live), rows }}
        arbiter={arbiter}
        onSetArbiter={handleSetArbiter}
        onInspect={setInspecting}
        slotOf={slotOf}
        now={now}
        agentLookup={agentLookup}
      />

      {inspecting && <ExecutorDetailModal executor={inspecting} onClose={() => setInspecting(null)} />}
    </HudPanel>
  );
}
