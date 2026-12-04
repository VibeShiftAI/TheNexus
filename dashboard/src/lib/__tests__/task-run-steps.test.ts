import test from "node:test";
import assert from "node:assert/strict";

import type { TurnStep } from "../chat-turn-steps";
import {
    RESTING_STEPS,
    RUN_STEPS_FRAME,
    createTaskRunStepsStore,
    currentStep,
    isRunStepsFrame,
    restingSteps,
    runOwnerTaskId,
} from "../task-run-steps";

const T0 = "2026-12-03T10:00:00.000Z";
const T1 = "2026-12-03T11:00:00.000Z";

const step = (seq: number, text: string, status: TurnStep["status"] = "done", kind: TurnStep["kind"] = "tool"): TurnStep =>
    ({ id: `s${seq}`, seq, kind, text, status });

const run = (taskId: string, seq: number, steps: TurnStep[], extra: Record<string, unknown> = {}) =>
    ({ taskId, executor: "claude-code", runStartedAt: T0, seq, steps, stepCount: steps.length ? Math.max(...steps.map(s => s.seq)) : 0, ...extra });

const frame = (eventId: string | undefined, ...runs: unknown[]) => ({ type: RUN_STEPS_FRAME, eventId, at: T0, runs });

/** A snapshot read the test answers when it chooses. */
function deferredReads() {
    const pending: { resolve: (body: unknown) => void; reject: (error: Error) => void }[] = [];
    return {
        fetchSnapshot: () => new Promise<unknown>((resolve, reject) => pending.push({ resolve, reject })),
        answer(body: unknown) {
            const next = pending.shift();
            assert.ok(next, "a snapshot read is waiting");
            next.resolve(body);
        },
        fail() {
            pending.shift()?.reject(new Error("down"));
        },
        waiting: () => pending.length,
    };
}

test("a frame's steps reach their run's feed; a review run's feed belongs to the reviewed task; a second copy of a frame changes nothing", async () => {
    const store = createTaskRunStepsStore({ fetchSnapshot: async () => ({ runs: [] }) });
    store.ingest(frame("e1",
        run("t1", 1, [step(1, "Read the brief"), step(2, "Edit taskboard-station.tsx", "running")]),
        run("qa--t2", 1, [step(1, "Run the dashboard tests", "running")], { executor: "codex" }),
    ));
    const worker = store.feed("t1");
    assert.deepEqual(worker?.steps.map(s => s.text), ["Read the brief", "Edit taskboard-station.tsx"]);
    assert.equal(worker?.review, false);
    assert.equal(worker?.taskId, "t1");
    const review = store.feed("qa--t2");
    assert.equal(review?.taskId, "t2", "a review's feed goes on the reviewed task's card");
    assert.equal(review?.review, true);
    assert.equal(review?.executor, "codex");

    const before = store.getSnapshot();
    store.ingest(frame("e1", run("t1", 1, [step(3, "A copy must not add this")])));
    assert.equal(store.getSnapshot(), before, "the socket's and the SSE fallback's copies of one frame apply once");

    // The running step finishes in the next frame: one step, updated in place.
    store.ingest(frame("e2", run("t1", 2, [step(2, "Edit taskboard-station.tsx", "done"), step(3, "Run the tests", "running")])));
    assert.deepEqual(store.feed("t1")?.steps.map(s => `${s.text}:${s.status}`), ["Read the brief:done", "Edit taskboard-station.tsx:done", "Run the tests:running"]);
    assert.equal(store.feed("t1")?.seq, 2);
});

test("malformed frames, runs and steps are ignored", () => {
    const store = createTaskRunStepsStore({ fetchSnapshot: async () => ({ runs: [] }) });
    store.ingest({ type: "task.updated", runs: [run("t1", 1, [step(1, "not a step frame")])] });
    store.ingest({ type: RUN_STEPS_FRAME, runs: "nope" });
    store.ingest(frame("m1", { ...run("t1", 1, [step(1, "x")]), runStartedAt: "" }, run("t2", 0, [step(1, "frames count from 1")]), null));
    assert.equal(store.getSnapshot().size, 0);
    store.ingest(frame("m2", run("t3", 1, [step(1, "kept"), { id: "bad", seq: "2", kind: "tool", text: 5, status: "done" } as unknown as TurnStep])));
    assert.deepEqual(store.feed("t3")?.steps.map(s => s.text), ["kept"]);
    assert.equal(isRunStepsFrame({ type: RUN_STEPS_FRAME }), true);
    assert.equal(isRunStepsFrame({ type: "heartbeat" }), false);
    assert.equal(runOwnerTaskId("qa--abc"), "abc");
    assert.equal(runOwnerTaskId("abc"), "abc");
});

