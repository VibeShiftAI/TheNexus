import test from "node:test";
import assert from "node:assert/strict";

import { SLOT_STAGE, createSlotLookup, slotBadge, slotNumbersFrom, stageOfTask, type SlotStage, type SlotStageInput } from "../slot-stage";
import type { BoardLaneId } from "../task-board";

const T0 = Date.parse("2026-12-03T15:00:00.000Z");
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();
const input = (partial: Partial<SlotStageInput> & { lanes?: ReadonlyMap<string, BoardLaneId> } = {}): SlotStageInput =>
  ({ prep: [], launching: new Set(), live: [], results: [], lanes: new Map(), ...partial });
const lanes = (entries: Record<string, BoardLaneId>) => new Map(Object.entries(entries));

test("the day's numbers come from Praxis's ledger block, keyed by board task", () => {
  const numbers = slotNumbersFrom({ slotNumbers: { day: "2026-12-03", tasks: { a: 1, b: 2, "qa--c": 3 } } }, true);
  assert.deepEqual([...numbers], [["a", 1], ["b", 2], ["c", 3]]);
});

// QA round 1 (2026-12-03): Praxis keeps finished runs in the answer with the number they held on the day they ran,
// so a run's number may be an earlier day's. The ledger block is the only source; a run or queue entry never
// numbers a task, whether it is finished, failed, still running or queued, and whatever day it says it is from.
test("the ledger block alone numbers a task: a number carried on a run or a queue entry is never read", () => {
  const executors = {
    runs: [
      { taskId: "a", status: "active", slotNumber: 9, slotDay: "2026-12-04" },
      { taskId: "yesterday", status: "completed", slotNumber: 9, slotDay: "2026-12-03" },
      { taskId: "broke", status: "failed", slotNumber: 7, slotDay: "2026-12-03" },
      { taskId: "qa--b", status: "active", slotNumber: 2, slotDay: "2026-12-04" },
      { taskId: "undated", status: "completed", slotNumber: 5 },
    ],
    cliQueue: [{ taskId: "c", slotNumber: 3, slotDay: "2026-12-04" }, null, { taskId: null, slotNumber: 4 }],
  };
  const state = { slotNumbers: { day: "2026-12-04", tasks: { a: 1 } }, executors };
  assert.deepEqual([...slotNumbersFrom(state, true)], [["a", 1]]);
  // A Praxis that does not send the block yet gives no day to hold a run's number against: nothing is numbered.
  assert.equal(slotNumbersFrom({ executors }, true).size, 0);
  // A block that names no day, or whose task list is not a map, is not a ledger.
  assert.equal(slotNumbersFrom({ slotNumbers: { tasks: { a: 1 } }, executors }, true).size, 0);
  assert.equal(slotNumbersFrom({ slotNumbers: { day: "2026-12-04", tasks: [1, 2] }, executors }, true).size, 0);
  assert.equal(slotNumbersFrom({ slotNumbers: { day: "2026-12-04" }, executors }, true).size, 0);
  // An empty ledger is still a ledger: the day has numbered nobody yet.
  assert.equal(slotNumbersFrom({ slotNumbers: { day: "2026-12-04", tasks: {} }, executors }, true).size, 0);
});

test("nothing is numbered from a stale or failed answer, from no answer, or from a value that is not a slot number", () => {
  const state = { slotNumbers: { day: "2026-12-02", tasks: { a: 1 } } };
  assert.equal(slotNumbersFrom(state, false).size, 0, "an answer that may be an earlier day's numbers nothing");
  assert.equal(slotNumbersFrom(null, true).size, 0);
  assert.equal(slotNumbersFrom({}, true).size, 0);
  const odd = slotNumbersFrom({ slotNumbers: { day: "2026-12-03", tasks: { zero: 0, negative: -1, half: 1.5, text: "4", none: null, ok: 4 } } }, true);
  assert.deepEqual([...odd], [["ok", 4]]);
});

test("each stage has its own words and its own colour; working and in QA review differ in both", () => {
  const stages = Object.keys(SLOT_STAGE) as SlotStage[];
  assert.deepEqual(stages, ["attention", "waiting", "preparing", "working", "review", "idle", "queued", "finished", "passed", "failed"]);
  assert.equal(new Set(stages.map((s) => SLOT_STAGE[s].label)).size, stages.length);
  assert.equal(new Set(stages.map((s) => SLOT_STAGE[s].color)).size, stages.length);
  assert.notEqual(SLOT_STAGE.working.color, SLOT_STAGE.review.color);
  assert.deepEqual(slotBadge(5, "working"), { number: 5, tag: "S5", stage: "working", label: "working", color: "#22d3ee", spoken: "Slot 5: working" });
  assert.equal(slotBadge(9, "review").spoken, "Slot 9: in QA review");
});

