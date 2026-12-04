/**
 * The working steps of each live task run, for the Tactical cards.
 *
 * Praxis records what a dispatched CLI run is doing (each tool call, and the
 * reasoning the CLI exposes) with the chat turn's recorder, so a task step has
 * the chat step's plain label and the same redaction, applied in Praxis before
 * anything leaves (Praxis src/executors/run-steps.ts). It sends them as
 * `executor.steps` frames: one frame per flush interval (1.5s) carrying every
 * live run that changed, each run with its own frame counter, and a last frame
 * (`finished`) when the run ends.
 *
 * Delivery is the deck's one live connection: LiveBoardStateProvider's socket,
 * with the shared SSE store as its fallback, hands every step frame to this
 * store and keeps it out of the event ring and the refetch domains. Cards read
 * from here and never fetch or poll. This store reads Praxis's snapshot
 * (GET /api/praxis/run-steps) once when the first card mounts, and again only
 * when it cannot trust what it holds: a run's frame counter skipped, the stream
 * reported a gap it could not replay, or the connection came back.
 *
 * Copies and late arrivals: the socket and the SSE fallback can both deliver a
 * frame, and a snapshot read can answer after a run it lists has ended. What
 * tells a copy from news is each run's own frame counter (Praxis
 * run-steps.ts: it counts from 1, goes up by one per frame, and the `finished`
 * frame is the run's last), not a window of remembered frame ids:
 *   - a frame whose counter is not past the one applied for its run is a copy
 *     or an old frame;
 *   - once a run has ended (its `finished` frame arrived, or a snapshot no
 *     longer lists it and no frame named it after the read began), any frame
 *     or snapshot entry for that run, or for an earlier run of the same id, is
 *     late. The store keeps, for each run id, the start time of its last run
 *     that ended while the page was open: one entry per id, replaced when that
 *     id's next run ends and forgotten when a newer Praxis process speaks
 *     (below), never evicted otherwise, so a copy that arrives late is still
 *     known.
 *
 * The counters live in Praxis's memory, and a restarted Praxis gives a run it
 * adopts a new recorder that counts from 1 again under the same start time.
 * So each frame's runs and each snapshot also name the Praxis process by its
 * start time (`epoch`, Praxis RUN_STEPS_EPOCH), and a counter is compared only
 * with counters from the same process:
 *   - anything from an earlier process than the newest one seen is late;
 *   - a newer process's frame for a run is news whatever its counter: it
 *     replaces what the earlier process sent of that run, and the store reads
 *     the new process's snapshot;
 *   - a snapshot ends only runs its own process sent. A run the earlier
 *     process sent that the new one does not list (not adopted yet, or ended
 *     during the restart) is dropped with no end on record, so the new
 *     process's first frame for it brings it back;
 *   - the ends on record are forgotten when a newer process speaks: what
 *     still comes from the earlier process is refused by its start time.
 * A frame's run or a snapshot that names no process counts as 0, older than
 * any process that names itself.
 *
 * Steps live in page memory only, like chat steps. Step text is plain text and
 * is rendered as such.
 */

import { mergeTurnSteps, type TurnStep } from "./chat-turn-steps";

export const RUN_STEPS_FRAME = "executor.steps";
export const RUN_STEPS_URL = "/api/praxis/run-steps";

const REVIEW_PREFIX = "qa--";

/** One live run's feed, as the cards read it. */
export interface TaskRunFeed {
    /** The run's id as Praxis names it: `qa--<task>` for a review run. */
    runTaskId: string;
    /** The board task whose card shows the feed. */
    taskId: string;
    review: boolean;
    executor: string;
    /** With the run id, names the run: a re-dispatch of the same task is a new run. */
    runStartedAt: string;
    /** Every step this page holds, in Praxis's order. */
    steps: readonly TurnStep[];
    /** Every step Praxis counted, including any that have not reached this page. */
    stepCount: number;
    /** The last frame counter applied. */
    seq: number;
}

interface RunEntry extends TaskRunFeed {
    /** The Praxis process that recorded what this entry holds, by its start time (0: none named). */
    epoch: number;
    /** Frames up to this counter may not have reached this page (0: none missing). */
    missingThrough: number;
    /** The store's frame count when this run last changed by a frame. */
    touched: number;
}

