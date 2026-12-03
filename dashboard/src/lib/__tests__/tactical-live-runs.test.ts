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
    assert.deepEqual([live[0].line.model, live[0].line.modelSource, live[0].line.effort], ["Claude Opus 5.5", "reported", "High"]);
    assert.deepEqual([live[1].line.model, live[1].line.modelSource, live[1].line.effort], ["GPT-6 Astra", "requested", "X-High"]);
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

test("the open CLI session's model, which the bridge activity fills in, is shown as requested", () => {
    const live = tacticalLiveRuns({ activeItems: [item("t1", { model: "gpt-5.6-terra" })], runs: [], feeds: new Map(), registry });
    assert.deepEqual([live[0].line.model, live[0].line.modelSource], ["GPT-5.6 Terra", "requested"]);
    assert.equal(live[0].executor, "codex");
});
