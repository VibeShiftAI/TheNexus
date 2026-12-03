import test from "node:test";
import assert from "node:assert/strict";

import { createDispatchFlightTracker, ownerTaskId, type DispatchObservation, type FlightRunInput } from "../dispatch-flights";

const T0 = Date.parse("2026-12-03T15:00:00.000Z");
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();
const run = (taskId: string, executor: string, startedAt: string, extra: Partial<FlightRunInput> = {}): FlightRunInput =>
  ({ taskId, executor, title: `Title of ${taskId}`, kind: taskId.startsWith("qa--") ? "qa" : "task", phase: "thinking", status: "active", startedAt, ...extra });
const seen = (partial: Partial<DispatchObservation>): DispatchObservation => ({ registryFresh: true, runs: [], queue: [], events: [], ...partial });
const started = (taskId: string, time: string) => ({ type: "task.started", taskId, at: time });

test("a run already in flight when the page starts watching does not fly", () => {
  const tracker = createDispatchFlightTracker();
  const first = tracker.observe(seen({ runs: [run("a", "codex", at(-600))], events: [started("a", at(-598))] }));
  assert.deepEqual(first.launches, []);
  assert.deepEqual(first.prep, []);
  // The next polls and re-renders of the same state stay quiet too.
  assert.deepEqual(tracker.observe(seen({ runs: [run("a", "codex", at(-600), { phase: "writing" })] })).launches, []);
});

test("a dispatch watched from preparation to launch flies exactly once, to the executor the registry names", () => {
  const tracker = createDispatchFlightTracker();
  tracker.observe(seen({}));
  const preparing = tracker.observe(seen({ runs: [run("a", "claude-code", at(10), { phase: "dispatching" })] }));
  assert.deepEqual(preparing.launches, []);
  assert.deepEqual(preparing.prep.map((p) => [p.taskId, p.stage, p.executor]), [["a", "preparing", "claude-code"]]);
  assert.deepEqual(preparing.arrivals, ["prep:a"]);

  // The executor's task.started frame is the launch, even before the registry phase moves on.
  const launch = tracker.observe(seen({ runs: [run("a", "claude-code", at(10), { phase: "dispatching" })], events: [started("a", at(14))] }));
  assert.deepEqual(launch.launches.map((f) => [f.id, f.taskId, f.executor, f.review]), [[`a@${at(10)}`, "a", "claude-code", false]]);
  assert.deepEqual(launch.prep, []);

  // Re-render, poll, phase changes and a stream replay of the same frame: nothing more.
  for (const next of [
    seen({ runs: [run("a", "claude-code", at(10), { phase: "dispatching" })], events: [started("a", at(14))] }),
    seen({ runs: [run("a", "claude-code", at(10), { phase: "thinking" })], events: [started("a", at(14))] }),
    seen({ runs: [run("a", "claude-code", at(10), { phase: "testing" })], events: [started("a", at(14)), started("a", at(14))] }),
    seen({ runs: [run("a", "claude-code", at(10), { status: "completed", phase: "completed" })] }),
  ]) assert.deepEqual(tracker.observe(next).launches, []);
});

test("a run first seen already past preparation, between two fresh answers, flies once", () => {
  const tracker = createDispatchFlightTracker();
  tracker.observe(seen({ runs: [run("old", "codex", at(-300))] }));
  const next = tracker.observe(seen({ runs: [run("old", "codex", at(-300)), run("new", "antigravity", at(20))] }));
  assert.deepEqual(next.launches.map((f) => [f.taskId, f.executor]), [["new", "antigravity"]]);
  assert.deepEqual(tracker.observe(seen({ runs: [run("old", "codex", at(-300)), run("new", "antigravity", at(20))] })).launches, []);
});

test("a task.started frame alone never flies, and a replayed frame older than the run is not launch evidence", () => {
  const tracker = createDispatchFlightTracker();
  tracker.observe(seen({}));
  // No registry run: there is no identity to fly.
  assert.deepEqual(tracker.observe(seen({ events: [started("ghost", at(5))] })).launches, []);
  // A second dispatch of the same task is being prepared; the first dispatch's frame is replayed.
  tracker.observe(seen({ runs: [run("a", "codex", at(0))] }));
  const again = tracker.observe(seen({ runs: [run("a", "codex", at(900), { phase: "dispatching" })], events: [started("a", at(2))] }));
  assert.deepEqual(again.launches, []);
  assert.deepEqual(again.prep.map((p) => p.stage), ["preparing"]);
});

