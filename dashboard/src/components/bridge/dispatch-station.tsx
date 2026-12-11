/**
 * DispatchStation — "Ops": the crew flow graph. The three CLI providers, the
 * local LLM, and the Praxis hub render as one network (see DispatchMap); each
 * provider node expands into one child node per live run (task run, QA review
 * run, council seat), with work flowing along the edges while it runs.
 * Role/progress data comes from the shared SSE stream (executor.progress /
 * task.* events) with a fallback to the run registry from Praxis
 * /api/dispatch/state; council state from /api/praxis/council/sessions,
 * polled fast while a council sits. Click a node for the drill-down popup,
 * the status line for /council, or through to /ops for the full console.
 */
"use client";

import { OvernightIngestion } from "./overnight-ingestion";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Send, ArrowUpRight, CalendarClock, AlertTriangle, Landmark } from "lucide-react";
import { useBoardState } from "@/hooks/use-board-state";
import { HudPanel } from "@/components/bridge/hud";
import { ExecutorDetailModal, type ExecutorId } from "@/components/bridge/executor-detail";
import { DispatchMap } from "./dispatch-map";
import { useCortex } from "@/components/cortex-provider";
import { useChatActivity } from "@/hooks/use-chat-activity";
import { useBridgeActivity } from "./activity-provider";
import { getBoardLaneId } from "@/lib/task-board";
import { isDayWellUnderway } from "@/lib/day-underway";
import { useCouncilSessions } from "@/hooks/use-council-sessions";
import { dispatchStateIsFresh, useDispatchState } from "@/hooks/use-dispatch-state";
import { useSlotStages } from "@/hooks/use-slot-stages";
import { deriveCliLane } from "@/lib/cli-lane";
import { agentRunLookupFromBoard, agentRunSentence, describeAgentRun } from "@/lib/agent-run";
import { describeLocalActivity, type LocalActivityQueue, type LocalStudioState } from "@/lib/local-model";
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
  isAggregatorVoice,
  sessionKind,
  type ArbiterSeat,
  type CouncilArbiterState,
  type CouncilSessionSummary,
} from "@/lib/council";
import type { ExecutorName } from "@praxis/contract";

const LANES: { id: ExecutorName & ExecutorId; label: string }[] = [
  { id: "antigravity", label: "Antigravity" },
  { id: "codex", label: "Codex" },
  { id: "claude-code", label: "Claude Code" },
];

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

