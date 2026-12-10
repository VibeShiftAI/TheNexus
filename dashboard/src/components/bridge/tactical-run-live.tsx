"use client";

/**
 * The live part of a Tactical card (taskboard-station.tsx): for each live run
 * of the card's task, which model and thinking level it is on and what it is
 * doing, in the chat step feed's look (components/chat/turn-steps.tsx).
 *
 * A worker run and a review run (`qa--<task>`) each get their own section,
 * labelled "Worker" or "Review"; a review's sits on the reviewed task's card.
 * The station reads the page's one step store (lib/task-run-steps.ts) and
 * hands each section its run's feed, so a card never fetches or polls.
 *
 * Closed, a section lists the latest steps (RESTING_STEPS) and says how many
 * of how many; open, it lists every step this page holds, in a scroll box that
 * follows the newest unless the reader has scrolled back. Step text is plain
 * text, rendered as such.
 *
 * The model line (lib/run-model-line.ts) leads with what the run is actually
 * using, which only the CLI's own report can say: a model or level no CLI
 * reported reads "unknown". What Praxis asked for at dispatch follows it as
 * "(requested ...)", never in its place. The sentence saying where each value
 * came from is the line's hover title, is read to assistive tech, and shows in
 * the open section.
 */

import { memo, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { ChevronRight } from "lucide-react";

import { TurnStepList, TurnStepRow } from "@/components/chat/turn-steps";
import { hiddenStepCount } from "@/lib/chat-turn-steps";
import type { RunModelLine } from "@/lib/run-model-line";
import { restingSteps, type TaskRunFeed } from "@/lib/task-run-steps";

/** How close to the bottom (px) the open list counts as following the newest step. */
const FOLLOW_SLACK_PX = 8;

function ModelLine({ line }: { line: RunModelLine }) {
    return (
        <span data-run-model className="min-w-0 text-slate-300" title={line.description}>
            <span aria-hidden="true">
                <span data-model-source={line.modelSource} className={line.model ? undefined : "text-slate-500"}>{line.model ?? "model unknown"}</span>
                {line.requestedModel && <span data-requested="model" className="text-slate-500"> (requested {line.requestedModel})</span>}
                <span className="text-slate-600"> · </span>
                <span data-effort-source={line.servedEffort ? "reported" : "unknown"} className={line.servedEffort ? undefined : "text-slate-500"}>
                    {line.servedEffort ? `${line.servedEffort} effort` : "thinking unknown"}
                </span>
                {line.requestedEffort && line.requestedEffort !== line.servedEffort && <span data-requested="effort" className="text-slate-500"> (requested {line.requestedEffort})</span>}
            </span>
            <span className="sr-only">{line.description}</span>
        </span>
    );
}

export const TacticalRunLive = memo(function TacticalRunLive({ runTaskId, review, executor, line, feed, tone, taskTitle }: {
    /** The run's id: the task's, or `qa--<task>` for its review. */
    runTaskId: string;
    review: boolean;
    executor: string | null;
    line: RunModelLine;
    /** This run's steps, or null when none have reached the page. */
    feed: TaskRunFeed | null;
    /** The card's lane colour. */
    tone: string;
    taskTitle: string;
}) {
    const [open, setOpen] = useState(false);
    const listId = useId();
    const boxRef = useRef<HTMLDivElement>(null);
    const following = useRef(true);

    const steps = feed?.steps ?? [];
    const hidden = feed ? hiddenStepCount(feed) : 0;
    const total = steps.length + hidden;
    const resting = restingSteps(steps);
    const more = total > resting.length;
    const silent = executor === "antigravity";
    const role = review ? "Review" : "Worker";

    // Open, the list follows the newest step unless the reader scrolled back up.
    useLayoutEffect(() => {
        const box = boxRef.current;
        if (open && box && following.current) box.scrollTop = box.scrollHeight;
    }, [open, steps]);

    const toggle = () => {
        following.current = true;
        setOpen(value => !value);
    };

    return (
        <section
            data-tactical-live={runTaskId}
            data-role={review ? "review" : "worker"}
            data-open={open}
            aria-label={`${role} run: ${taskTitle}`}
            className="ml-2 rounded-b-md border border-l-2 border-t-0 bg-slate-950/40 px-2 pb-1.5 pt-1"
            style={{ borderColor: `${tone}40`, borderLeftColor: tone } as CSSProperties}
        >
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] leading-4">
                <span className="shrink-0 rounded-sm border px-1 text-[9px] font-semibold uppercase tracking-wide" style={{ color: tone, borderColor: `${tone}66` }}>
                    {role}
                </span>
                <ModelLine line={line} />
            </div>

            {open && <p className="mt-1 text-[10px] leading-4 text-slate-500">{line.description}</p>}

            {total === 0 ? (
                <p className="mt-1 text-[11px] leading-4 text-slate-500">{silent ? "Antigravity does not report its working steps." : "No steps reported yet."}</p>
            ) : open ? (
                <div
                    ref={boxRef}
                    id={listId}
                    role="group"
                    aria-label={`All ${total} steps, scrollable`}
                    tabIndex={0}
                    onScroll={(event) => {
                        const box = event.currentTarget;
                        following.current = box.scrollTop + box.clientHeight >= box.scrollHeight - FOLLOW_SLACK_PX;
                    }}
                    className="max-h-56 overflow-y-auto overscroll-contain rounded focus-visible:outline-2 focus-visible:outline-cyan-300"
                >
                    <TurnStepList steps={steps} hiddenSteps={hidden} label={`${role} run steps`} />
                </div>
            ) : (
                <ol aria-label={`${role} run, latest steps`} className="mt-1 space-y-0.5">
                    {resting.map(step => <TurnStepRow key={step.id} step={step} clamp />)}
                </ol>
            )}

            {total > 0 && silent && <p className="mt-0.5 text-[10px] leading-4 text-slate-500">Antigravity does not report its working steps, so only the launch steps show here.</p>}

            {(more || open) && (
                <button
                    type="button"
                    aria-expanded={open}
                    aria-controls={open ? listId : undefined}
                    onClick={toggle}
                    className="mt-0.5 inline-flex min-h-11 max-w-full items-center gap-1 rounded text-left text-[10px] text-slate-400 transition-colors hover:text-slate-200 focus-visible:outline-2 focus-visible:outline-cyan-300 sm:min-h-6"
                >
                    <ChevronRight aria-hidden size={12} className={`shrink-0 motion-safe:transition-transform ${open ? "rotate-90" : ""}`} />
                    <span className="min-w-0">{open ? `${total} steps · show the latest ${resting.length}` : `Latest ${resting.length} of ${total} steps · show all`}</span>
                </button>
            )}
        </section>
    );
});
