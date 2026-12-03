/**
 * Slot tags coloured by stage: which number a task holds today, and what stage
 * the task is in right now. Tactical rows, Ops run nodes, the Ops queue and the
 * dispatch flight's tag all read it from here, so a task wears the same tag in
 * the same colour wherever it is drawn.
 *
 * Numbers are Praxis's own (src/scheduler/slot-numbers.ts). Dispatch state
 * lists the current schedule day's numbers under `slotNumbers.tasks`; a run or
 * a queue entry also carries its task's number. Nothing here allocates,
 * renumbers or remembers a number: a task the answer does not number has no
 * tag, and an answer that is stale or failed numbers nothing.
 *
 * Pure functions, no React.
 */

import { ownerTaskId, type DispatchPrep } from "@/lib/dispatch-flights";
import type { BoardLaneId } from "@/lib/task-board";

export type SlotStage =
  | "attention"
  | "waiting"
  | "preparing"
  | "working"
  | "review"
  | "idle"
  | "queued"
  | "finished"
  | "passed"
  | "failed";

/** How long a finished run counts as a recent result: the window Tactical's "recent results" lane has always used. */
export const RECENT_RESULT_MS = 300_000;

/** The stage in words (the tag's title and spoken label) and its colour. */
export const SLOT_STAGE: Record<SlotStage, { label: string; color: string }> = {
  attention: { label: "needs you", color: "#fb7185" },
  waiting: { label: "waiting for a lane", color: "#fbbf24" },
  preparing: { label: "preparing", color: "#a3e635" },
  working: { label: "working", color: "#22d3ee" },
  review: { label: "in QA review", color: "#a78bfa" },
  idle: { label: "in progress, no live run", color: "#60a5fa" },
  queued: { label: "up next", color: "#94a3b8" },
  finished: { label: "run finished", color: "#2dd4bf" },
  passed: { label: "finished and passed", color: "#34d399" },
  failed: { label: "failed", color: "#ef4444" },
};

export interface SlotBadge {
  number: number;
  /** `S<number>`, as every schedule surface writes it. */
  tag: string;
  stage: SlotStage;
  label: string;
  color: string;
  /** "Slot 5: working". */
  spoken: string;
}

export function slotBadge(number: number, stage: SlotStage): SlotBadge {
  const { label, color } = SLOT_STAGE[stage];
  return { number, tag: `S${number}`, stage, label, color, spoken: `Slot ${number}: ${label}` };
}

/** The field of a dispatch-state answer that carries the day's slot numbers. */
export interface SlotNumberSource {
  slotNumbers?: { day?: unknown; tasks?: unknown } | null;
}

/**
 * Today's number for each task, keyed by board task id (a review run
 * `qa--<task>` counts for `<task>`). The only source is the ledger block
 * Praxis sends for its current schedule day (`slotNumbers`): a task it does
 * not list has no number today. The numbers that runs and queue entries carry
 * are deliberately not read here. Praxis keeps finished runs in the same
 * answer with the number they held on the day they ran, so a run's number can
 * be an earlier day's, and this page has no way of its own to tell which day
 * is Praxis's current one. An answer without the block (a Praxis that does not
 * send it yet) therefore numbers nothing, and so does `fresh` false (the
 * answer failed or is stale).
 */
export function slotNumbersFrom(state: SlotNumberSource | null | undefined, fresh: boolean): Map<string, number> {
  const numbers = new Map<string, number>();
  const ledger = fresh ? state?.slotNumbers : null;
  // A ledger names its day and maps task ids to numbers; anything else is not one.
  if (!ledger || typeof ledger.day !== "string" || !ledger.day || !ledger.tasks || typeof ledger.tasks !== "object" || Array.isArray(ledger.tasks)) return numbers;
  for (const [taskId, value] of Object.entries(ledger.tasks as Record<string, unknown>)) {
    // A slot number is a positive integer; anything else is "no number".
    if (!taskId || typeof value !== "number" || !Number.isInteger(value) || value <= 0) continue;
    const owner = ownerTaskId(taskId);
    if (!numbers.has(owner)) numbers.set(owner, value);
  }
  return numbers;
}

/** A live run, as the bridge activity lists it. */
export interface SlotLiveItem {
  taskId?: string;
  channel: string;
  at: string;
}

/** A finished run, as the bridge activity lists it (channel "completed"). */
export interface SlotResultItem {
  taskId?: string;
  status: string;
  at: string;
}

export interface SlotStageInput {
  /** What Praxis is preparing to dispatch (lib/dispatch-flights.ts). */
  prep: readonly Pick<DispatchPrep, "taskId" | "stage" | "review">[];
  /** Board task ids whose dispatch has launched and whose particle is still leaving its row. */
  launching: ReadonlySet<string>;
  live: readonly SlotLiveItem[];
  /** Recent results only: the caller applies the same window the "recent results" lane uses. */
  results: readonly SlotResultItem[];
  /** The board lane of each task the board snapshot lists. */
  lanes: ReadonlyMap<string, BoardLaneId>;
}

const latest = <T extends { at: string }>(items: readonly T[]): T | undefined =>
  items.reduce<T | undefined>((best, item) => (!best || Date.parse(item.at) > Date.parse(best.at) ? item : best), undefined);

/**
 * The one stage a task is in right now, from what the page already knows. The
 * most specific live fact wins:
 *   1. being prepared for dispatch (held for a lane, or registered and being
 *      prepared), until it launches;
 *   2. a live run: in QA review, or working;
 *   3. its latest recent run failed;
 *   4. the board holds it for the operator;
 *   5. the board lists it complete (finished and passed);
 *   6. its latest recent run finished (not yet marked complete);
 *   7. the board lists it in progress with no live run, or up next.
 * Null when none of them says anything about the task.
 */
export function stageOfTask(taskId: string, input: SlotStageInput): SlotStage | null {
  const prep = input.prep.find((entry) => entry.taskId === taskId);
  if (prep && input.launching.has(taskId)) return prep.review ? "review" : "working";
  if (prep) return prep.stage === "queued" ? "waiting" : "preparing";
  const run = latest(input.live.filter((item) => item.taskId != null && ownerTaskId(item.taskId) === taskId));
  if (run) return run.channel === "qa" ? "review" : "working";
  const result = latest(input.results.filter((item) => item.taskId === taskId));
  if (result?.status === "failed") return "failed";
  const lane = input.lanes.get(taskId);
  if (lane === "needs_attention") return "attention";
  if (lane === "complete") return "passed";
  if (result) return "finished";
  if (lane === "in_progress") return "idle";
  if (lane === "ready" || lane === "new") return "queued";
  return null;
}

/** Looks a task's tag up by task id or run id; null when the task has no number today or no known stage. */
export type SlotLookup = (taskId: string | null | undefined) => SlotBadge | null;

export function createSlotLookup(numbers: ReadonlyMap<string, number>, input: SlotStageInput): SlotLookup {
  return (taskId) => {
    if (!taskId) return null;
    const owner = ownerTaskId(taskId);
    const number = numbers.get(owner);
    if (number == null) return null;
    const stage = stageOfTask(owner, input);
    return stage ? slotBadge(number, stage) : null;
  };
}