/** Countdown to a cron nextRun, e.g. "in 3h 12m". */
function inFmt(iso: string) {
  const m = Math.max(0, Math.round((new Date(iso).getTime() - Date.now()) / 60_000));
  if (m < 60) return `in ${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `in ${h}h ${m % 60}m`;
  return `in ${Math.floor(h / 24)}d`;
}

/** Relative age, e.g. "2h ago". */
function agoFmt(ts: number) {
  const m = Math.max(0, Math.round((Date.now() - ts) / 60_000));
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function councilPhaseLabel(phase: CouncilSessionSummary["phase"]) {
  if (phase === "deliberation") return "seats deliberating";
  if (phase === "synthesis" || phase === "refinement") return "drafting the verdict";
  if (phase === "complete") return "verdict delivered";
  return "convening";
}

export function DispatchStation() {
  const { activeItems, items, now: activityNow } = useBridgeActivity();
  // Deck-wide shared dispatch-state poller (see useDispatchState) — the crew
  // strip and task board read the same snapshot from one fetch loop.
  const dispatch = useDispatchState();
  const { state } = dispatch;
  const [inspecting, setInspecting] = useState<ExecutorId | null>(null);

  // Count of board tasks in the Needs Attention lane (blocked / failed /
  // awaiting input). Raw dispatch failures that were retried and succeeded
  // don't land here, so this is the honest "act on this" number. The board
  // snapshot is the deck-wide shared poller; stream events nudge it.
  const { projects: boardProjects } = useBoardState();
  const attention = useMemo(() => {
    if (!boardProjects) return null;
    let count = 0;
    for (const p of boardProjects) {
      for (const t of p.tasks ?? []) {
        if (getBoardLaneId(t) === "needs_attention") count++;
      }
    }
    return count;
  }, [boardProjects]);
  // Names for the ids an agent run's declared purpose carries (project, task).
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

  // Tick each second while a council sits so the elapsed readout runs.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!councilSitting) return;
    const t = setInterval(() => setTick((n) => n + 1), 1_000);
    return () => clearInterval(t);
  }, [councilSitting]);

  const today = state?.executors?.dispatchedToday;
  const memory = state?.system?.memory;

  // A dispatch response can arrive after the activity provider's last tick.
  const now = Math.max(activityNow, Date.now());
  const local = describeLocalActivity(state?.localLlm, state?.lmStudio, now);
  const { conversationId } = useCortex();
  const chat = useChatActivity(conversationId, now);
  const available = dispatchStateIsFresh(dispatch, now);
  const councilAvailable = councilUpdatedAt > 0 && now - councilUpdatedAt < 65_000;

  const crewStatus = !councilAvailable && liveCouncil ? "Council signal delayed"
    : !available ? "Dispatch signal delayed"
    : local.busy ? local.summary : "crew standing by";

  const councilToday = useMemo(() => {
    if (!councilSessions) return 0;
    const midnight = new Date().setHours(0, 0, 0, 0);
    return councilSessions.filter((s) => s.createdAt >= midnight).length;
  }, [councilSessions]);
  const lastCouncil = councilSessions?.[0] ?? null;

  const cliLane = useMemo(() => deriveCliLane(state ?? {}, now), [state, now]);
  // The slot tags on the run nodes and the queue take the colour of the task's stage, the same lookup Tactical's rows use.
  const slotOf = useSlotStages();

  // Headline for the status line when no council sits: the freshest active run.
  const activeRun = useMemo(() => {
    const active = (state?.executors?.runs ?? []).filter((r) => available && r.status === "active" && activeItems.some(item => item.taskId === r.taskId));
    return active.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())[0] ?? null;
  }, [state, available, activeItems]);

  const councilRefs = liveCouncil?.voices.filter((v) => !isAggregatorVoice(v)) ?? [];
  const councilReported = councilRefs.filter((v) => v.status !== "pending" && v.status !== "running").length;

  // Next scheduled ops from the Praxis cron registry.
  const upcoming = useMemo(() => {
    const jobs = state?.cron ?? [];
    const at = Date.now();
    return jobs
      .filter((j) => !j.paused && j.nextRun && new Date(j.nextRun).getTime() > at)
      .sort((a, b) => new Date(a.nextRun!).getTime() - new Date(b.nextRun!).getTime())
      .slice(0, 2);
  }, [state]);

  // Zero dispatches since midnight only signals a stalled pipeline once the
  // day's well underway — before dawn it's just an early idle fleet.
  const degraded = today?.total === 0 && !activeRun && isDayWellUnderway();

  return (
    <HudPanel
      icon={<Send size={16} />}
      title="OPS — DISPATCH"
      activity={(available && (activeItems.length > 0 || local.busy)) || (councilAvailable && !!liveCouncil) ? "active" : "idle"}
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
        <div className="flex min-h-0 flex-1 flex-col">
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
            local={local}
            arbiter={arbiter}
            onSetArbiter={handleSetArbiter}
            onInspect={setInspecting}
            slotOf={slotOf}
            now={now}
            agentLookup={agentLookup}
          />

          {/* Status ticker: the one thing moving through the system right now */}
          <div className="dispatch-status-line mt-1.5 flex items-center gap-2 border-t border-slate-800/60 pt-1.5 text-[10px] leading-4">
            {councilAvailable && liveCouncil ? (
              <Link href="/council" className="flex min-w-0 flex-1 items-center gap-2" title="Council in session — open the chamber">
                <span className="flex min-w-0 flex-1 items-center gap-1.5 text-amber-200">
                  <Landmark size={10} className="shrink-0 text-amber-400" />
                  <span className="shrink-0 font-semibold uppercase tracking-wide text-amber-400">
                    {sessionKind(liveCouncil.metadata).label}
                  </span>
                  <span className="truncate">{liveCouncil.topic}</span>
                </span>
                <span className="max-w-[48%] truncate tabular-nums text-amber-300">
                  {councilPhaseLabel(liveCouncil.phase)} · {councilReported}/{councilRefs.length} in ·{" "}
                  {Math.max(0, Math.floor((now - liveCouncil.createdAt) / 60_000))}m
                </span>
              </Link>
            ) : activeRun ? (
              <>
                {(() => {
                  // An agent run has no task title worth reading; it says which agent it is and what its caller declared it is doing.
                  const agent = activeRun.kind === "agent" ? describeAgentRun(activeRun.agentRun, agentLookup) : null;
                  const what = agent ? `${agent.agent}: ${agent.summary}` : activeRun.title;
                  return (
                    <span className="min-w-0 flex-1 truncate text-slate-400" title={agent ? agentRunSentence(agent) : activeRun.title}>
                      <span className="text-cyan-400">
                        {LANES.find((l) => l.id === activeRun.executor)?.label ?? activeRun.executor}
                      </span>{" "}
                      {what}
                    </span>
                  );
                })()}
                <span className="max-w-[48%] truncate tabular-nums text-slate-500">
                  {activeRun.kind === "qa" ? "qa" : activeRun.kind === "agent" ? "agent" : "exec"} · {activeRun.phase}
                </span>
              </>
            ) : (
              <>
                <span className="min-w-0 flex-1 truncate text-slate-500">{crewStatus}</span>
                {lastCouncil && (
                  <Link href="/council" className="shrink-0 tabular-nums text-slate-500 transition-colors hover:text-slate-300">
                    {councilToday > 0 ? `${councilToday} council${councilToday === 1 ? "" : "s"} today · ` : ""}
                    last {agoFmt(lastCouncil.createdAt)}
                  </Link>
                )}
              </>
            )}
          </div>

          <OvernightIngestion queue={state?.localLlm} updatedAt={dispatch.updatedAt} fresh={available} />

          {/* Bottom instruments pin to the panel floor so the station fills
              its row evenly beside the knowledge constellation. */}
          <div className="dispatch-upcoming mt-auto space-y-2.5 pt-2">
            {(
              <div className="space-y-1 border-t border-slate-800/60 pt-2">
                <div className="flex items-center justify-between text-[10px] uppercase tracking-wide text-slate-600">
                  <span>next scheduled ops</span>
                  <Link
                    href="/task-board?lane=needs_attention"
                    className={`flex items-center gap-1 normal-case tracking-normal transition-colors ${
                      attention ? "text-rose-400 hover:text-rose-300" : "text-slate-600 hover:text-slate-400"
                    }`}
                    title="Open the task board focused on the Needs Attention lane"
                  >
                    <AlertTriangle size={10} />
                    {attention ?? "—"} {attention === 1 ? "needs" : "need"} your attention
                  </Link>
                </div>
                {upcoming.map((j) => (
                  <Link href="/calendar" key={j.key} className="flex items-center gap-2 rounded text-[11px] hover:bg-slate-800/60">
                    <CalendarClock size={11} className="shrink-0 text-cyan-500/70" />
                    <span className="min-w-0 flex-1 truncate text-slate-300" title={j.description}>
                      {j.label}
                    </span>
                    <span className="max-w-[48%] truncate tabular-nums text-slate-500">{inFmt(j.nextRun!)}</span>
                  </Link>
                ))}
              </div>
            )}
          </div>
        </div>

      {inspecting && <ExecutorDetailModal executor={inspecting} onClose={() => setInspecting(null)} />}
    </HudPanel>
  );
}