test("a second dispatch of the same task is a new run and gets its own flight", () => {
  const tracker = createDispatchFlightTracker();
  tracker.observe(seen({}));
  assert.equal(tracker.observe(seen({ runs: [run("a", "codex", at(0))] })).launches.length, 1);
  tracker.observe(seen({ runs: [run("a", "codex", at(0), { status: "failed", phase: "failed" })] }));
  const second = tracker.observe(seen({ runs: [run("a", "claude-code", at(600))] }));
  assert.deepEqual(second.launches.map((f) => [f.id, f.executor]), [[`a@${at(600)}`, "claude-code"]]);
});

test("after a gap in the registry signal the next fresh answer is a baseline, not a replay", () => {
  const tracker = createDispatchFlightTracker();
  tracker.observe(seen({ runs: [] }));
  // The poll fails or goes stale (a reconnect): nothing is concluded.
  const gap = tracker.observe({ registryFresh: false, runs: [run("a", "codex", at(30))], queue: [], events: [started("a", at(31))] });
  assert.deepEqual(gap, { launches: [], prep: [], arrivals: [] });
  // Back again: the run that launched unseen is already in flight; one still being prepared is shown without an arrival.
  const back = tracker.observe(seen({ runs: [run("a", "codex", at(30)), run("b", "codex", at(58), { phase: "dispatching" })], events: [started("a", at(31))] }));
  assert.deepEqual(back.launches, []);
  assert.deepEqual(back.prep.map((p) => p.taskId), ["b"]);
  assert.deepEqual(back.arrivals, []);
  // The one still being prepared launches while watched: it flies.
  assert.deepEqual(tracker.observe(seen({ runs: [run("a", "codex", at(30)), run("b", "codex", at(58))] })).launches.map((f) => f.taskId), ["b"]);
});

test("a run seen in preparation, then lost in a gap, does not fly when it comes back already launched", () => {
  for (const evidence of ["phase", "frame"] as const) {
    const tracker = createDispatchFlightTracker();
    tracker.observe(seen({}));
    const preparing = run("a", "codex", at(10), { phase: "dispatching" });
    assert.deepEqual(tracker.observe(seen({ runs: [preparing] })).prep.map((p) => p.key), ["prep:a"]);
    // The gap: the launch happens while nothing fresh arrives.
    assert.deepEqual(tracker.observe({ registryFresh: false, runs: [preparing], queue: [], events: [] }), { launches: [], prep: [], arrivals: [] });
    // First fresh answer: launched, by the registry phase or by the executor's frame. Nobody watched it leave.
    const launchedState = evidence === "phase"
      ? seen({ runs: [run("a", "codex", at(10), { phase: "thinking" })] })
      : seen({ runs: [preparing], events: [started("a", at(14))] });
    const back = tracker.observe(launchedState);
    assert.deepEqual(back.launches, [], `launch known by ${evidence}`);
    assert.deepEqual(back.prep, []);
    // And it stays quiet afterwards.
    assert.deepEqual(tracker.observe(launchedState).launches, []);
    assert.deepEqual(tracker.observe(seen({ runs: [run("a", "codex", at(10), { phase: "writing" })], events: [started("a", at(14))] })).launches, []);
  }
});

