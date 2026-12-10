/**
 * ExecutorDetailModal — drill-down popup for a crew member / dispatch lane.
 * Refreshes shared dispatch telemetry on open and shows the runs, queue
 * and worker state for one executor (or the local LLM queue). Opened from
 * the Ops graphic (DispatchStation): a provider node or any of its run nodes.
 */
"use client";

import { useEffect, useMemo } from "react";
import { dispatchStateIsFresh, useDispatchState } from "@/hooks/use-dispatch-state";
import { describeLocalActivity } from "@/lib/local-model";
import Link from "next/link";
import { ArrowUpRight, Loader2, Send } from "lucide-react";
import { taskActivityHref } from "@/lib/bridge-activity";
import { HudModal, HudStat } from "@/components/bridge/hud";
import { fmtGb, type DispatchStateResponse, type ExecutorRun } from "@/components/bridge/dispatch-station";
import { useBoardState } from "@/hooks/use-board-state";
import { MODEL_NOT_REPORTED, agentRunLookupFromBoard, describeAgentRun, type AgentRunLink, type AgentRunLookup } from "@/lib/agent-run";
import { activeModelName } from "@/lib/active-model";
import { useAvailableModels } from "@/hooks/use-available-models";
import { runModelSummary } from "@/lib/run-model-line";
import type { AvailableModels } from "@/lib/model-control";

export type ExecutorId = string;

const LABELS: Record<ExecutorId, string> = {
  antigravity: "Antigravity",
  codex: "Codex",
  "claude-code": "Claude Code",
  "local-llm": "Local LLM",
  openrouter: "OpenRouter",
};