interface RunDelta {
    taskId: string;
    executor: string;
    runStartedAt: string;
    /** The process a frame's run names; a snapshot names its process once, for every run in it. */
    epoch: number;
    seq: number;
    steps: unknown;
    stepCount: number;
    finished: boolean;
}

export function isRunStepsFrame(frame: unknown): frame is { type: string; eventId?: string; runs: unknown } {
    return Boolean(frame) && typeof frame === "object" && (frame as { type?: unknown }).type === RUN_STEPS_FRAME;
}

/** The board task a run id belongs to: a review run `qa--<task>` belongs to `<task>`. */
export function runOwnerTaskId(runTaskId: string): string {
    return runTaskId.startsWith(REVIEW_PREFIX) ? runTaskId.slice(REVIEW_PREFIX.length) : runTaskId;
}

/** The Praxis process a frame's run or a snapshot names, by its start time; 0 when it names none. */
function processEpoch(value: unknown): number {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function readDelta(raw: unknown, { frame, epoch }: { frame: boolean; epoch?: number }): RunDelta | null {
    if (!raw || typeof raw !== "object") return null;
    const run = raw as Record<string, unknown>;
    const taskId = typeof run.taskId === "string" ? run.taskId.trim() : "";
    const runStartedAt = typeof run.runStartedAt === "string" ? run.runStartedAt : "";
    const seq = Number(run.seq);
    // A frame counts from 1; a snapshot of a run that has sent nothing yet says 0.
    if (!taskId || !runStartedAt || !Number.isSafeInteger(seq) || seq < (frame ? 1 : 0)) return null;
    const stepCount = Number(run.stepCount);
    return {
        taskId,
        executor: typeof run.executor === "string" ? run.executor : "",
        runStartedAt,
        epoch: epoch ?? processEpoch(run.epoch),
        seq,
        steps: run.steps,
        stepCount: Number.isSafeInteger(stepCount) && stepCount > 0 ? stepCount : 0,
        finished: run.finished === true,
    };
}

function startTime(iso: string): number {
    const at = Date.parse(iso);
    return Number.isFinite(at) ? at : 0;
}

function highestSeq(steps: readonly TurnStep[]): number {
    return steps.reduce((max, step) => Math.max(max, step.seq), 0);
}

export interface TaskRunStepsDeps {
    /** Reads the snapshot; resolves to the parsed body, or rejects. */
    fetchSnapshot: () => Promise<unknown>;
}

function defaultDeps(): TaskRunStepsDeps {
    return {
        fetchSnapshot: async () => {
            const response = await fetch(RUN_STEPS_URL, { cache: "no-store", credentials: "same-origin" });
            if (!response.ok) throw new Error(`run steps: ${response.status}`);
            return response.json();
        },
    };
}

export function createTaskRunStepsStore(overrides: Partial<TaskRunStepsDeps> = {}) {
    const deps: TaskRunStepsDeps = { ...defaultDeps(), ...overrides };
    const runs = new Map<string, RunEntry>();
    const listeners = new Set<() => void>();
    /** Run id → start time of its last run that ended while the page was open, under the newest Praxis process. */
    const ended = new Map<string, string>();
    /** The newest Praxis process whose frames or snapshot reached this page, by its start time; 0 before any. */
    let epoch = 0;
    let feeds: ReadonlyMap<string, TaskRunFeed> = new Map();
    let frames = 0;
    /** True until a snapshot has been applied, and again after a gap nobody has filled. */
    let stale = true;
    let inFlight: Promise<void> | null = null;
    let again = false;
    let reads = 0;

    const emit = () => {
        feeds = new Map(runs);
        listeners.forEach(listener => listener());
    };
    /** This run, or a later run of the same id, has ended: whatever still arrives about it is late. */
    const endedAlready = (taskId: string, runStartedAt: string) => {
        const last = ended.get(taskId);
        return last !== undefined && (last === runStartedAt || startTime(runStartedAt) < startTime(last));
    };
    const markEnded = (taskId: string, runStartedAt: string) => {
        if (!endedAlready(taskId, runStartedAt)) ended.set(taskId, runStartedAt);
    };
    /**
     * A newer Praxis process has spoken. The runs that ended under the earlier one are
     * no longer kept: anything that process still sends is refused by its start time.
     */
    const enterProcess = (next: number) => {
        epoch = next;
        ended.clear();
    };

    function catchUp(): Promise<void> {
        if (inFlight) return inFlight;
        const since = frames;
        reads += 1;
        inFlight = deps.fetchSnapshot()
            .then((body) => {
                const list = body && typeof body === "object" ? (body as { runs?: unknown }).runs : undefined;
                if (!Array.isArray(list)) throw new Error("run steps: malformed snapshot");
                const applied = applySnapshot(list, since, processEpoch((body as { epoch?: unknown }).epoch));
                // A gap noted while this read was under way is not filled by it, nor is anything by a
                // list from a Praxis process that has since been replaced. When no card is left to
                // read again for, the next card to mount does.
                stale = again || !applied;
            })
            .catch(() => {
                // Keep what the frames brought; the next gap, reset, recovery or mount asks again.
                stale = true;
            })
            .finally(() => {
                inFlight = null;
                if (again) {
                    again = false;
                    if (listeners.size) void catchUp();
                }
            });
        return inFlight;
    }

    /** Something may be missing. A read already under way may predate it, so it is followed by one more. */
    function requestCatchUp() {
        stale = true;
        if (inFlight) again = true;
        else if (listeners.size) void catchUp();
    }

    /**
     * Praxis's list is every live run its process holds: of the runs that process sent, what it
     * leaves out has ended, unless a frame named it after the read began. Returns false, changing
     * nothing, for a list from a Praxis process that has since been replaced.
     */
    function applySnapshot(list: unknown[], since: number, listed: number): boolean {
        if (listed < epoch) return false;
        if (listed > epoch) enterProcess(listed);
        const next = new Map<string, RunEntry>();
        for (const raw of list) {
            const delta = readDelta(raw, { frame: false, epoch: listed });
            if (!delta || endedAlready(delta.taskId, delta.runStartedAt)) continue;
            const current = runs.get(delta.taskId);
            const sameRun = current?.runStartedAt === delta.runStartedAt;
            if (current && !sameRun && startTime(current.runStartedAt) > startTime(delta.runStartedAt)) {
                next.set(delta.taskId, current);
                continue;
            }
            // What an earlier Praxis process sent of this run is no base for this process's counter.
            const same = sameRun && current.epoch === listed;
            const steps = mergeTurnSteps(same ? current.steps : [], delta.steps);
            const seq = Math.max(same ? current.seq : 0, delta.seq);
            next.set(delta.taskId, {
                runTaskId: delta.taskId,
                taskId: runOwnerTaskId(delta.taskId),
                review: delta.taskId.startsWith(REVIEW_PREFIX),
                executor: delta.executor || current?.executor || "",
                runStartedAt: delta.runStartedAt,
                epoch: listed,
                steps,
                stepCount: Math.max(same ? current.stepCount : 0, delta.stepCount, steps.length, highestSeq(steps)),
                seq,
                missingThrough: same && current.missingThrough > delta.seq ? current.missingThrough : 0,
                touched: same ? current.touched : 0,
            });
        }
        for (const [taskId, entry] of runs) {
            if (next.has(taskId)) continue;
            // Sent by an earlier Praxis process and not listed by this one: not adopted yet, or ended
            // in the restart. Dropped with no end on record, so this process's first frame for the
            // run, if it adopted it, brings it back.
            if (entry.epoch !== listed) continue;
            if (entry.touched > since) next.set(taskId, entry);
            // Praxis no longer lists it and no frame named it after the read began: it ended,
            // so a copy of one of its frames still on the slower transport cannot bring it back.
            else markEnded(taskId, entry.runStartedAt);
        }
        runs.clear();
        for (const [taskId, entry] of next) runs.set(taskId, entry);
        emit();
        return true;
    }

    return {
        subscribe(listener: () => void) {
            listeners.add(listener);
            if (stale && !inFlight) void catchUp();
            return () => { listeners.delete(listener); };
        },
        getSnapshot: () => feeds,
        /** The live feed of one run id (`<task>` or `qa--<task>`), or null. */
        feed(runTaskId: string): TaskRunFeed | null {
            return feeds.get(runTaskId) ?? null;
        },
        /**
         * Apply one `executor.steps` frame. A second copy, an old frame or a malformed run is
         * ignored, by the Praxis process that recorded it, each run's frame counter and the runs
         * that have ended (see the top of the file).
         */
        ingest(frame: unknown) {
            if (!isRunStepsFrame(frame) || !Array.isArray(frame.runs)) return;
            frames += 1;
            let changed = false;
            let gap = false;
            for (const raw of frame.runs) {
                const delta = readDelta(raw, { frame: true });
                if (!delta) continue;
                // Recorded by a Praxis process that has since been replaced: late, whatever its counter says.
                if (delta.epoch < epoch) continue;
                if (delta.epoch > epoch) {
                    // A restart: read what the new process holds. The earlier process's entries stay
                    // until this process's frames or its snapshot replace or drop them.
                    if (epoch) gap = true;
                    enterProcess(delta.epoch);
                }
                if (endedAlready(delta.taskId, delta.runStartedAt)) continue;
                const current = runs.get(delta.taskId);
                const sameRun = current?.runStartedAt === delta.runStartedAt;
                // A late frame from an earlier run of the same task changes nothing.
                if (current && !sameRun && startTime(current.runStartedAt) > startTime(delta.runStartedAt)) continue;
                // What an earlier Praxis process sent of this run is no base for this process's counter.
                const same = sameRun && current.epoch === delta.epoch;
                if (same && delta.seq <= current.seq) continue;
                const expected = (same ? current.seq : 0) + 1;
                if (delta.finished) {
                    markEnded(delta.taskId, delta.runStartedAt);
                    if (runs.delete(delta.taskId)) changed = true;
                    continue;
                }
                const skipped = delta.seq > expected;
                if (skipped) gap = true;
                const steps = mergeTurnSteps(same ? current.steps : [], delta.steps);
                runs.set(delta.taskId, {
                    runTaskId: delta.taskId,
                    taskId: runOwnerTaskId(delta.taskId),
                    review: delta.taskId.startsWith(REVIEW_PREFIX),
                    executor: delta.executor || (same ? current.executor : ""),
                    runStartedAt: delta.runStartedAt,
                    epoch: delta.epoch,
                    steps,
                    stepCount: Math.max(same ? current.stepCount : 0, delta.stepCount, steps.length, highestSeq(steps)),
                    seq: delta.seq,
                    missingThrough: skipped ? delta.seq - 1 : same ? current.missingThrough : 0,
                    touched: frames,
                });
                changed = true;
            }
            if (changed) emit();
            if (gap) requestCatchUp();
        },
        /** The stream lost frames it cannot replay, or the connection came back: read the snapshot again. */
        noteGap() {
            requestCatchUp();
        },
        /** Snapshot reads started so far (tests and the browser check count them). */
        reads: () => reads,
        /** Run ids with an ended run on record (tests check it holds one per id). */
        endedRunIds: () => ended.size,
        /** Resolves when the snapshot read in flight, if any, has settled. */
        settled: () => inFlight ?? Promise.resolve(),
        resetForTests() {
            runs.clear();
            ended.clear();
            epoch = 0;
            frames = 0;
            stale = true;
            again = false;
            reads = 0;
            emit();
        },
    };
}

export type TaskRunStepsStore = ReturnType<typeof createTaskRunStepsStore>;

let shared: TaskRunStepsStore | null = null;

/** The page's one store: the live connection feeds it and every Tactical card reads it. */
export function getTaskRunSteps(): TaskRunStepsStore {
    if (!shared) shared = createTaskRunStepsStore();
    return shared;
}

/** Test seam: swap the page's store. */
export function setTaskRunStepsForTests(store: TaskRunStepsStore | null): void {
    shared = store;
}

/** The step a card leads with: the newest one still running, else the newest. */
export function currentStep(steps: readonly TurnStep[]): TurnStep | null {
    for (let index = steps.length - 1; index >= 0; index -= 1) {
        if (steps[index].status === "running") return steps[index];
    }
    return steps.length ? steps[steps.length - 1] : null;
}

/**
 * How many steps a closed card lists: the current step and the two before it,
 * so a card says what the run is doing and what it just did, and several live
 * cards still fit beside Ops. A design choice, not a limit from Praxis; the
 * card says how many it shows of how many and opens to all of them.
 */
export const RESTING_STEPS = 3;

/**
 * The steps a closed card lists, oldest first: the newest `count`, and the
 * current step even when it started before them (a long command still running
 * while quicker steps finish after it).
 */
export function restingSteps(steps: readonly TurnStep[], count: number = RESTING_STEPS): readonly TurnStep[] {
    if (steps.length <= count) return steps;
    const latest = steps.slice(steps.length - count);
    const current = currentStep(steps);
    if (!current || latest.includes(current)) return latest;
    return [current, ...latest.slice(1)];
}
