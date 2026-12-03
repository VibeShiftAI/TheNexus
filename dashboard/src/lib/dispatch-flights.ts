/**
 * Dispatch flights: which dispatches the home page may animate, and when.
 *
 * The Tactical station shows a task being prepared for dispatch; when the
 * dispatch happens a particle leaves that task and flies to the Ops hub and on
 * to the executor. This module decides, from what the dashboard already
 * receives, which task is being prepared and which dispatch has just launched.
 * It holds no timers and draws nothing.
 *
 * The signals, all written by Praxis:
 *   - `executors.cliQueue` on dispatch state: Praxis accepted the dispatch and
 *     is holding it for a free CLI lane (stage "queued").
 *   - a registry run (`executors.runs`) in phase `dispatching`: Praxis has
 *     registered the run and is preparing it (workspace, preflight, prompt).
 *     Praxis also sends this as an `executor.progress` frame, which is what
 *     makes the dashboard refetch dispatch state at that moment (stage
 *     "preparing").
 *   - launch: the executor's `task.started` frame for that task, or the
 *     registry run leaving phase `dispatching` while still active.
 *
 * Identity rule: one flight per registry run, keyed `<taskId>@<startedAt>`.
 *   - The registry is the only source of identity. A `task.started` frame is
 *     launch evidence for a run the registry already lists (its time is not
 *     earlier than the run's start, both on the Praxis clock); alone it never
 *     starts a flight, so a replayed or late frame cannot fly a second time.
 *   - The first fresh registry answer after the page starts watching is a
 *     baseline: runs already past `dispatching` are recorded as flown without
 *     a flight. The same holds after any gap (a failed or stale poll): what
 *     happened while nobody watched is not replayed, including the launch of
 *     a run that was seen in preparation before the gap.
 *   - A run is flown at most once; seeing it again on a re-render, a poll or a
 *     stream replay changes nothing.
 *   - A run without a start time has no identity and never flies.
 *   - System agent runs (`kind: "agent"`) belong to no board task and are
 *     left out: nothing leaves the Tactical board for them.
 */

/** A registry run, as dispatch state reports it. */
export interface FlightRunInput {
  taskId: string;
  executor: string;
  title?: string;
  kind?: string;
  phase?: string;
  status?: string;
  startedAt?: string;
}

/** A task waiting for a CLI lane, as dispatch state reports it. */
export interface FlightQueueInput {
  taskId?: string | null;
  title?: string | null;
  executor?: string | null;
  enqueuedAt?: string | null;
}

/** The fields of a stream frame this module reads. */
export interface FlightEventInput {
  type: string;
  at: string;
  taskId?: string;
}

export interface DispatchObservation {
  /** False when the last dispatch-state answer failed or is stale: nothing can be concluded from it. */
  registryFresh: boolean;
  runs: readonly FlightRunInput[];
  queue: readonly FlightQueueInput[];
  events: readonly FlightEventInput[];
}

/** One launched dispatch, to be drawn once. */
export interface DispatchFlight {
  /** `<taskId>@<startedAt>`: the registry run this flight belongs to. */
  id: string;
  /** The run's id as Praxis reports it (`qa--<task>` for a review run); the Ops map keys its run nodes by it. */
  runTaskId: string;
  /** The board task the work belongs to. */
  taskId: string;
  /** The executor the registry says holds the run. */
  executor: string;
  review: boolean;
  title: string;
}

/** A task Praxis is preparing to dispatch right now. */
export interface DispatchPrep {
  /** `prep:<run id>`: the same while the task stays in preparation, through both stages, so its row and its entrance are one. */
  key: string;
  runTaskId: string;
  taskId: string;
  title: string | null;
  /** Executor Praxis named for it; null when the queue entry carries none. */
  executor: string | null;
  stage: "queued" | "preparing";
  /** When it entered this stage, as Praxis reported it. */
  since: string | null;
  review: boolean;
  /** 1-based place in the CLI queue; null for a run already being prepared. */
  position: number | null;
}

