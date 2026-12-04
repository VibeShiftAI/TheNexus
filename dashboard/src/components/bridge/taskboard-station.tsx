/**
 * TaskBoardStation, "Tactical": the live mission board as a bridge station,
 * drawn as the companion of the Ops dispatch map beside it.
 *
 * Ops is a hub with a wire to every executor. Tactical is the other end of
 * those wires: a board core (a ring that counts the board by lane) with one
 * trunk wire running down from it, and every task a node on a branch of that
 * trunk, the way a run hangs off its executor on Ops. A task with a live run
 * has dashes flowing down its branch, the same dash and the same keyframe as
 * the Ops wires.
 *
 * It shows what it always showed, each row linking to the task's console
 * (/task/[id]): anything needing the operator (rose, collapsed until asked
 * for), work in flight, the queued successors, recent results, and the header
 * link to the full kanban. New: "preparing for dispatch", the tasks Praxis is
 * holding for a lane or has registered and is preparing right now
 * (lib/dispatch-flights.ts). A task enters that lane with an entrance; when it
 * launches, the flight deck (dispatch-flight-deck.tsx) sends a particle from
 * its row to the Ops hub.
 *
 * Tactical sits to the left of Ops (above it when the stations stack), so the
 * board reads left to right: core, trunk, branch, task row, and from the row's
 * right edge the dispatch flight on to the Ops hub.
 *
 * Every row whose task holds a slot number today wears its tag (S5), in the
 * colour of the stage the task is in (lib/slot-stage.ts); the same tag in the
 * same colour is on the task's run node on Ops. A task without a number has
 * no tag.
 *
 * A card whose task has a live run (working, in QA review, or registered and
 * being prepared) carries that run's live section under its row
 * (tactical-run-live.tsx): the model and thinking level it is on, and its
 * working steps as Praxis reports them, a review's labelled as the review.
 * The station subscribes once to the page's step store, which the deck's one
 * live connection feeds (lib/task-run-steps.ts); no card fetches or polls.
 * The section sits beside the node, not in it, so the wires and the dispatch
 * flight still measure the row alone.
 */
"use client";

import { useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import Link from "next/link";
import { ClipboardList, ArrowUpRight, AlertTriangle, CircleDashed, Radio, CheckCheck, ShieldCheck, ChevronRight, Hourglass, Loader } from "lucide-react";
import { HudPanel } from "@/components/bridge/hud";
import { groupBoardTasks, type BoardTask } from "@/lib/task-board";
import { useBoardState } from "@/hooks/use-board-state";
import { useLiveRefetch } from "@/components/live-board-state";
import { useCrewActivity } from "@/hooks/use-crew-activity";
import { isDayWellUnderway } from "@/lib/day-underway";
import { executorLabel, formatDuration } from "@/lib/cli-lane";
import type { DispatchPrep } from "@/lib/dispatch-flights";
import { RECENT_RESULT_MS, type SlotBadge } from "@/lib/slot-stage";
import { useSlotStages } from "@/hooks/use-slot-stages";
import { useDispatchState } from "@/hooks/use-dispatch-state";
import { useAvailableModels } from "@/hooks/use-available-models";
import { getTaskRunSteps, type TaskRunFeed } from "@/lib/task-run-steps";
import { tacticalLiveRuns, type TacticalLiveRun } from "@/lib/tactical-live-runs";

import { useBridgeActivity } from "./activity-provider";
import { useDispatchFlightDeck } from "./dispatch-flight-deck";
import { SlotStageTag } from "./slot-stage-tag";
import { TacticalRunLive } from "./tactical-run-live";
import { taskActivityHref, type ActivityItem } from "@/lib/bridge-activity";

const QUEUE_LIMIT = 5;

/** Lane colours. Rose, violet, cyan and emerald are the ones these rows already wore; sky is the queued icon's. */
const TONE = {
  attention: "#fb7185",
  prep: "#22d3ee",
  live: "#22d3ee",
  review: "#a78bfa",
  waiting: "#64748b",
  queued: "#38bdf8",
  done: "#34d399",
} as const;
/** Corner radius where a branch leaves the trunk, in px (the Ops map bends its branches by the same 6px). */
const WIRE_BEND_PX = 6;
const NO_FEEDS: ReadonlyMap<string, TaskRunFeed> = new Map();

/** The page's step feeds: one subscription for the whole station, to a store the live connection fills. */
function useRunFeeds(): ReadonlyMap<string, TaskRunFeed> {
  const store = getTaskRunSteps();
  return useSyncExternalStore(store.subscribe, store.getSnapshot, () => NO_FEEDS);
}

function taskTitle(t: BoardTask) {
  return (t.title || t.name || "Untitled task").replace(/\s+/g, " ");
}

function prepTitle(prep: DispatchPrep, task?: BoardTask) {
  return (prep.title || (task ? taskTitle(task) : "") || "Untitled task").replace(/\s+/g, " ");
}

function prettyStatus(status?: string) {
  return (status || "ready").replace(/[_-]+/g, " ");
}

function timeAgo(t: BoardTask): string {
  const iso = t.updated_at || t.updatedAt || t.created_at || t.createdAt;
  if (!iso) return "";
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 60_000) return "now";
  const m = Math.floor(ms / 60_000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

function SectionLabel({ tone, children }: { tone: string; children: React.ReactNode }) {
  return (
    <div className={`flex items-center gap-2 text-[9px] font-semibold uppercase tracking-widest ${tone}`}>
      <span>{children}</span>
      <span className="h-px flex-1 bg-slate-800/80" />
    </div>
  );
}

/**
 * One node on the trunk: the wrapper the wires are measured from. `origin`
 * names the board task a dispatch particle leaves from.
 */
function TacticalNode({ nodeKey, tone, flow = false, origin, launching = false, entering = false, onEntered, children }: {
  nodeKey: string; tone: string; flow?: boolean; origin?: string; launching?: boolean; entering?: boolean; onEntered?: () => void; children: ReactNode;
}) {
  return (
    <div
      className="tactical-node"
      data-tactical-node={nodeKey}
      data-tone={tone}
      data-flow={flow}
      data-flight-origin={origin}
      data-launching={launching || undefined}
      data-entering={entering || undefined}
      style={{ "--module-color": tone } as CSSProperties}
      onAnimationEnd={entering ? (event) => { if (event.animationName === "tactical-arrive") onEntered?.(); } : undefined}
    >
      {children}
    </div>
  );
}

/**
 * A card: its node, then the live section of each live run its task has (a
 * worker's, a review's). The wrapper is there with or without a live run, so a
 * run starting or ending never remounts the node and replays its entrance. A
 * section is keyed by its run id alone: the run's start time can arrive after
 * the run shows as live, and keying on it would remount an open section,
 * closing it (a feed from another run of the task is filtered out upstream).
 */
function TacticalCard({ cardKey, live, title, children }: { cardKey: string; live: readonly TacticalLiveRun[]; title: string; children: ReactNode }) {
  return (
    <div data-tactical-card={cardKey}>
      {children}
      {live.map((run) => (
        <TacticalRunLive
          key={run.runTaskId}
          runTaskId={run.runTaskId}
          review={run.review}
          executor={run.executor}
          line={run.line}
          feed={run.feed}
          tone={run.review ? TONE.review : TONE.live}
          taskTitle={title}
        />
      ))}
    </div>
  );
}

/** Blocked / failed / awaiting input — glows to pull the eye, like the Ops counter promised. */
function AttentionRow({ task, slot }: { task: BoardTask; slot?: SlotBadge | null }) {
  return (
    <Link
      href={`/task/${task.id}`}
      className="flex items-center gap-2 rounded-md border border-rose-500/40 bg-rose-500/10 px-2 py-1.5 shadow-[0_0_14px_rgba(244,63,94,0.18)] transition-colors hover:border-rose-400/70 hover:bg-rose-500/15"
      title="Open this task's console"
    >
      <AlertTriangle size={13} className="shrink-0 text-rose-400 motion-safe:animate-pulse" />
      {slot && <SlotStageTag badge={slot} />}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs font-semibold text-rose-100">{taskTitle(task)}</span>
        <span className="block truncate text-[10px] text-rose-300/60">{task.projectName || "Unknown project"}</span>
      </span>
      <span className="shrink-0 rounded border border-rose-500/40 bg-rose-950/40 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-rose-300">
        {prettyStatus(task.status)}
      </span>
    </Link>
  );
}

/**
 * Being prepared for dispatch: Praxis is holding the task for a CLI lane, or
 * has registered the run and is preparing it. Names the executor it is bound
 * for, so the state reads without the animation.
 */
function PrepRow({ prep, task, now, launched = false, slot }: { prep: DispatchPrep; task?: BoardTask; now: number; launched?: boolean; slot?: SlotBadge | null }) {
  const since = prep.since ? Date.parse(prep.since) : NaN;
  const waited = Number.isFinite(since) && now ? formatDuration(Math.max(0, now - since)) : null;
  const title = prepTitle(prep, task);
  const executor = executorLabel(prep.executor);
  // `launched`: the executor has started and the particle is on its way; the row goes when it reaches the hub.
  const stage = launched ? "launched" : prep.stage === "queued" ? `waiting for a lane · #${prep.position}` : "preparing";
  return (
    <Link
      href={taskActivityHref(prep.runTaskId)}
      data-stage={launched ? "launched" : prep.stage}
      className="tactical-prep relative flex items-center gap-2 overflow-hidden rounded-md border border-cyan-500/40 bg-cyan-500/5 px-2 py-1.5 transition-colors hover:border-cyan-400/70 hover:bg-cyan-500/10"
      title={`${title}: ${prep.stage === "queued" ? "Praxis accepted this dispatch and is holding it for a free lane" : "Praxis registered this run and is preparing it"}. Open the task console`}
    >
      <span className="flex h-5 w-[18px] shrink-0 items-center justify-center text-cyan-300" aria-hidden="true">
        {launched ? <ArrowUpRight size={13} /> : prep.stage === "queued" ? <Hourglass size={13} /> : <Loader size={13} className="motion-safe:animate-spin" />}
      </span>
      {slot && <SlotStageTag badge={slot} />}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs font-semibold text-slate-100">{title}</span>
        <span className="block truncate text-[10px] text-slate-500">
          {task?.projectName ? `${task.projectName} · ` : ""}{executor ? `for ${executor}` : "executor not named yet"}
        </span>
      </span>
      <span className="shrink-0 text-right">
        <span className="block text-[9px] font-semibold uppercase tracking-wide text-cyan-300">{prep.review ? "QA · " : ""}{stage}</span>
        <span className="block text-[9px] tabular-nums text-slate-600">{waited ?? ""}</span>
      </span>
    </Link>
  );
}

/** Running right now — a light sweep crosses the card while it works. */
export function ActiveRow({ task, activity, slot }: { task: BoardTask; activity?: ActivityItem; slot?: SlotBadge | null }) {
  const qa = activity?.channel === "qa";
  const color = qa ? "#a78bfa" : "#22d3ee";
  const executor = executorLabel(activity?.executor);
  return (
    <Link
      href={activity?.href ?? `/task/${task.id}`}
      data-working={Boolean(activity)}
      style={{borderColor: activity ? `${color}60` : undefined}}
      className="relative flex items-center gap-2 overflow-hidden rounded-md border border-violet-500/30 bg-violet-500/5 px-2 py-1.5 transition-colors hover:border-violet-400/60 hover:bg-violet-500/10"
      title="Open this task's console and run logs"
    >
      {activity && <span className="hud-sheen pointer-events-none absolute inset-y-0 left-0 w-1/3 bg-gradient-to-r from-transparent via-cyan-300/10 to-transparent" />}
      <span className="task-phase-signal" data-active={Boolean(activity)} style={{color}} aria-hidden="true">{qa ? <ShieldCheck size={14}/> : activity ? <><i/><i/><i/></> : <CircleDashed size={13}/>}</span>
      {slot && <SlotStageTag badge={slot} />}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs font-semibold text-slate-100">{taskTitle(task)}</span>
        {/* The executor holding the run, in words: where the dispatch went stays readable without the particle. */}
        <span className="block truncate text-[10px] text-slate-500">{task.projectName || "Unknown project"}{executor ? ` · on ${executor}` : ""}</span>
      </span>
      <span className="shrink-0 text-right">
        <span className="block text-[9px] font-semibold uppercase tracking-wide text-violet-300">
          {activity ? `${qa ? "QA · " : ""}${activity.phase ?? "working"}` : "No live run"}
        </span>
        <span className="block text-[9px] tabular-nums text-slate-600">{timeAgo(task)}</span>
      </span>
    </Link>
  );
}

/** Queued successor / scheduled work waiting its turn. */
function QueuedRow({ task, slot }: { task: BoardTask; slot?: SlotBadge | null }) {
  return (
    <Link
      href={`/task/${task.id}`}
      className="flex items-center gap-2 rounded px-1.5 py-1 transition-colors hover:bg-slate-800/50"
      title={`${taskTitle(task)} — open task console`}
    >
      <CircleDashed size={11} className="shrink-0 text-sky-400/70" />
      {slot && <SlotStageTag badge={slot} />}
      <span className="min-w-0 flex-1 truncate text-[11px] text-slate-300">{taskTitle(task)}</span>
      <span className="max-w-24 shrink-0 truncate text-[9px] text-slate-600">{task.projectName}</span>
      <span className="w-5 shrink-0 text-right text-[9px] tabular-nums text-slate-600">P{Number(task.priority ?? 0)}</span>
    </Link>
  );
}

interface LaneCount { id: string; label: string; count: number; color: string }

/**
 * The board core: the Tactical counterpart of the Ops hub. The ring is the
 * board split by lane; the number inside is how many tasks have a live run.
 * It is also where a dispatch particle leaves from when its task has no row
 * on screen.
 */
function TacticalCore({ lanes, live }: { lanes: LaneCount[]; live: number }) {
  const total = lanes.reduce((n, lane) => n + lane.count, 0);
  // Ring geometry in a 64-unit box; the ring's own length is normalised to 100 so a lane's arc is its share in percent.
  const shown = lanes.filter((lane) => lane.count > 0);
  const gap = shown.length > 1 ? 2 : 0;
  let start = 0;
  return (
    <div className="tactical-core">
      <div className="tactical-core-ring" data-flight-origin="board" aria-hidden="true">
        <svg viewBox="0 0 64 64">
          <circle cx="32" cy="32" r="26" fill="#04111c" stroke="#164e63" strokeWidth=".5" />
          <circle cx="32" cy="32" r="19" fill="none" stroke={live ? TONE.live : "#475569"} strokeOpacity=".3" strokeDasharray="1 5" />
          <circle cx="32" cy="32" r="28" fill="none" stroke="#1e293b" strokeWidth="4" />
          {shown.map((lane) => {
            const share = (lane.count / total) * 100;
            const arc = <circle key={lane.id} data-lane={lane.id} cx="32" cy="32" r="28" fill="none" stroke={lane.color} strokeWidth="4" pathLength={100}
              strokeDasharray={`${Math.max(1, share - gap)} ${100 - Math.max(1, share - gap)}`} strokeDashoffset={-start} transform="rotate(-90 32 32)"
              className={lane.id === "flight" && live ? "module-breathe" : undefined} />;
            start += share;
            return arc;
          })}
        </svg>
        <span className="tactical-core-count" style={{ color: live ? "#e2e8f0" : "#64748b" }}>{live}</span>
        <span className="tactical-core-caption">live</span>
      </div>
      <dl className="tactical-tally" aria-label={`Board by lane: ${lanes.map((lane) => `${lane.count} ${lane.label}`).join(", ")}; ${live} with a live run`}>
        {lanes.map((lane) => (
          <div key={lane.id} data-empty={lane.count === 0} style={{ "--module-color": lane.color } as CSSProperties}>
            <dt>{lane.label}</dt>
            <dd>{lane.count}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

interface WireNode { key: string; x: number; y: number; tone: string; flow: boolean }
interface WireLayout { trunkX: number; top: number; nodes: WireNode[] }

export function TaskBoardStation() {
  const { activeItems, items, now } = useBridgeActivity();
  const recentResults = items.filter(item => item.channel === "completed" && item.taskId && now - Date.parse(item.at) >= 0 && now - Date.parse(item.at) < RECENT_RESULT_MS).filter((item, i, all) => all.findIndex(other => other.taskId === item.taskId) === i).slice(0, 3);
  // Deck-wide shared board poller (one fetch loop no matter how many
  // stations subscribe); stream events nudge it between polls.
  const { projects, loading, refresh } = useBoardState();

  // P3-30 phase 2: domains, not an event-type list. The board and task
  // domains cover every task lifecycle frame the old list enumerated, and a
  // new Praxis event type that touches the board is picked up by
  // domainsForEvent() instead of needing this call site edited. `immediate`
  // is off because useBoardState already fetches on mount.
  useLiveRefetch(["board", "task"], refresh, { immediate: false });

  const grouped = groupBoardTasks(projects ?? []);
  const attention = grouped.needs_attention.tasks;
  const active = grouped.in_progress.tasks;
  const queued = [...grouped.ready.tasks, ...grouped.new.tasks];
  const onBoard = attention.length + active.length + queued.length;
  // Collapsed by default (Robert, 2026-10-18): the count stays visible in the
  // header so held work is never hidden, but the rows open only on request.
  const [attentionOpen, setAttentionOpen] = useState(false);

  // What Praxis is preparing to dispatch (the flight deck around the stations
  // owns the one tracker). A task shown there is not repeated in its board
  // lane; a review being prepared leaves the reviewed task where it is.
  const { prep, entering, settle, launching } = useDispatchFlightDeck();
  // Today's slot tag for a task, coloured by the stage it is in; null for a task Praxis has not numbered today.
  const slotOf = useSlotStages();
  const preparing = new Set(prep.filter(p => !p.review).map(p => p.taskId));
  const activeShown = active.filter(t => !preparing.has(t.id));
  const queuedShown = queued.filter(t => !preparing.has(t.id));
  const boardTask = (id: string) => [...attention, ...active, ...queued].find(t => t.id === id);
  const activityFor = (t: BoardTask) => activeItems.find(item => item.taskId?.replace(/^qa--/, "") === t.id);
  const liveCount = active.filter(t => activityFor(t)).length;

  // Each live run with its model line and steps. The dispatch-state store and
  // the model registry are the deck's shared ones (no request of their own);
  // the feeds come from the step store the live connection fills.
  const feeds = useRunFeeds();
  const { state: dispatchState } = useDispatchState();
  const { registry } = useAvailableModels();
  const liveRuns = tacticalLiveRuns({ activeItems, runs: dispatchState?.executors?.runs ?? [], feeds, registry });
  // A run being prepared shows on its row under "preparing for dispatch", and only there.
  const preparingRuns = new Set(prep.filter(p => p.stage === "preparing").map(p => p.runTaskId));
  const liveOf = (taskId: string) => liveRuns.filter(run => run.taskId === taskId && !preparingRuns.has(run.runTaskId));
  const prepLiveOf = (p: DispatchPrep) => (p.stage === "preparing" ? liveRuns.filter(run => run.runTaskId === p.runTaskId) : []);

  // A clear board (nothing queued, nothing active) reads the same whether the
  // fleet is genuinely idle or the dispatch pipeline has silently stalled —
  // the only signal that tells them apart is whether anything dispatched at
  // all today. Reads the deck-wide shared dispatch-state store (useDispatchState
  // via useCrewActivity) — no extra request loop. Only judge that once the day's
  // well underway (early morning zero is normal, not degraded); an unreachable
  // dispatch-state feed leaves `dispatchedToday` undefined, which also stays
  // non-degraded rather than guessing.
  const { dispatchedToday } = useCrewActivity();
  const degraded = onBoard === 0 && dispatchedToday?.total === 0 && isDayWellUnderway();

  const lanes: LaneCount[] = [
    { id: "attention", label: "needs you", count: attention.length, color: TONE.attention },
    { id: "prep", label: "preparing", count: prep.length, color: TONE.prep },
    { id: "flight", label: "in progress", count: activeShown.length, color: TONE.review },
    { id: "queued", label: "up next", count: queuedShown.length, color: TONE.queued },
  ];

  // The wires follow the rows: positions are read back from the laid-out DOM,
  // as the Ops map does, so a lane can grow, collapse or wrap without a table of offsets.
  const mapRef = useRef<HTMLDivElement>(null);
  const [wires, setWires] = useState<WireLayout | null>(null);
  const visibleQueued = queuedShown.slice(0, QUEUE_LIMIT);
  const layoutKey = [
    loading, attentionOpen ? attention.map(t => t.id).join(",") : attention.length,
    prep.map(p => p.key).join(","), activeShown.map(t => `${t.id}:${activityFor(t)?.channel ?? ""}`).join(","),
    visibleQueued.map(t => t.id).join(","), recentResults.map(r => `${r.id}:${r.status}`).join(","),
    // A live section appearing or going moves every row below it.
    liveRuns.map(run => run.runTaskId).join(","),
  ].join("|");
  useLayoutEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const measure = () => {
      const base = map.getBoundingClientRect();
      const ring = map.querySelector(".tactical-core-ring")?.getBoundingClientRect();
      if (!ring) return;
      const next: WireLayout = {
        trunkX: Math.round(ring.left - base.left + ring.width / 2),
        top: Math.round(ring.bottom - base.top),
        nodes: [...map.querySelectorAll<HTMLElement>("[data-tactical-node]")].map((el) => {
          const r = el.getBoundingClientRect();
          return { key: el.dataset.tacticalNode ?? "", x: Math.round(r.left - base.left), y: Math.round(r.top - base.top + r.height / 2), tone: el.dataset.tone ?? TONE.waiting, flow: el.dataset.flow === "true" };
        }),
      };
      setWires(prev => prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(map);
    // A live section grows as steps arrive or when it opens; the rows below it move with it.
    for (const el of map.querySelectorAll("[data-tactical-node], .tactical-core, [data-tactical-live]")) observer.observe(el);
    return () => observer.disconnect();
  }, [layoutKey]);

  const branch = (trunkX: number, from: number, node: WireNode) =>
    `M${trunkX} ${from} V${node.y - WIRE_BEND_PX} Q${trunkX} ${node.y} ${trunkX + WIRE_BEND_PX} ${node.y} H${node.x}`;
  const lastNode = wires?.nodes.reduce<WireNode | null>((last, node) => (!last || node.y > last.y ? node : last), null) ?? null;

  return (
    <HudPanel
      icon={<ClipboardList size={16} />}
      title="TACTICAL — TASK BOARD"
      activity={activeItems.some(item => active.some(t => t.id === item.taskId?.replace(/^qa--/, ""))) ? "active" : "idle"}
      accent={degraded ? "red" : "emerald"}
      className="tactical-station flex h-full flex-col"
      headerRight={
        <>
          <span className="text-[10px] tabular-nums text-slate-500">{onBoard} on board</span>
          <Link href="/task-board" className="flex items-center gap-1 text-[11px] text-cyan-400 hover:text-cyan-300">
            kanban <ArrowUpRight size={12} />
          </Link>
        </>
      }
    >
      <div ref={mapRef} className="tactical-map" data-nodes={wires?.nodes.length ?? 0}>
        <svg aria-hidden="true" className="tactical-wires">
          {wires && lastNode && <>
            {/* The trunk, then one branch per task; a task with a live run gets the Ops wires' flowing dash from the core down to it. */}
            <path data-wire="trunk" d={`M${wires.trunkX} ${wires.top} V${lastNode.y - WIRE_BEND_PX}`} fill="none" stroke="#334155" strokeOpacity=".55" />
            {wires.nodes.map(node => <g key={node.key} data-wires={node.key}>
              <path data-wire="branch" d={branch(wires.trunkX, node.y - WIRE_BEND_PX, node)} fill="none" stroke={node.tone} strokeOpacity=".55" />
              {node.flow && <path data-wire="branch-flow" d={branch(wires.trunkX, wires.top, node)} fill="none" stroke={node.tone} strokeWidth="2.5" strokeLinecap="round" strokeDasharray="2 28" className="module-flow" />}
              <circle cx={node.x} cy={node.y} r="2.5" fill={node.tone} />
            </g>)}
          </>}
        </svg>

        <TacticalCore lanes={lanes} live={liveCount} />

        <div className="tactical-lanes">
          {loading ? (
            <div className="py-4 text-center text-xs text-slate-500">Reading the board…</div>
          ) : onBoard === 0 && prep.length === 0 && degraded ? (
            <div
              className="flex items-center justify-center gap-1.5 rounded border border-dashed border-red-500/40 bg-red-500/5 px-2 py-6 text-center text-xs text-red-300"
              title="Board is clear and zero dispatches have run since local midnight — this can mean an idle fleet or a stalled dispatch pipeline. Check Ops."
            >
              <Radio size={13} className="shrink-0 motion-safe:animate-pulse" />
              Degraded — no dispatches today, board clear.
            </div>
          ) : onBoard === 0 && prep.length === 0 ? (
            <div className="rounded border border-dashed border-slate-800 px-2 py-6 text-center text-xs text-slate-600">
              Board clear — nothing dispatched or queued.
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col gap-2.5">
              {attention.length > 0 && (
                <div className="space-y-1.5">
                  <button
                    type="button"
                    onClick={() => setAttentionOpen((open) => !open)}
                    aria-expanded={attentionOpen}
                    aria-controls="tactical-attention-rows"
                    className="flex w-full items-center gap-1 text-left"
                    title={attentionOpen ? "Collapse" : "Expand to view"}
                  >
                    <ChevronRight size={11} className={`shrink-0 text-rose-400 transition-transform ${attentionOpen ? "rotate-90" : ""}`} />
                    <span className="min-w-0 flex-1">
                      <SectionLabel tone="text-rose-400">needs your attention · {attention.length}</SectionLabel>
                    </span>
                  </button>
                  {attentionOpen && (
                    <div id="tactical-attention-rows" className="space-y-1.5">
                      {attention.map((t) => (
                        <TacticalCard key={t.id} cardKey={`attention:${t.id}`} live={liveOf(t.id)} title={taskTitle(t)}>
                          <TacticalNode nodeKey={`attention:${t.id}`} tone={TONE.attention} origin={t.id} launching={launching.has(t.id)}>
                            <AttentionRow task={t} slot={slotOf(t.id)} />
                          </TacticalNode>
                        </TacticalCard>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {prep.length > 0 && (
                <div className="space-y-1.5" data-lane="prep">
                  <SectionLabel tone="text-cyan-300">preparing for dispatch · {prep.length}</SectionLabel>
                  {prep.map((p) => (
                    <TacticalCard key={p.key} cardKey={p.key} live={prepLiveOf(p)} title={prepTitle(p, boardTask(p.taskId))}>
                      <TacticalNode nodeKey={p.key} tone={TONE.prep} origin={p.taskId} launching={launching.has(p.taskId)} entering={entering.has(p.key)} onEntered={() => settle(p.key)}>
                        <PrepRow prep={p} task={boardTask(p.taskId)} now={now} launched={launching.has(p.taskId)} slot={slotOf(p.taskId)} />
                      </TacticalNode>
                    </TacticalCard>
                  ))}
                </div>
              )}

              {activeShown.length > 0 && (
                <div className="space-y-1.5" data-lane="flight">
                  <SectionLabel tone="text-violet-300">in progress</SectionLabel>
                  {activeShown.map((t) => {
                    const activity = activityFor(t);
                    return (
                      <TacticalCard key={t.id} cardKey={`flight:${t.id}`} live={liveOf(t.id)} title={taskTitle(t)}>
                        <TacticalNode nodeKey={`flight:${t.id}`} tone={!activity ? TONE.waiting : activity.channel === "qa" ? TONE.review : TONE.live} flow={Boolean(activity)} origin={t.id} launching={launching.has(t.id)}>
                          <ActiveRow task={t} activity={activity} slot={slotOf(t.id)} />
                        </TacticalNode>
                      </TacticalCard>
                    );
                  })}
                </div>
              )}

              {queuedShown.length > 0 && (
                <div className="space-y-1" data-lane="queued">
                  <SectionLabel tone="text-slate-500">up next · {queuedShown.length}</SectionLabel>
                  {visibleQueued.map((t) => (
                    <TacticalCard key={t.id} cardKey={`queued:${t.id}`} live={liveOf(t.id)} title={taskTitle(t)}>
                      <TacticalNode nodeKey={`queued:${t.id}`} tone={TONE.queued} origin={t.id} launching={launching.has(t.id)}>
                        <QueuedRow task={t} slot={slotOf(t.id)} />
                      </TacticalNode>
                    </TacticalCard>
                  ))}
                  {queuedShown.length > QUEUE_LIMIT && (
                    <Link
                      href="/task-board"
                      className="block px-1.5 text-[10px] text-slate-600 transition-colors hover:text-slate-400"
                    >
                      +{queuedShown.length - QUEUE_LIMIT} more queued on the kanban
                    </Link>
                  )}
                </div>
              )}
            </div>
          )}
          {recentResults.length > 0 && <div className="mt-3 space-y-1.5" data-lane="results"><SectionLabel tone="text-emerald-300">recent results</SectionLabel>{recentResults.map(item => <TacticalNode key={item.id} nodeKey={`result:${item.id}`} tone={item.status === "failed" ? TONE.attention : TONE.done}><Link href={item.href ?? `/task/${item.taskId}`} className={`module-new flex items-center gap-2 rounded-md border px-2 py-2 text-xs ${item.status === "failed" ? "border-rose-500/30 text-rose-300" : "border-emerald-500/30 text-emerald-300"}`}>
            {item.status === "failed" ? <AlertTriangle size={13}/> : <CheckCheck size={13}/>}{slotOf(item.taskId) && <SlotStageTag badge={slotOf(item.taskId)!} />}<span className="min-w-0 flex-1 truncate">{item.title}</span><ArrowUpRight size={12}/>
          </Link></TacticalNode>)}</div>}
        </div>
      </div>
    </HudPanel>
  );
}