function fmtWhen(iso?: string) {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function runDuration(run: ExecutorRun) {
  const start = new Date(run.startedAt).getTime();
  const end = run.status === "active" ? Date.now() : new Date(run.updatedAt).getTime();
  const mins = Math.max(0, Math.round((end - start) / 60_000));
  if (mins < 1) return "<1 min";
  if (mins < 60) return `${mins} min`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

const RUN_TONE: Record<ExecutorRun["status"], string> = {
  active: "border-cyan-500/40 bg-cyan-500/5",
  completed: "border-emerald-500/30 bg-emerald-500/5",
  failed: "border-red-500/40 bg-red-500/5",
};

export function ExecutorDetailModal({ executor, onClose }: { executor: ExecutorId; onClose: () => void }) {
  const dispatch = useDispatchState();
  const { state, error: err, refresh } = dispatch;
  useEffect(() => { void refresh(); }, [refresh]);
  const now = Date.now();
  const available = dispatchStateIsFresh(dispatch, now);

  const { projects: boardProjects } = useBoardState();
  const agentLookup = useMemo(() => agentRunLookupFromBoard(boardProjects), [boardProjects]);
  // Display names (and agy's level inside them) for builder and QA run models.
  const { registry } = useAvailableModels();
  const runs = (state?.executors?.runs ?? []).filter((r) => r.executor === executor);
  const activeRuns = runs.filter((r) => r.status === "active");
  const recentRuns = runs.filter((r) => r.status !== "active").slice(0, 6);

  return (
    <HudModal
      title={LABELS[executor] ?? executor}
      subtitle="dispatch telemetry"
      icon={<Send size={15} />}
      accent="cyan"
      onClose={onClose}
    >
      {err || (state && !available) ? (
        <p className="py-6 text-center text-xs text-slate-500">Dispatch telemetry unavailable.</p>
      ) : !state ? (
        <div className="flex items-center justify-center gap-2 py-6 text-xs text-slate-500">
          <Loader2 size={14} className="animate-spin text-cyan-400" /> Pulling telemetry…
        </div>
      ) : executor === "local-llm" ? (
        <LocalLlmDetail state={state} now={now} />
      ) : (
        <div className="space-y-4">
          <section>
            <h4 className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Active runs
            </h4>
            {activeRuns.length === 0 ? (
              <p className="rounded-md border border-dashed border-slate-800 px-3 py-2.5 text-xs text-slate-500">
                Lane is idle — no active run.
              </p>
            ) : (
              <div className="space-y-2">
                {activeRuns.map((r) => (
                  <RunRow key={r.taskId} run={r} agentLookup={agentLookup} registry={registry} />
                ))}
              </div>
            )}
          </section>

          {recentRuns.length > 0 && (
            <section>
              <h4 className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Recent runs
              </h4>
              <div className="space-y-2">
                {recentRuns.map((r) => (
                  <RunRow key={`${r.taskId}-${r.updatedAt}`} run={r} agentLookup={agentLookup} registry={registry} />
                ))}
              </div>
            </section>
          )}

          <Link
            href="/ops"
            className="inline-flex items-center gap-1 text-[11px] text-cyan-400 hover:text-cyan-300"
          >
            open full ops console <ArrowUpRight size={12} />
          </Link>
        </div>
      )}
    </HudModal>
  );
}

export function RunRow({ run, agentLookup, registry = null }: { run: ExecutorRun; agentLookup?: AgentRunLookup; registry?: AvailableModels | null }) {
  // A system agent run is not a board task: it reads as the agent and the purpose its caller declared.
  const agent = run.kind === "agent" ? describeAgentRun(run.agentRun, agentLookup) : null;
  const heading = agent ? `${agent.agent}: ${agent.summary}` : run.title;
  const model = agent ? activeModelName(run.servedModel ?? run.requestedModel ?? run.model) : undefined;
  // Builder and QA runs: the model the CLI reported, else the request marked as such, with where each came from.
  const runModel = agent ? null : runModelSummary(run, registry);
  const subjectLink = (target: AgentRunLink) => target.href
    ? <Link href={target.href} className="text-cyan-300 hover:text-white">{target.kind}: {target.label}</Link>
    : <span className="text-slate-300">{target.kind}: {target.label}</span>;
  return (
    <div className={`rounded-md border px-2.5 py-2 ${RUN_TONE[run.status]}`}>
      <div className="flex items-center justify-between gap-2">
        <span className={`min-w-0 truncate text-xs font-medium ${agent && !agent.declared ? "italic text-amber-300" : "text-slate-200"}`} title={heading}>
          {heading}
        </span>
        <span
          className={`shrink-0 text-[10px] font-semibold uppercase ${
            run.status === "active" ? "text-cyan-300" : run.status === "failed" ? "text-red-300" : "text-emerald-300"
          }`}
        >
          {run.status === "active" ? run.phase : run.status}
        </span>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-slate-500">
        <span className="uppercase">{run.kind}</span>
        {runModel && (
          <span className="text-slate-400" title={runModel.title} data-run-model="">
            {runModel.label === MODEL_NOT_REPORTED ? runModel.label : `model ${runModel.label}`}
          </span>
        )}
        <span>started {fmtWhen(run.startedAt)}</span>
        <span>{runDuration(run)}</span>
        {run.workspace ? <span className="truncate font-mono">{run.workspace}</span> : null}
      </div>
      {agent && (
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px]">
          {agent.subject && subjectLink(agent.subject)}
          {agent.project && subjectLink(agent.project)}
          <span className="text-slate-400">{model ? `model ${model}` : MODEL_NOT_REPORTED}</span>
          {agent.trigger && <span className="text-slate-500">started because {agent.trigger}</span>}
        </div>
      )}
      <Link href={run.kind === "agent" ? "/ops" : taskActivityHref(run.kind === "qa" && !run.taskId.startsWith("qa--") ? `qa--${run.taskId}` : run.taskId)} className="mt-2 inline-flex items-center gap-1 text-[11px] text-cyan-300 hover:text-white">{run.kind === "qa" ? "Open QA verdict and evidence" : run.kind === "agent" ? "Open operations report" : "Open task and full report"}<ArrowUpRight size={12}/></Link>
      {run.summary ? <p className="mt-1 line-clamp-2 text-[11px] text-slate-400">{run.summary}</p> : null}
    </div>
  );
}

/** "3m ago" for the LM Studio last-activity readout. */
function agoShort(iso: string, now: number) {
  const mins = Math.floor((now - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(mins) || mins < 0) return "time unreported";
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function LocalLlmDetail({ state, now }: { state: DispatchStateResponse; now: number }) {
  const worker = state.localLlm?.worker;
  const counts = state.localLlm?.counts;
  const lm = state.lmStudio;
  const memory = state.system?.memory;
  const activity = describeLocalActivity(state.localLlm, lm, now);
  return (
    <div className="space-y-4">
      <section aria-label="Local model activity" className="space-y-2">
        {activity.runs.length > 0 ? activity.runs.map(run => (
          <div key={run.id} className="space-y-1 rounded-md border border-slate-800 bg-slate-900/50 px-3 py-2">
            <h4 className="break-words text-xs font-semibold text-slate-200">{run.summary}</h4>
            <p className="text-[11px] tabular-nums text-slate-400">{run.counts}</p>
            {run.items.length > 0 && (
              <ul aria-label={`Running items for ${run.name}`} className="space-y-1 border-t border-slate-800 pt-1">
                {run.items.map(item => (
                  <li key={item.id} className="break-words text-xs text-cyan-200">{item.description}</li>
                ))}
              </ul>
            )}
          </div>
        )) : <p className="text-xs text-slate-300">{activity.summary}</p>}
        {activity.runs.length > 0 && activity.direct && <p className="text-xs text-cyan-200">{activity.direct}</p>}
      </section>
      <div className="grid grid-cols-4 gap-2">
        <HudStat
          label="worker"
          value={worker?.paused == null ? "—" : worker.paused ? "paused" : "enabled"}
          tone={worker?.paused == null ? "text-slate-500" : worker.paused ? "text-amber-300" : "text-emerald-300"}
        />
        <HudStat label="running" value={counts ? counts.running ?? 0 : "—"} tone="text-cyan-300" />
        <HudStat label="queued" value={counts ? counts.queued ?? 0 : "—"} />
        <HudStat
          label="mem free"
          value={memory?.availBytes != null ? fmtGb(memory.availBytes) : "—"}
          tone={
            (memory?.availPct ?? 100) < 10 ? "text-rose-300" : (memory?.availPct ?? 100) < 25 ? "text-amber-300" : "text-slate-200"
          }
        />
      </div>
      {worker?.paused && worker.pauseReason ? (
        <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
          Paused: {worker.pauseReason}
        </p>
      ) : null}
      {lm && (
      <section>
        <div className="mb-1.5 flex items-center justify-between">
          <h4 className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">LM Studio</h4>
          {lm?.lastActivityAt ? (
            <span
              className={`text-[10px] tabular-nums ${activity.direct ? "text-cyan-300" : "text-slate-500"}`}
              title="Last activity reported by the LM Studio server"
            >
              activity {agoShort(lm.lastActivityAt, now)}
            </span>
          ) : null}
        </div>
        {lm.reachable === false ? (
          <p className="rounded-md border border-dashed border-amber-500/30 px-3 py-2.5 text-xs text-amber-300/80">
            LM Studio unreachable — resident-model telemetry unavailable.
          </p>
        ) : lm.models?.length ? (
          <div className="space-y-1">
            {lm.models.map((m, i) => (
              <div
                key={m.id ?? i}
                className="flex items-center gap-2 rounded-md border border-slate-800 bg-slate-900/50 px-2.5 py-1.5 text-[11px]"
              >
                <span className="min-w-0 flex-1 truncate font-mono text-slate-300" title={m.id}>
                  {m.id}
                </span>
                {m.type ? <span className="shrink-0 text-[10px] uppercase text-slate-600">{m.type}</span> : null}
                <span
                  className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] uppercase ${
                    m.state === "loaded"
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                      : "border-slate-700 bg-slate-800/60 text-slate-500"
                  }`}
                >
                  {m.state === "loaded" ? "resident" : m.state || "state unreported"}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="rounded-md border border-dashed border-slate-800 px-3 py-2.5 text-xs text-slate-500">
            {lm.models ? "No models registered in LM Studio." : "Model inventory unavailable."}
          </p>
        )}
        {memory?.availBytes != null && memory.totalBytes != null ? (
          <p className="mt-1.5 text-[10px] tabular-nums text-slate-500">
            Mac Studio memory: {fmtGb(memory.availBytes)} free of {fmtGb(memory.totalBytes)}
            {memory.swapUsedBytes ? ` · swap ${fmtGb(memory.swapUsedBytes)} used` : ""}
          </p>
        ) : null}
      </section>
      )}
      <Link href="/ops" className="inline-flex items-center gap-1 text-[11px] text-cyan-400 hover:text-cyan-300">
        open full ops console <ArrowUpRight size={12} />
      </Link>
    </div>
  );
}