export interface DispatchFlightResult {
  /** Dispatches that launched in this observation. Each appears in exactly one result. */
  launches: DispatchFlight[];
  /** Everything being prepared right now. */
  prep: DispatchPrep[];
  /** Keys of prep entries first seen in this observation while watching (not on a baseline). */
  arrivals: string[];
}

export interface DispatchFlightTracker {
  observe(observation: DispatchObservation): DispatchFlightResult;
}

const REVIEW_PREFIX = "qa--";
/** The board task a run id belongs to: a review run `qa--<task>` belongs to `<task>`. */
export function ownerTaskId(runTaskId: string): string {
  return runTaskId.startsWith(REVIEW_PREFIX) ? runTaskId.slice(REVIEW_PREFIX.length) : runTaskId;
}

function isReview(run: { taskId: string; kind?: string }): boolean {
  return run.kind === "qa" || run.taskId.startsWith(REVIEW_PREFIX);
}

export function createDispatchFlightTracker(): DispatchFlightTracker {
  /** Registry runs seen, by flight id; true once flown (or recorded as already in flight). */
  const flown = new Map<string, boolean>();
  /** Prep keys at the last fresh answer: an arrival is a task that was not in preparation then. */
  let inPrep = new Set<string>();
  let watching = false;

  return {
    observe(observation) {
      if (!observation.registryFresh) {
        // A gap: the next fresh answer is a baseline again.
        watching = false;
        inPrep = new Set();
        return { launches: [], prep: [], arrivals: [] };
      }
      const baseline = !watching;
      watching = true;

      // Latest `task.started` per run id, on the Praxis clock.
      const startedFrame = new Map<string, number>();
      for (const event of observation.events) {
        if (event.type !== "task.started" || !event.taskId) continue;
        const at = Date.parse(event.at);
        if (Number.isFinite(at) && at > (startedFrame.get(event.taskId) ?? -Infinity)) startedFrame.set(event.taskId, at);
      }

      const launches: DispatchFlight[] = [];
      const prep: DispatchPrep[] = [];
      const arrivals: string[] = [];
      const notePrep = (entry: DispatchPrep) => {
        prep.push(entry);
        if (!baseline && !inPrep.has(entry.key)) arrivals.push(entry.key);
      };

      const preparingRunIds = new Set<string>();
      for (const run of observation.runs) {
        if (run.kind === "agent") continue;
        const startedAt = run.startedAt ? Date.parse(run.startedAt) : NaN;
        if (!Number.isFinite(startedAt)) continue;
        const id = `${run.taskId}@${run.startedAt}`;
        const active = run.status === "active";
        const launched = active && (run.phase !== "dispatching" || (startedFrame.get(run.taskId) ?? -Infinity) >= startedAt);
        // First sight: a run that already ended never flies.
        if (!flown.has(id)) flown.set(id, !active);
        // On a baseline a run already launched was not watched launching. That
        // holds for a run seen in preparation before the gap too: its launch
        // happened while nobody watched, so it is recorded without a flight.
        if (baseline && launched) flown.set(id, true);
        if (!flown.get(id) && launched) {
          flown.set(id, true);
          launches.push({ id, runTaskId: run.taskId, taskId: ownerTaskId(run.taskId), executor: run.executor, review: isReview(run), title: run.title || run.taskId });
        } else if (active && !launched) {
          preparingRunIds.add(run.taskId);
          notePrep({
            key: `prep:${run.taskId}`, runTaskId: run.taskId, taskId: ownerTaskId(run.taskId), title: run.title || null,
            executor: run.executor, stage: "preparing", since: run.startedAt ?? null, review: isReview(run), position: null,
          });
        }
      }

      observation.queue.forEach((entry, index) => {
        if (!entry?.taskId || preparingRunIds.has(entry.taskId)) return;
        notePrep({
          key: `prep:${entry.taskId}`, runTaskId: entry.taskId, taskId: ownerTaskId(entry.taskId), title: entry.title ?? null,
          executor: entry.executor ?? null, stage: "queued", since: entry.enqueuedAt ?? null, review: entry.taskId.startsWith(REVIEW_PREFIX), position: index + 1,
        });
      });

      inPrep = new Set(prep.map((entry) => entry.key));
      return { launches, prep, arrivals };
    },
  };
}
