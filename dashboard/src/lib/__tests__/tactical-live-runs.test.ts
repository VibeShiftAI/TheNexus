import test from "node:test";
import assert from "node:assert/strict";

import type { ActivityItem } from "../bridge-activity";
import type { AvailableModels } from "../model-control";
import { tacticalLiveRuns, type RegistryRunLike } from "../tactical-live-runs";
import type { TaskRunFeed } from "../task-run-steps";
import { MODEL_REGISTRY } from "../../../test/fixtures/model-registry.mjs";

const registry = MODEL_REGISTRY as unknown as AvailableModels;
const T0 = "2026-12-03T10:00:00.000Z";
const T1 = "2026-12-03T11:00:00.000Z";

const item = (taskId: string, extra: Partial<ActivityItem> = {}): ActivityItem => ({
    id: `run:${taskId}:${T0}`, at: T0, channel: taskId.startsWith("qa--") ? "qa" : "working", title: taskId, detail: "", status: "active",
    source: "Executor registry", taskId, executor: "codex", ...extra,
});
const feed = (runTaskId: string, runStartedAt = T0): TaskRunFeed => ({
    runTaskId, taskId: runTaskId.replace(/^qa--/, ""), review: runTaskId.startsWith("qa--"), executor: "codex", runStartedAt,
    steps: [{ id: "s1", seq: 1, kind: "tool", text: `step of ${runTaskId}`, status: "running" }], stepCount: 1, seq: 1,
});

test("each live run goes on its task's card with its registry record, model line and steps; a review's on the reviewed task's", () => {
    const runs: RegistryRunLike[] = [
        { taskId: "t1", executor: "claude-code", status: "active", startedAt: T0, servedModel: "claude-opus-5-5", requestedEffort: "high" },
        { taskId: "qa--t1", executor: "codex", status: "active", startedAt: T0, requestedModel: "gpt-6-astra", requestedEffort: "xhigh" },
    ];
    const feeds = new Map([["t1", feed("t1")], ["qa--t1", feed("qa--t1")]]);
    // The review's item comes first, as the activity can order it; the worker's section still leads.
    const live = tacticalLiveRuns({ activeItems: [item("qa--t1"), item("t1", { executor: "claude-code" })], runs, feeds, registry });
    assert.deepEqual(live.map(run => [run.runTaskId, run.taskId, run.review]), [["t1", "t1", false], ["qa--t1", "t1", true]]);
    assert.deepEqual([live[0].line.model, live[0].line.modelSource, live[0].line.requestedEffort], ["Claude Opus 5.5", "reported", "High"]);
    assert.deepEqual([live[1].line.model, live[1].line.modelSource, live[1].line.requestedModel, live[1].line.requestedEffort], [null, "unknown", "GPT-6 Astra", "X-High"]);
    assert.equal(live[0].feed?.steps[0].text, "step of t1");
    assert.equal(live[1].feed?.steps[0].text, "step of qa--t1");
    assert.equal(live[0].startedAt, T0);
});

test("no live run, no section: steps the store holds for a run the activity does not list are not shown", () => {
    const live = tacticalLiveRuns({ activeItems: [], runs: [], feeds: new Map([["t9", feed("t9")]]), registry });
    assert.deepEqual(live, []);
    // An agent run (no task) and a finished item are not a card's live run either.
    const quiet = tacticalLiveRuns({ activeItems: [item("", { taskId: undefined }), item("t2", { status: "success" })], runs: [], feeds: new Map(), registry });
    assert.deepEqual(quiet, []);
});

test("a feed from an earlier run of the task is not this run's; a run the registry has not listed yet keeps its feed and an unknown model", () => {
    const live = tacticalLiveRuns({
        activeItems: [item("t1"), item("t2")],
        runs: [{ taskId: "t1", executor: "codex", status: "active", startedAt: T1 }],
        feeds: new Map([["t1", feed("t1", T0)], ["t2", feed("t2", T0)]]),
        registry,
    });
    assert.equal(live[0].feed, null, "the registry names a later start for t1");
    assert.equal(live[1].feed?.runTaskId, "t2", "nothing contradicts t2's feed");
    assert.equal(live[1].startedAt, T0);
    assert.equal(live[1].line.modelSource, "unknown");
});

test("a model only the bridge activity carries (the open CLI session's, which Praxis did not record for this run) is not shown as recorded at dispatch", () => {
    const live = tacticalLiveRuns({ activeItems: [item("t1", { model: "gpt-5.6-terra" })], runs: [], feeds: new Map(), registry });
    assert.deepEqual([live[0].line.model, live[0].line.modelSource, live[0].line.requestedModel], [null, "unknown", null], "nor as the request");
    assert.equal(live[0].executor, "codex");
    const unrecorded = tacticalLiveRuns({
        activeItems: [item("t1", { model: "gpt-5.6-terra" })],
        runs: [{ taskId: "t1", executor: "codex", status: "active", startedAt: T0 }],
        feeds: new Map(),
        registry,
    });
    assert.deepEqual([unrecorded[0].line.modelSource, unrecorded[0].line.requestedModel], ["unknown", null], "a record without a model is not filled from the item either");
    const recorded = tacticalLiveRuns({
        activeItems: [item("t1", { model: "gpt-5.6-terra" })],
        runs: [{ taskId: "t1", executor: "codex", status: "active", startedAt: T0, requestedModel: "gpt-6-astra" }],
        feeds: new Map(),
        registry,
    });
    assert.deepEqual([recorded[0].line.model, recorded[0].line.modelSource, recorded[0].line.requestedModel], [null, "unknown", "GPT-6 Astra"], "the record's own model, kept apart as the request");
});

test("a run whose record did not change keeps its model line object, so its live section skips the re-render another run's steps cause", () => {
    const runs: RegistryRunLike[] = [
        { taskId: "t1", executor: "claude-code", status: "active", startedAt: T0, servedModel: "claude-opus-5-5", requestedEffort: "high" },
        { taskId: "t2", executor: "codex", status: "active", startedAt: T0, requestedModel: "gpt-6-astra" },
    ];
    const activeItems = [item("t1", { executor: "claude-code" }), item("t2")];
    const first = tacticalLiveRuns({ activeItems, runs, feeds: new Map([["t1", feed("t1")], ["t2", feed("t2")]]), registry });
    // Only t1's steps moved: a new feed for t1, the same one for t2, and every input rebuilt as a render rebuilds them.
    const t2Feed = first[1].feed;
    const second = tacticalLiveRuns({
        activeItems: activeItems.map(entry => ({ ...entry })),
        runs: runs.map(run => ({ ...run })),
        feeds: new Map([["t1", feed("t1")], ["t2", t2Feed!]]),
        registry,
    });
    assert.equal(second[1].line, first[1].line, "t2's line is the same object");
    assert.equal(second[1].feed, t2Feed);
    assert.equal(second[0].line, first[0].line, "t1's record did not change either");
    const changed = tacticalLiveRuns({ activeItems, runs: [runs[0], { ...runs[1], requestedEffort: "xhigh" }], feeds: new Map(), registry });
    assert.notEqual(changed[1].line, first[1].line, "a changed record gets a new line");
    assert.equal(changed[1].line.requestedEffort, "X-High");
    const otherRegistry = tacticalLiveRuns({ activeItems, runs, feeds: new Map(), registry: { ...registry } });
    assert.notEqual(otherRegistry[1].line, first[1].line, "a refetched registry makes new lines");
    assert.deepEqual(otherRegistry[1].line, first[1].line);
});