test("a task's stage follows it through a dispatch: up next, waiting for a lane, preparing, working, in QA review, finished and passed", () => {
  const board = lanes({ t: "ready" });
  assert.equal(stageOfTask("t", input({ lanes: board })), "queued");
  assert.equal(stageOfTask("t", input({ lanes: board, prep: [{ taskId: "t", stage: "queued", review: false }] })), "waiting");
  assert.equal(stageOfTask("t", input({ lanes: board, prep: [{ taskId: "t", stage: "preparing", review: false }] })), "preparing");
  // Launched, its particle still leaving the row: it is working already.
  assert.equal(stageOfTask("t", input({ lanes: board, prep: [{ taskId: "t", stage: "preparing", review: false }], launching: new Set(["t"]) })), "working");
  const working = lanes({ t: "in_progress" });
  assert.equal(stageOfTask("t", input({ lanes: working, live: [{ taskId: "t", channel: "working", at: at(10) }] })), "working");
  // The run ended and nothing else is live yet.
  assert.equal(stageOfTask("t", input({ lanes: working, results: [{ taskId: "t", status: "success", at: at(60) }] })), "finished");
  // Its review is prepared, launched and running: the task is the review run's owner.
  assert.equal(stageOfTask("t", input({ lanes: working, prep: [{ taskId: "t", stage: "preparing", review: true }] })), "preparing");
  assert.equal(stageOfTask("t", input({ lanes: working, prep: [{ taskId: "t", stage: "preparing", review: true }], launching: new Set(["t"]) })), "review");
  assert.equal(stageOfTask("t", input({ lanes: working, live: [{ taskId: "qa--t", channel: "qa", at: at(90) }], results: [{ taskId: "t", status: "success", at: at(60) }] })), "review");
  assert.equal(stageOfTask("t", input({ lanes: lanes({ t: "complete" }), results: [{ taskId: "t", status: "success", at: at(60) }] })), "passed");
});

test("the latest live run and the latest result decide, not the first one listed", () => {
  const live = [{ taskId: "qa--t", channel: "qa", at: at(10) }, { taskId: "t", channel: "working", at: at(50) }];
  assert.equal(stageOfTask("t", input({ live })), "working");
  assert.equal(stageOfTask("t", input({ live: [...live].reverse() })), "working");
  const results = [{ taskId: "t", status: "failed", at: at(10) }, { taskId: "t", status: "success", at: at(50) }];
  assert.equal(stageOfTask("t", input({ results })), "finished");
  assert.equal(stageOfTask("t", input({ results: [{ taskId: "t", status: "failed", at: at(80) }, ...results] })), "failed");
});

test("failed, needs you and in progress with no live run are told apart, and a live run outranks all three", () => {
  assert.equal(stageOfTask("t", input({ lanes: lanes({ t: "needs_attention" }) })), "attention");
  assert.equal(stageOfTask("t", input({ lanes: lanes({ t: "needs_attention" }), results: [{ taskId: "t", status: "failed", at: at(5) }] })), "failed");
  assert.equal(stageOfTask("t", input({ lanes: lanes({ t: "in_progress" }) })), "idle");
  assert.equal(stageOfTask("t", input({ lanes: lanes({ t: "new" }) })), "queued");
  for (const lane of ["needs_attention", "in_progress", "ready"] as const) {
    assert.equal(stageOfTask("t", input({ lanes: lanes({ t: lane }), live: [{ taskId: "t", channel: "working", at: at(9) }], results: [{ taskId: "t", status: "failed", at: at(5) }] })), "working");
  }
  // Another task's run, result or preparation says nothing about this one.
  const others = input({ prep: [{ taskId: "u", stage: "queued", review: false }], live: [{ taskId: "u", channel: "qa", at: at(1) }, { channel: "working", at: at(2) }], results: [{ taskId: "u", status: "failed", at: at(3) }] });
  assert.equal(stageOfTask("t", others), null);
  assert.equal(stageOfTask("t", input({ lanes: lanes({ t: "cancelled" }) })), null);
});

test("the lookup gives a tag only to a task Praxis numbered today, by task id or run id, and its colour changes with the stage", () => {
  const numbers = new Map([["t", 5]]);
  const queued = createSlotLookup(numbers, input({ lanes: lanes({ t: "ready", bare: "ready" }) }));
  assert.deepEqual(queued("t"), slotBadge(5, "queued"));
  assert.equal(queued("bare"), null, "a task with no number has no tag");
  assert.equal(queued(null), null);
  assert.equal(queued(undefined), null);
  const reviewing = createSlotLookup(numbers, input({ lanes: lanes({ t: "in_progress" }), live: [{ taskId: "qa--t", channel: "qa", at: at(1) }] }));
  assert.deepEqual(reviewing("qa--t"), slotBadge(5, "review"));
  assert.deepEqual(reviewing("t"), reviewing("qa--t"), "the task and its review run wear the same tag");
  assert.notEqual(queued("t")?.color, reviewing("t")?.color);
  // The number is the ledger's whatever the stage: it is never renumbered here.
  assert.equal(queued("t")?.number, reviewing("t")?.number);
  // No numbers (a stale answer): no tag, whatever the stage inputs say.
  assert.equal(createSlotLookup(new Map(), input({ lanes: lanes({ t: "ready" }) }))("t"), null);
});