test("the snapshot is read once when the first card mounts, however many cards listen, and never without a listener", async () => {
    const reads = deferredReads();
    const store = createTaskRunStepsStore({ fetchSnapshot: reads.fetchSnapshot });
    store.ingest(frame("e1", run("t1", 1, [step(1, "one")])));
    store.ingest(frame("e2", run("t1", 3, [step(3, "three")])));
    assert.equal(store.reads(), 0, "a gap with nobody listening reads nothing");

    const offA = store.subscribe(() => {});
    const offB = store.subscribe(() => {});
    const offC = store.subscribe(() => {});
    assert.equal(store.reads(), 1, "three cards, one read");
    reads.answer({ runs: [run("t1", 3, [step(1, "one"), step(2, "two"), step(3, "three")])] });
    await store.settled();
    assert.deepEqual(store.feed("t1")?.steps.map(s => s.text), ["one", "two", "three"], "the snapshot fills the step the gap lost");

    // Frames in order: no read, however many arrive.
    for (let seq = 4; seq <= 20; seq += 1) store.ingest(frame(`f${seq}`, run("t1", seq, [step(seq, `step ${seq}`)])));
    assert.equal(store.reads(), 1, "no polling: frames in order never read the snapshot");
    assert.equal(store.feed("t1")?.steps.length, 20);
    offA(); offB(); offC();
});

test("a skipped frame counter reads the snapshot again, and a skip during that read is followed by exactly one more", async () => {
    const reads = deferredReads();
    const store = createTaskRunStepsStore({ fetchSnapshot: reads.fetchSnapshot });
    const off = store.subscribe(() => {});
    reads.answer({ runs: [] });
    await store.settled();
    assert.equal(store.reads(), 1);

    store.ingest(frame("e1", run("t1", 1, [step(1, "one")])));
    store.ingest(frame("e3", run("t1", 3, [step(3, "three")])));
    assert.equal(store.reads(), 2, "frame 2 never arrived");
    store.ingest(frame("e5", run("t1", 5, [step(5, "five")])));
    store.ingest(frame("e7", run("t1", 7, [step(7, "seven")])));
    assert.equal(store.reads(), 2, "skips during a read wait for it");
    reads.answer({ runs: [run("t1", 3, [step(1, "one"), step(2, "two"), step(3, "three")])] });
    await store.settled();
    assert.equal(store.reads(), 3, "one more read covers every skip that came during the first");
    reads.answer({ runs: [run("t1", 7, [1, 2, 3, 4, 5, 6, 7].map(n => step(n, `s${n}`)))] });
    await store.settled();
    assert.equal(store.reads(), 3);
    assert.equal(store.feed("t1")?.steps.length, 7);
    assert.equal(store.feed("t1")?.seq, 7);
    off();
});

test("a skip during a read that outlives every card is still known when it ends: the next card to mount reads again", async () => {
    const reads = deferredReads();
    const store = createTaskRunStepsStore({ fetchSnapshot: reads.fetchSnapshot });
    const off = store.subscribe(() => {});
    assert.equal(store.reads(), 1);
    store.ingest(frame("e1", run("t1", 1, [step(1, "one")])));
    store.ingest(frame("e3", run("t1", 3, [step(3, "three")])));
    assert.equal(store.reads(), 1, "the skip waits for the read under way");
    // Robert leaves the bridge before the read answers; the read began before frame 2 was lost.
    off();
    reads.answer({ runs: [run("t1", 1, [step(1, "one")])] });
    await store.settled();
    assert.equal(store.reads(), 1, "with no card listening, nothing reads yet");
    const back = store.subscribe(() => {});
    assert.equal(store.reads(), 2, "the first card back reads the gap that read could not fill");
    reads.answer({ runs: [run("t1", 3, [step(1, "one"), step(2, "two"), step(3, "three")])] });
    await store.settled();
    assert.deepEqual(store.feed("t1")?.steps.map(s => s.text), ["one", "two", "three"]);
    back();
});

