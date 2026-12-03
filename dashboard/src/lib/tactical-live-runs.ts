/**
 * The live runs a Tactical card shows (components/bridge/taskboard-station.tsx):
 * each one paired with its run registry record, its model line and its steps.
 *
 * Which runs are live is the bridge activity's call (the same items that make
 * a row say "working" or "QA" rather than "No live run"), so a card never shows
 * a feed under "No live run", nor "working" without its section. A run's id is
 * its task's, or `qa--<task>` for a review, which belongs on the reviewed
 * task's card. Steps the store holds for a run the activity does not list as
 * live are not shown.
 *
 * Pure: the station passes the activity items, the dispatch-state runs, the
 * step store's feeds and the model registry.
 */

import type { ActivityItem } from "./bridge-activity";
import type { AvailableModels } from "./model-control";
import { runModelLine, type RunModelLine } from "./run-model-line";
import { runOwnerTaskId, type TaskRunFeed } from "./task-run-steps";

/** The fields of a dispatch-state run this module reads. */
export interface RegistryRunLike {
    taskId: string;
    executor: string;
    status: string;
    startedAt?: string;
    model?: string;
    requestedModel?: string;
    requestedEffort?: string;
    servedModel?: string;
}

export interface TacticalLiveRun {
    /** The run's id: the task's, or `qa--<task>` for its review. */
    runTaskId: string;
    /** The board task whose card shows it. */
    taskId: string;
    review: boolean;
    executor: string | null;
    /** When the run started, if known: with the id, it names the run. */
    startedAt: string | null;
    line: RunModelLine;
    /** Its steps, or null when none have reached the page. */
    feed: TaskRunFeed | null;
}

export function tacticalLiveRuns({ activeItems, runs, feeds, registry }: {
    activeItems: readonly ActivityItem[];
    runs: readonly RegistryRunLike[];
    feeds: ReadonlyMap<string, TaskRunFeed>;
    registry: AvailableModels | null | undefined;
}): TacticalLiveRun[] {
    const seen = new Set<string>();
    const live: TacticalLiveRun[] = [];
    for (const item of activeItems) {
        const runTaskId = item.taskId;
        if (!runTaskId || item.status !== "active" || seen.has(runTaskId)) continue;
        seen.add(runTaskId);
        const run = runs.find(r => r.taskId === runTaskId && r.status === "active");
        const executor = run?.executor || item.executor || null;
        const stored = feeds.get(runTaskId) ?? null;
        // A feed left from an earlier run of the same task is not this run's.
        const feed = stored && (!run?.startedAt || stored.runStartedAt === run.startedAt) ? stored : null;
        live.push({
            runTaskId,
            taskId: runOwnerTaskId(runTaskId),
            review: runTaskId !== runOwnerTaskId(runTaskId),
            executor,
            startedAt: run?.startedAt ?? feed?.runStartedAt ?? null,
            line: runModelLine({
                executor,
                servedModel: run?.servedModel,
                requestedModel: run?.requestedModel,
                requestedEffort: run?.requestedEffort,
                // The registry's best-known model, or the open CLI session's (bridge activity fills it in).
                model: run?.model ?? item.model,
            }, registry),
            feed,
        });
    }
    // The worker's section first, then the review's.
    return live.sort((a, b) => Number(a.review) - Number(b.review));
}