test("a run still in preparation across a gap flies once when it launches while watched again", () => {
  const tracker = createDispatchFlightTracker();
  tracker.observe(seen({}));
  const preparing = run("a", "codex", at(10), { phase: "dispatching" });
  tracker.observe(seen({ runs: [preparing] }));
  tracker.observe({ registryFresh: false, runs: [], queue: [], events: [] });
  // Back, and still being prepared: shown, with no second entrance.
  const back = tracker.observe(seen({ runs: [preparing] }));
  assert.deepEqual([back.launches, back.prep.map((p) => p.key), back.arrivals], [[], ["prep:a"], []]);
  // The launch is watched: one flight, and only one.
  const launchedState = seen({ runs: [preparing], events: [started("a", at(40))] });
  assert.deepEqual(tracker.observe(launchedState).launches.map((f) => f.id), [`a@${at(10)}`]);
  assert.deepEqual(tracker.observe(launchedState).launches, []);
  // A second gap after the flight changes nothing for this run.
  tracker.observe({ registryFresh: false, runs: [], queue: [], events: [] });
  assert.deepEqual(tracker.observe(seen({ runs: [run("a", "codex", at(10), { phase: "writing" })] })).launches, []);
});

test("a run that ends before it launches never flies", () => {
  const tracker = createDispatchFlightTracker();
  tracker.observe(seen({}));
  tracker.observe(seen({ runs: [run("a", "codex", at(0), { phase: "dispatching" })] }));
  assert.deepEqual(tracker.observe(seen({ runs: [run("a", "codex", at(0), { status: "failed", phase: "failed" })] })).launches, []);
  // First seen already ended: no flight either.
  assert.deepEqual(tracker.observe(seen({ runs: [run("b", "codex", at(3), { status: "completed", phase: "completed" })] })).launches, []);
});

test("queued work is being prepared: it arrives once, keeps its place, and hands over to the run", () => {
  const tracker = createDispatchFlightTracker();
  tracker.observe(seen({ queue: [{ taskId: "waiting", title: "Was queued before the page opened", executor: "codex", enqueuedAt: at(-90) }] }));
  const queued = tracker.observe(seen({ queue: [
    { taskId: "waiting", title: "Was queued before the page opened", executor: "codex", enqueuedAt: at(-90) },
    { taskId: "a", title: "Fresh", executor: "claude-code", enqueuedAt: at(5) },
    { taskId: "nameless", title: "No executor yet", enqueuedAt: at(6) },
  ] }));
  assert.deepEqual(queued.prep.map((p) => [p.taskId, p.stage, p.position, p.executor]), [["waiting", "queued", 1, "codex"], ["a", "queued", 2, "claude-code"], ["nameless", "queued", 3, null]]);
  // Only what entered the queue while watching is an arrival.
  assert.deepEqual(queued.arrivals, ["prep:a", "prep:nameless"]);
  assert.deepEqual(tracker.observe(seen({ queue: [{ taskId: "a", title: "Fresh", executor: "claude-code", enqueuedAt: at(5) }] })).arrivals, []);
  // Praxis registers the run: the same task is shown once, as preparing.
  const preparing = tracker.observe(seen({ queue: [{ taskId: "a", executor: "claude-code", enqueuedAt: at(5) }], runs: [run("a", "claude-code", at(40), { phase: "dispatching" })] }));
  assert.deepEqual(preparing.prep.map((p) => [p.taskId, p.stage, p.key]), [["a", "preparing", "prep:a"]]);
  // Moving from the queue to preparation is the same stay: no second entrance.
  assert.deepEqual(preparing.arrivals, []);
  assert.equal(tracker.observe(seen({ runs: [run("a", "claude-code", at(40))] })).launches.length, 1);
});

test("a review run flies from the task it reviews; agent runs and runs without a start time do not fly", () => {
  const tracker = createDispatchFlightTracker();
  tracker.observe(seen({}));
  const result = tracker.observe(seen({ runs: [
    run("qa--a", "codex", at(1)),
    run("agent:research", "claude-code", at(2), { kind: "agent" }),
    run("undated", "codex", ""),
  ] }));
  assert.deepEqual(result.launches.map((f) => [f.runTaskId, f.taskId, f.review]), [["qa--a", "a", true]]);
  assert.equal(ownerTaskId("qa--a"), "a");
  assert.equal(ownerTaskId("a"), "a");
});

test("each tracker keeps its own record: a reloaded page starts from a baseline", () => {
  const state = seen({ runs: [run("a", "codex", at(0))] });
  const first = createDispatchFlightTracker();
  first.observe(seen({}));
  assert.equal(first.observe(state).launches.length, 1);
  assert.deepEqual(createDispatchFlightTracker().observe(state).launches, []);
});