test("a failed read keeps what the frames brought; the next gap, reset or recovery asks again", async () => {
    const reads = deferredReads();
    const store = createTaskRunStepsStore({ fetchSnapshot: reads.fetchSnapshot });
    const off = store.subscribe(() => {});
    store.ingest(frame("e1", run("t1", 1, [step(1, "one")])));
    reads.fail();
    await store.settled();
    assert.deepEqual(store.feed("t1")?.steps.map(s => s.text), ["one"]);
    store.ingest(frame("e2", run("t1", 2, [step(2, "two")])));
    assert.equal(store.reads(), 1, "a failure is not retried on a timer");
    store.noteGap();
    assert.equal(store.reads(), 2, "a stream reset or a recovered connection reads again");
    reads.answer({ runs: [run("t1", 2, [step(1, "one"), step(2, "two")])] });
    await store.settled();
    assert.equal(store.feed("t1")?.steps.length, 2);
    off();
});

test("a finished run leaves its card, and a snapshot read before it ended cannot bring it back", async () => {
    const reads = deferredReads();
    const store = createTaskRunStepsStore({ fetchSnapshot: reads.fetchSnapshot });
    store.ingest(frame("e1", run("t1", 1, [step(1, "one")])));
    const off = store.subscribe(() => {});
    store.ingest(frame("e2", run("t1", 2, [], { finished: true })));
    assert.equal(store.feed("t1"), null);
    reads.answer({ runs: [run("t1", 1, [step(1, "one")])] });
    await store.settled();
    assert.equal(store.feed("t1"), null, "the read predates the end");
    store.ingest(frame("e3", run("t1", 3, [step(3, "late")])));
    assert.equal(store.feed("t1"), null, "nor can a late frame of the ended run");
    off();
});

test("a snapshot keeps a run a frame named after the read began, adds runs joined mid-way, and drops runs Praxis no longer lists", async () => {
    const reads = deferredReads();
    const store = createTaskRunStepsStore({ fetchSnapshot: reads.fetchSnapshot });
    store.ingest(frame("e1", run("gone", 1, [step(1, "old")])));
    const off = store.subscribe(() => {});
    store.ingest(frame("e2", run("fresh", 1, [step(1, "started after the read")])));
    reads.answer({ runs: [run("joined", 4, [step(3, "three"), step(4, "four")], { stepCount: 4 })] });
    await store.settled();
    assert.equal(store.feed("gone"), null);
    assert.deepEqual(store.feed("fresh")?.steps.map(s => s.text), ["started after the read"]);
    const joined = store.feed("joined");
    assert.deepEqual(joined?.steps.map(s => s.text), ["three", "four"]);
    assert.equal(joined?.stepCount, 4, "the two steps before this page connected are counted, so the card can say so");
    off();
});

test("a late frame from an earlier run changes nothing; a new run of the task replaces the old one's feed", () => {
    const store = createTaskRunStepsStore({ fetchSnapshot: async () => ({ runs: [] }) });
    store.ingest(frame("e1", run("t1", 1, [step(1, "first run")])));
    store.ingest(frame("e2", run("t1", 1, [step(1, "second run")], { runStartedAt: T1 })));
    assert.deepEqual(store.feed("t1")?.steps.map(s => s.text), ["second run"]);
    assert.equal(store.feed("t1")?.runStartedAt, T1);
    store.ingest(frame("e3", run("t1", 2, [step(2, "first run, late")])));
    assert.deepEqual(store.feed("t1")?.steps.map(s => s.text), ["second run"]);
});

test("a closed card lists the current step and the two before it, keeping a long step that is still running", () => {
    assert.equal(RESTING_STEPS, 3);
    const few = [step(1, "a"), step(2, "b")];
    assert.equal(restingSteps(few), few);
    const many = [step(1, "a"), step(2, "b"), step(3, "c"), step(4, "d"), step(5, "e")];
    assert.deepEqual(restingSteps(many).map(s => s.text), ["c", "d", "e"]);
    const longCommand = [step(1, "a"), step(2, "npm test", "running"), step(3, "c"), step(4, "d"), step(5, "e")];
    assert.deepEqual(restingSteps(longCommand).map(s => s.text), ["npm test", "d", "e"]);
    assert.equal(currentStep(longCommand)?.text, "npm test");
    assert.equal(currentStep(many)?.text, "e");
    assert.equal(currentStep([]), null);
});
