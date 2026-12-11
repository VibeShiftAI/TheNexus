"use client";

/**
 * Dispatch console for the task screen (/task/[id]).
 *
 * Four pieces in one panel:
 *   - Dispatch bar: worker + model dropdowns (same options as the morning-plan
 *     card, via useExecutorModelOptions) with an immediate Dispatch button that
 *     drives Praxis POST /api/dispatch/task. A Praxis refusal (duplicate run,
 *     terminal status) surfaces with a Force override.
 *   - History: every dispatch attempt with its exact prompt (input), final
 *     output, model, outcome, duration, and CLI session id.
 *   - Council ballots: each Morning Council seat's recorded decision and cue
 *     on this task, with dissent shown and agreement never promoted to
 *     endorsement (./council-ballots.tsx).
 *   - Follow-up composer: on claude-code/codex rows with a saved session id,
 *     "Reply" resumes THAT conversation (claude --resume / codex exec resume);
 *     the exchange lands back in the history as a follow-up row.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CornerDownRight,
  KeyRound,
  ListChecks,
  Loader2,
  MessageSquareText,
  Rocket,
  Send,
  ShieldAlert,
  StopCircle,
  Timer,
  XCircle,
} from "lucide-react";
import {
  canFollowUp,
  dispatchTask,
  getTaskDispatches,
  RESUMABLE_EXECUTORS,
  sendFollowUp,
  type TaskDispatch,
} from "@/lib/dispatches";
import { executorLabel } from "@/lib/cli-lane";
import {
  describeUnknownRuns,
  formatCeiling,
  formatCostUsd,
  formatCoverage,
  formatMs,
  getTaskDispatchInsight,
  killTaskRun,
  type RunInsight,
  type RunVerification,
  type TaskDispatchInsight,
  type UsageRollup,
} from "@/lib/dispatch-insight";
import {
  describeCompletenessCeiling,
  describeTraceGaps,
  formatAuditCompleteness,
  formatTraceCompleteness,
  type TraceQuality,
} from "@/lib/run-trace";
import {
  DEFAULT_EXECUTOR,
  EXECUTOR_OPTIONS,
  useExecutorModelOptions,
  type ExecutorName,
} from "@/hooks/use-executor-models";
import { ModelCatalogNote } from "@/components/model-catalog-note";
import type {
  CredentialExecutorLane,
  CredentialModelBlock,
  CredentialProviderLane,
} from "@/lib/model-control";
import { updateTaskById } from "@/lib/nexus";
import { resolveUsageSource, USAGE_SOURCE_DETAIL, USAGE_SOURCE_TAG } from "@/lib/usage-source";
import { CouncilBallots } from "./council-ballots";
import { normalizeMarkdown } from "@/lib/normalizeMarkdown";

const POLL_ACTIVE_MS = 6_000;
const POLL_IDLE_MS = 20_000;

function formatWhen(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function formatDuration(startIso: string, endIso: string | null): string {
  const start = new Date(startIso).getTime();
  const end = endIso ? new Date(endIso).getTime() : Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return "";
  const secs = Math.round((end - start) / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ${secs % 60}s`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

const OUTCOME_STYLES: Record<string, string> = {
  running: "border-cyan-500/40 bg-cyan-500/10 text-cyan-300",
  success: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  failure: "border-rose-500/40 bg-rose-500/10 text-rose-300",
  timeout: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  needs_input: "border-purple-500/40 bg-purple-500/10 text-purple-300",
  cancelled: "border-slate-600 bg-slate-800/60 text-slate-400",
};

function OutcomeChip({ outcome }: { outcome: string }) {
  const style = OUTCOME_STYLES[outcome] || OUTCOME_STYLES.cancelled;
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${style}`}>
      {outcome === "running" && <Loader2 size={11} className="animate-spin" />}
      {outcome.replace(/_/g, " ")}
    </span>
  );
}

// Verification verdicts come off Praxis's run-events spine (verified /
// uncertain / partial / unverified) — an unverified completion must never
// read green, so only "verified" gets the emerald treatment.
const VERDICT_STYLES: Record<string, string> = {
  verified: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  uncertain: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  partial: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  unverified: "border-rose-500/40 bg-rose-500/10 text-rose-300",
};

/**
 * Task-level audit-trace completeness: the control-effectiveness measure from
 * the run-trace contract (docs/contracts/run-trace.md).
 *
 * Shown with its denominator and with the ceiling that the fleet's own
 * instrumentation gaps impose. Without that second sentence a reader takes
 * 75% as a fault in this task's runs, when it is the two fields nothing in
 * the fleet records at all.
 */
function TraceCompletenessChip({ quality }: { quality: TraceQuality | null | undefined }) {
  const audit = quality?.controlEffectiveness?.auditTraceCompleteness;
  if (!audit) return null;
  const ceiling = describeCompletenessCeiling(quality);
  const scored = audit.scoredRuns > 0 && audit.mean != null;
  return (
    <span
      className="inline-flex items-center gap-1.5"
      title={[
        formatAuditCompleteness(quality),
        ceiling,
        "Every run is reported against a fixed eight-field list (run ID, agent or workflow version, model calls, tool calls, retries, approvals, errors, final outcome). A field is either observed or unknown with a reason; nothing defaults to zero.",
      ].filter(Boolean).join(" ")}
    >
      <ListChecks size={12} className="text-slate-500" />
      Trace{" "}
      {scored ? (
        <span className="font-semibold text-slate-200">{Math.round(audit.mean! * 100)}% complete</span>
      ) : (
        <span className="font-semibold text-slate-400">unscored</span>
      )}
      {scored && (
        <span className="text-slate-500">
          · {audit.scoredRuns} finished run{audit.scoredRuns === 1 ? "" : "s"}
        </span>
      )}
    </span>
  );
}

function VerdictChip({ verification }: { verification: RunVerification }) {
  const style = VERDICT_STYLES[verification.verdict] || VERDICT_STYLES.unverified;
  const qa = verification.qa?.outcome === "pass"
    ? ` · QA pass${verification.qa.reviewer ? ` (${verification.qa.reviewer})` : ""}`
    : verification.qa?.outcome && verification.qa.outcome !== "none"
      ? ` · QA ${verification.qa.outcome}`
      : "";
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${style}`}
      title={verification.basis.join("\n")}
    >
      {verification.verdict}
      {qa}
    </span>
  );
}

/**
 * Aggregate run cost for the task, never shown without its coverage.
 *
 * A total summed over partial telemetry reads as the whole bill. When runs are
 * missing a usage record the aggregate silently under-reports, and the gap can
 * be big enough to reverse the ordering it is used to justify — the failure
 * arXiv:2609.11987 §5.1 documents, where 58 unrecorded runs left a billed cost
 * ordering unresolved. So the coverage sits beside the number, and a total
 * over zero priced runs is "unavailable", not "$0".
 */
function UsageRollupChip({ rollup }: { rollup: UsageRollup }) {
  if (!rollup || rollup.totalRuns === 0) return null;
  const complete = rollup.unknownRuns === 0;
  const unknownDetail = describeUnknownRuns(rollup);
  return (
    <span
      className="inline-flex items-center gap-1.5"
      title={
        rollup.estimatedUsd == null
          ? `No run on this task could be priced, so its cost is unavailable, not $0. ${unknownDetail}`
          : `ESTIMATE over ${formatCoverage(rollup)} — a cache-aware blended notional rate, not a bill.${
              complete ? "" : ` Excluded from this total: ${unknownDetail}.`
            }`
      }
    >
      Run cost{" "}
      {rollup.estimatedUsd == null ? (
        <span className="font-semibold text-slate-400">unavailable</span>
      ) : (
        <span className="font-semibold text-slate-200">{formatCostUsd(rollup.estimatedUsd)} est</span>
      )}
      <span className={complete ? "text-slate-500" : "text-amber-400/90"}>· {formatCoverage(rollup)}</span>
    </span>
  );
}

/**
 * Compact containment line for the whole console: the enforced wall-clock
 * ceiling (flagged when it's the assumed default rather than a task
 * override), the day-schedule estimate, and the accepted verdict of the
 * latest verified run.
 */
function GovernanceStrip({ insight }: { insight: TaskDispatchInsight }) {
  const ceilingLabel = insight.ceiling.source === "praxis_run_record"
    ? `${formatCeiling(insight.ceiling)} (live run record)`
    : `${formatCeiling(insight.ceiling)} (assumed default)`;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-[11px] text-slate-400">
      <span
        className="inline-flex items-center gap-1.5"
        title="The wall-clock ceiling governing the LIVE run (each row shows its own). 'Live run record' is the actual timeout Praxis's enforcer is using for the in-flight run, or 'no deadline' when the run has none (Praxis's default since 2026-11-13); 'assumed default' is the 3h fallback; historical runs' true ceilings and any PRAXIS_EXECUTOR_TIMEOUT_MS env override on Praxis are invisible here."
      >
        <Timer size={12} className="text-slate-500" />
        Ceiling <span className="font-semibold text-slate-200">{ceilingLabel}</span>
      </span>
      {insight.scheduleEstimateMinutes != null && (
        <span title="The day schedule's forecast for this task — an estimate, not an enforced limit.">
          Schedule estimate <span className="font-semibold text-slate-200">{insight.scheduleEstimateMinutes}m</span>
        </span>
      )}
      <UsageRollupChip rollup={insight.usageRollup} />
      <TraceCompletenessChip quality={insight.traceQuality} />
      {insight.latestVerification ? (
        <span className="inline-flex items-center gap-1.5">
          Accepted outcome <VerdictChip verification={insight.latestVerification} />
        </span>
      ) : (
        <span
          className="text-slate-500"
          title={insight.spineAvailable
            ? "No verification record on the run-events spine yet — completions without one are unverified, not quietly green."
            : "Praxis's run-events spine is unreadable from here, so verdicts can't be shown."}
        >
          {insight.spineAvailable ? "No verification verdict yet" : "Verdicts unavailable (spine unreadable)"}
        </span>
      )}
    </div>
  );
}

/** Confirm-then-kill control for a running dispatch row. */
function KillButton({ taskId, dispatchId, onKilled }: { taskId: string; dispatchId: string; onKilled: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const kill = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!window.confirm(
      "Kill this run?\n\nThe worker's own process group is signalled (SIGTERM, then SIGKILL if needed) using the pid "
      + "from Praxis's run record, verified against the live process table first. The run is marked cancelled only "
      + "after the process is confirmed dead; Praxis then records the run failed and frees the slot. If the run "
      + "can't be safely targeted, nothing is touched and you'll see why.",
    )) return;
    setBusy(true);
    setError(null);
    try {
      await killTaskRun(taskId, dispatchId);
      onKilled();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Kill failed");
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="inline-flex items-center gap-1.5">
      <button
        type="button"
        disabled={busy}
        onClick={kill}
        title="Kill the worker's process group (pid from Praxis's run record, identity-verified) — marked cancelled only after the process is confirmed dead"
        className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 text-[11px] font-semibold text-rose-300 transition-colors hover:bg-rose-500/20 disabled:opacity-50"
      >
        {busy ? <Loader2 size={11} className="animate-spin" /> : <StopCircle size={11} />}
        Kill
      </button>
      {error && <span className="text-[10px] text-rose-300">{error}</span>}
    </span>
  );
}

/** Shared prose styling for markdown output blocks. */
function OutputMarkdown({ content }: { content: string }) {
  return (
    <div
      className="prose prose-invert prose-sm max-w-none
        prose-p:text-slate-300 prose-p:leading-relaxed prose-p:my-1
        prose-strong:text-white prose-li:text-slate-300 prose-li:my-0.5
        prose-code:text-cyan-300 prose-code:bg-slate-800 prose-code:px-1.5 prose-code:py-0.5 prose-code:rounded prose-code:text-xs
        prose-headings:text-slate-100 prose-h3:text-sm prose-h2:text-base
        prose-pre:bg-slate-950 prose-pre:border prose-pre:border-slate-800
        prose-hr:border-slate-700"
    >
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{normalizeMarkdown(content)}</ReactMarkdown>
    </div>
  );
}

// ── Key-aware routing ─────────────────────────────────────────────────────
// A route whose credential is provably spent (usage limit, no credit, rejected
// key) is excluded HERE, in the picker, instead of being discovered as a 402
// after the run has already taken the CLI slot. The same check runs server-side
// on the dispatch relay, so this is a real gate rather than a decoration.

interface RouteBlock {
  code: string;
  reason: string;
  /** ISO time the provider says the window reopens, when it advertised one. */
  until: string | null;
}

/** The block that applies to the current Worker + Model selection, if any. */
function activeRouteBlock(
  credential: CredentialExecutorLane | null,
  modelBlock: CredentialModelBlock | null,
): RouteBlock | null {
  if (credential?.status === "blocked") {
    return {
      code: credential.code || "unavailable",
      reason: credential.reason || `${credential.credential} is unavailable`,
      until: credential.until,
    };
  }
  if (modelBlock) return { code: modelBlock.code, reason: modelBlock.reason, until: modelBlock.until };
  return null;
}

const ROUTE_BLOCK_LABELS: Record<string, string> = {
  missing_key: "no provider key",
  usage_limit: "usage limit",
  no_credit: "no credit",
  unauthorized: "credential rejected",
};

/** Provider identity for pinned registry models before the async roster loads. */
const PINNED_MODEL_PROVIDERS: Partial<Record<ExecutorName, string>> = {
  "claude-code": "anthropic",
  codex: "openai",
};

/**
 * Which provider API keys are present. These gate the per-token routes only —
 * the three CLI workers spend a subscription, so a missing key here is not a
 * reason they can't run, and the strip says so rather than implying an outage.
 */
function ProviderKeyStrip({ providers }: { providers: CredentialProviderLane[] }) {
  if (!providers.length) return null;
  return (
    <div
      className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-500"
      title="Provider API keys present in the Nexus API environment. Per-token routes need these; the CLI workers above authenticate with a subscription instead."
    >
      <span className="inline-flex items-center gap-1 text-slate-600">
        <KeyRound size={10} /> Provider keys
      </span>
      {providers.map((p) => (
        <span
          key={p.provider}
          title={p.reason || `${p.keyVar} present`}
          className={p.status === "ok" ? "text-emerald-300/70" : "text-slate-600 line-through"}
        >
          {p.provider}
        </span>
      ))}
    </div>
  );
}

/** Short suffix for a dropdown label, e.g. "Opus 5 — usage limit". */
function blockSuffix(block: { code: string } | null): string {
  if (!block) return "";
  return ` — ${ROUTE_BLOCK_LABELS[block.code] || "unavailable"}`;
}

/** Full-width explanation of why the selected route can't spend a credential. */
function RouteBlockNotice({ block, onForce, busy }: { block: RouteBlock; onForce: () => void; busy: boolean }) {
  return (
    <div className="mt-3 flex items-start gap-2 rounded-md border border-rose-500/40 bg-rose-500/10 p-2.5 text-xs text-rose-200">
      <KeyRound size={14} className="mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">Route excluded — {ROUTE_BLOCK_LABELS[block.code] || "credential unavailable"}</p>
        <p className="mt-0.5 text-rose-200/80">{block.reason}</p>
        {block.until && (
          <p className="mt-0.5 text-rose-200/60">Expected back {formatWhen(block.until)}.</p>
        )}
        <p className="mt-0.5 text-rose-200/60">
          {block.code === "missing_key"
            ? "Read from the Nexus API environment — add that provider key or pick a subscription route."
            : "Read from this worker's own dispatch history — pick another worker or model rather than spending a run to rediscover it."}
        </p>
      </div>
      <button
        type="button"
        disabled={busy}
        onClick={onForce}
        title="Dispatch anyway — the credential may have recovered without a run to prove it"
        className="shrink-0 rounded border border-rose-400/50 px-2 py-1 font-semibold text-rose-200 transition-colors hover:bg-rose-400/10 disabled:opacity-50"
      >
        Dispatch anyway
      </button>
    </div>
  );
}

// ── Dispatch bar ──────────────────────────────────────────────────────────

type SaveState = "idle" | "saving" | "saved" | "error";

/** Tiny inline indicator for the dispatch-defaults auto-save. */
function SaveStatus({ state }: { state: SaveState }) {
  if (state === "idle") return null;
  const map: Record<Exclude<SaveState, "idle">, { icon: ReactNode; text: string; cls: string }> = {
    saving: { icon: <Loader2 size={12} className="animate-spin" />, text: "Saving…", cls: "text-slate-400" },
    saved: { icon: <CheckCircle2 size={12} />, text: "Saved", cls: "text-emerald-300" },
    error: { icon: <AlertTriangle size={12} />, text: "Save failed", cls: "text-rose-300" },
  };
  const { icon, text, cls } = map[state];
  return (
    <span
      className={`flex items-center gap-1.5 text-xs ${cls}`}
      title="Worker, Model, and instructions save to this task automatically"
    >
      {icon}
      {text}
    </span>
  );
}

function DispatchBar({
  taskId,
  defaultExecutor,
  defaultModel,
  defaultInstructions,
  onDispatched,
}: {
  taskId: string;
  /** Saved Worker for this task (persisted dispatch default). */
  defaultExecutor?: string | null;
  /** Saved Model id ("" = executor default). */
  defaultModel?: string | null;
  /** Saved standing instructions that ride every dispatch. */
  defaultInstructions?: string | null;
  onDispatched: () => void;
}) {
  const { optionsFor, credentialFor, refreshCredentials } = useExecutorModelOptions();

  // Initial values come straight from the task's saved dispatch defaults. The
  // task is already loaded before this bar mounts, so there's no empty flash.
  const initialExecutor: ExecutorName = EXECUTOR_OPTIONS.includes(defaultExecutor as ExecutorName)
    ? (defaultExecutor as ExecutorName)
    : DEFAULT_EXECUTOR;
  const initialModel = defaultModel ?? "";
  const initialInstructions = defaultInstructions ?? "";

  const [executor, setExecutor] = useState<ExecutorName>(initialExecutor);
  const [model, setModel] = useState(initialModel);
  const [instructions, setInstructions] = useState(initialInstructions);
  const [showInstructions, setShowInstructions] = useState(Boolean(initialInstructions));
  // Progressive disclosure: keep the worker/model dropdowns hidden while this
  // task rides the managed default (Claude Code + CLI default model). A task
  // carrying a custom executor or a pinned model opens expanded so the operator
  // sees what's configured without hunting for it.
  const [showAdvanced, setShowAdvanced] = useState(
    !(initialExecutor === DEFAULT_EXECUTOR && !initialModel),
  );
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tone: "ok" | "refused" | "error"; text: string } | null>(null);

  const { options, fallback, spendNote, credential, fallbackBlocked, keyLane, listMissing } = optionsFor(executor);
  const olderOptions = options.filter((o) => o.older);
  // Human-readable model for the collapsed summary — the pinned model's label,
  // or the executor default when nothing is pinned.
  const selectedOption = model ? options.find((o) => o.id === model) : undefined;
  const selectedProvider = model
    ? selectedOption?.provider ?? PINNED_MODEL_PROVIDERS[executor]
    : undefined;
  const modelLabel = model
    ? selectedOption?.label ?? model
    : `default (${fallback || "CLI default"})`;
  // Key-aware routing verdict for exactly what is selected right now. An
  // unpinned model rides the executor default, so that default's own cooldown
  // is what applies.
  const selectedModelBlock = model
    ? selectedOption?.blocked ?? null
    : fallbackBlocked;
  const routeBlock = activeRouteBlock(credential, selectedModelBlock);

  // ── Auto-save of the saved dispatch defaults ────────────────────────────
  // Saving is action-driven — the onChange handlers call scheduleSave(), it is
  // never triggered by a state-watching effect — so programmatic hydration can
  // never be mistaken for a user edit. savedSnapshotRef holds the last-persisted
  // [executor, model, instructions]; hydratedTaskRef guards re-hydration so the
  // parent's 20s task poll can't clobber an in-flight edit.
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const hydratedTaskRef = useRef(taskId);
  const savedSnapshotRef = useRef(JSON.stringify([initialExecutor, initialModel, initialInstructions]));
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestRef = useRef({ executor, model, instructions });
  latestRef.current = { executor, model, instructions };

  const scheduleSave = useCallback(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    setSaveState("saving");
    saveTimerRef.current = setTimeout(() => {
      const { executor: ex, model: md, instructions: ins } = latestRef.current;
      const snapshot = JSON.stringify([ex, md, ins]);
      if (snapshot === savedSnapshotRef.current) {
        setSaveState("idle"); // reverted to the saved value — nothing to write
        return;
      }
      updateTaskById(taskId, {
        default_executor: ex,
        default_model: md || null,
        dispatch_instructions: ins.trim() || null,
      })
        .then(() => {
          savedSnapshotRef.current = snapshot;
          setSaveState("saved");
        })
        .catch(() => setSaveState("error"));
    }, 700);
  }, [taskId]);

  // Re-hydrate only when the bar is reused for a DIFFERENT task (a route change
  // without remount). First mount is already covered by the initial state above.
  useEffect(() => {
    if (hydratedTaskRef.current === taskId) return;
    hydratedTaskRef.current = taskId;
    const nextExecutor: ExecutorName = EXECUTOR_OPTIONS.includes(defaultExecutor as ExecutorName)
      ? (defaultExecutor as ExecutorName)
      : DEFAULT_EXECUTOR;
    const nextModel = defaultModel ?? "";
    const nextInstructions = defaultInstructions ?? "";
    setExecutor(nextExecutor);
    setModel(nextModel);
    setInstructions(nextInstructions);
    setShowInstructions(Boolean(nextInstructions));
    setShowAdvanced(!(nextExecutor === DEFAULT_EXECUTOR && !nextModel));
    savedSnapshotRef.current = JSON.stringify([nextExecutor, nextModel, nextInstructions]);
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    setSaveState("idle");
  }, [taskId, defaultExecutor, defaultModel, defaultInstructions]);

  // Flush a pending edit on unmount / task switch so a just-typed instruction or
  // a last-second Worker/Model change isn't lost before the debounce fires.
  useEffect(() => {
    const currentTaskId = taskId;
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      const { executor: ex, model: md, instructions: ins } = latestRef.current;
      const snapshot = JSON.stringify([ex, md, ins]);
      if (snapshot !== savedSnapshotRef.current) {
        void updateTaskById(currentTaskId, {
          default_executor: ex,
          default_model: md || null,
          dispatch_instructions: ins.trim() || null,
        }).catch(() => {});
      }
    };
  }, [taskId]);

  const submit = useCallback(
    async (force: boolean) => {
      setBusy(true);
      setResult(null);
      try {
        const res = await dispatchTask({
          taskId,
          executor,
          model: model || undefined,
          provider: selectedProvider,
          instructions: instructions.trim() || undefined,
          force,
          // This button is only ever pressed by a person, so the dispatch is
          // operator-initiated and clears Praxis's autonomy pause gate. Without
          // it, hand-dispatching one task from the board was refused whenever
          // no day schedule was installed — which made "autonomy paused" mean
          // "the board is dead", the exact reading that gate was written to
          // avoid ("pausing autonomy is not the same as taking the controls
          // away", antigravity-tools.ts).
          operator: true,
        });
        if (res.refused) {
          setResult({ tone: "refused", text: res.reply });
        } else {
          setResult({ tone: "ok", text: res.reply });
          // Instructions are a saved standing default now — keep them so they
          // ride the next dispatch too, rather than clearing after each run.
          onDispatched();
        }
      } catch (err) {
        setResult({ tone: "error", text: err instanceof Error ? err.message : "Dispatch failed" });
      } finally {
        setBusy(false);
        // A dispatch is the one moment that can prove or disprove a credential
        // — re-read the routing state instead of waiting out the poll.
        refreshCredentials();
      }
    },
    [taskId, executor, model, selectedProvider, instructions, onDispatched, refreshCredentials],
  );

  return (
    <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-3">
      <div className="flex flex-wrap items-end gap-3">
        {showAdvanced ? (
          <>
            <label className="flex flex-col gap-1 text-xs text-slate-400">
              Worker
              <select
                value={executor}
                disabled={busy}
                onChange={(e) => {
                  setExecutor(e.target.value as ExecutorName);
                  // A chosen model is executor-specific — clear it so the dispatch
                  // rides the new executor's default (same rule as the morning plan).
                  setModel("");
                  scheduleSave();
                }}
                className="h-9 rounded-md border border-slate-700 bg-slate-950 px-2 text-sm text-slate-100 outline-none focus:border-cyan-500/60"
              >
                {EXECUTOR_OPTIONS.map((opt) => {
                  const lane = credentialFor(opt);
                  const laneBlocked = lane?.status === "blocked" ? { code: lane.code || "unavailable" } : null;
                  return (
                    <option key={opt} value={opt} title={lane?.reason || undefined}>
                      {opt}{blockSuffix(laneBlocked)}
                    </option>
                  );
                })}
              </select>
            </label>

            <label className="flex min-w-52 flex-col gap-1 text-xs text-slate-400">
              Model
              <select
                value={model}
                disabled={busy}
                onChange={(e) => {
                  setModel(e.target.value);
                  scheduleSave();
                }}
                title={`${executor} model for this dispatch (${spendNote})`}
                className="h-9 rounded-md border border-slate-700 bg-slate-950 px-2 text-sm text-purple-200 outline-none focus:border-purple-500/60"
              >
                <option value="" title={fallbackBlocked?.reason || undefined}>
                  default ({fallback || "CLI default"}){blockSuffix(fallbackBlocked)}
                </option>
                {options.filter((m) => !m.older).map((m) => (
                  <option key={m.id} value={m.id} title={m.blocked?.reason || undefined}>
                    {m.label}{blockSuffix(m.blocked ?? null)}
                  </option>
                ))}
                {olderOptions.length > 0 && (
                  <optgroup label="Older models">
                    {olderOptions.map((m) => (
                      <option key={m.id} value={m.id} title={m.blocked?.reason || undefined}>
                        {m.label}{blockSuffix(m.blocked ?? null)}
                      </option>
                    ))}
                  </optgroup>
                )}
                {/* Keep the task's saved model selectable even if the registry no longer offers it */}
                {model && !selectedOption && <option value={model}>{model}</option>}
                {listMissing && (
                  <option disabled value="__model-list-missing">
                    No model list: see the note below
                  </option>
                )}
              </select>
            </label>
            {/* Stale or missing CLI model list: what is wrong and the next step, on its own line under the bar. */}
            <ModelCatalogNote status={optionsFor(executor).catalog} className="order-last basis-full" />

            <button
              type="button"
              disabled={busy}
              onClick={() => {
                // Collapse back to the managed default: reset the worker/model to
                // the opinionated default so "hide" actually returns to default.
                setExecutor(DEFAULT_EXECUTOR);
                setModel("");
                setShowAdvanced(false);
                scheduleSave();
              }}
              title="Return to the managed default (Claude Code · CLI default model)"
              className="h-9 self-end rounded-md border border-slate-700 bg-slate-950 px-3 text-sm text-slate-400 transition-colors hover:border-slate-600 hover:text-slate-200 disabled:opacity-50"
            >
              Use default
            </button>
          </>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => setShowAdvanced(true)}
            title="Choose a different worker or model for this dispatch"
            className="group flex h-9 items-center gap-2 rounded-md border border-slate-800 bg-slate-950/60 px-3 text-xs text-slate-400 transition-colors hover:border-cyan-500/40 hover:text-slate-200 disabled:opacity-50"
          >
            <span className="text-slate-500">Worker</span>
            <span className="font-semibold text-slate-200">{executor}</span>
            <span className="text-slate-700">·</span>
            <span className="text-slate-500">Model</span>
            <span className="font-semibold text-purple-200">{modelLabel}</span>
            {/* Progressive disclosure must not hide a dead route: the collapsed
                summary flags the block even though the pickers are stowed. */}
            {routeBlock && (
              <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">
                <KeyRound size={10} /> {ROUTE_BLOCK_LABELS[routeBlock.code] || "unavailable"}
              </span>
            )}
            <ChevronRight size={13} className="text-slate-600 transition-transform group-hover:translate-x-0.5" />
            <span className="text-cyan-300/80">Change</span>
          </button>
        )}

        <button
          type="button"
          disabled={busy}
          onClick={() => setShowInstructions((v) => !v)}
          className="h-9 self-end rounded-md border border-slate-700 bg-slate-950 px-3 text-sm text-slate-300 transition-colors hover:border-cyan-500/40 hover:text-cyan-200 disabled:opacity-50"
        >
          {showInstructions ? "Hide instructions" : "Add instructions"}
        </button>

        <div className="ml-auto flex items-center gap-3">
          <SaveStatus state={saveState} />
          <button
            type="button"
            disabled={busy || Boolean(routeBlock)}
            onClick={() => submit(false)}
            title={routeBlock
              ? `${routeBlock.reason} — pick another worker or model, or use "Dispatch anyway"`
              : undefined}
            className="flex h-9 items-center gap-2 rounded-md bg-gradient-to-r from-cyan-600 to-blue-600 px-4 text-sm font-semibold text-white shadow-lg shadow-cyan-900/30 transition-colors hover:from-cyan-500 hover:to-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Rocket size={15} />}
            Dispatch
          </button>
        </div>
      </div>

      {routeBlock && <RouteBlockNotice block={routeBlock} busy={busy} onForce={() => submit(true)} />}

      {showAdvanced && keyLane && <ProviderKeyStrip providers={[keyLane]} />}

      {showInstructions && (
        <textarea
          value={instructions}
          disabled={busy}
          onChange={(e) => {
            setInstructions(e.target.value);
            scheduleSave();
          }}
          placeholder="Standing instructions for this task — saved automatically and sent with every dispatch (the task description always rides along too)"
          className="mt-3 min-h-20 w-full resize-y rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-600 focus:border-cyan-500/60"
        />
      )}

      {result && (
        <div
          className={`mt-3 flex items-start gap-2 rounded-md border p-2.5 text-xs ${
            result.tone === "ok"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
              : result.tone === "refused"
                ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                : "border-rose-500/40 bg-rose-500/10 text-rose-200"
          }`}
        >
          {result.tone === "ok" ? (
            <CheckCircle2 size={14} className="mt-0.5 shrink-0" />
          ) : result.tone === "refused" ? (
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          ) : (
            <XCircle size={14} className="mt-0.5 shrink-0" />
          )}
          <div className="min-w-0 flex-1 whitespace-pre-wrap">{result.text}</div>
          {result.tone === "refused" && (
            <button
              type="button"
              disabled={busy}
              onClick={() => submit(true)}
              className="shrink-0 rounded border border-amber-400/50 px-2 py-1 font-semibold text-amber-200 transition-colors hover:bg-amber-400/10"
              title="Bypass the guard (duplicate run / terminal status) and dispatch anyway"
            >
              Force dispatch
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ── Follow-up composer ────────────────────────────────────────────────────

function FollowUpComposer({
  taskId,
  projectId,
  dispatch,
  onSent,
}: {
  taskId: string;
  projectId: string | null;
  dispatch: TaskDispatch;
  onSent: () => void;
}) {
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!prompt.trim() || !dispatch.session_id || !dispatch.workspace) return;
    setBusy(true);
    setError(null);
    try {
      await sendFollowUp({
        taskId,
        projectId,
        executor: dispatch.executor,
        sessionId: dispatch.session_id,
        prompt: prompt.trim(),
        workspace: dispatch.workspace,
        model: dispatch.model,
        parentDispatchId: dispatch.id,
      });
      setPrompt("");
      onSent();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Follow-up failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-3 rounded-md border border-slate-700/60 bg-slate-950/60 p-2.5">
      <div className="mb-1.5 flex items-center gap-1.5 text-[11px] text-slate-400">
        <MessageSquareText size={12} />
        Reply to this {dispatch.executor} session — same conversation, full context of the run.
      </div>
      <textarea
        value={prompt}
        disabled={busy}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") void submit();
        }}
        placeholder="Ask a question about this run, or give it more work… (⌘↵ to send)"
        className="min-h-16 w-full resize-y rounded border border-slate-700 bg-slate-950 px-2.5 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-600 focus:border-cyan-500/60"
      />
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="truncate text-[10px] text-slate-600">
          session {dispatch.session_id?.slice(0, 8)}… · {dispatch.workspace}
        </span>
        <button
          type="button"
          disabled={busy || !prompt.trim()}
          onClick={() => void submit()}
          className="flex items-center gap-1.5 rounded-md border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-semibold text-cyan-200 transition-colors hover:bg-cyan-500/20 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
          Send follow-up
        </button>
      </div>
      {error && (
        <p className="mt-2 flex items-center gap-1 text-[11px] text-rose-300">
          <AlertTriangle size={12} /> {error}
        </p>
      )}
    </div>
  );
}

// ── History row ───────────────────────────────────────────────────────────

function DispatchRow({
  taskId,
  projectId,
  dispatch,
  insight,
  defaultOpen,
  highlight = false,
  onRefresh,
}: {
  taskId: string;
  projectId: string | null;
  dispatch: TaskDispatch;
  /** Per-run ceiling/cost/verdict/guardrail insight, when loaded. */
  insight?: RunInsight;
  defaultOpen: boolean;
  /** True when this row is the deep-link target (e.g. from the activity feed). */
  highlight?: boolean;
  onRefresh: () => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const isFollowUp = dispatch.kind === "follow_up";
  const tokenSource = resolveUsageSource(dispatch.tokens, dispatch.tokens_source, dispatch.tokens_estimated);
  const duration = formatDuration(dispatch.started_at, dispatch.completed_at);
  const articleRef = useRef<HTMLElement>(null);

  // Scroll the deep-linked run into view once, so arriving from the activity
  // feed lands directly on that activity's logs rather than the top of the list.
  useEffect(() => {
    if (highlight && articleRef.current) {
      setOpen(true);
      articleRef.current.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [highlight]);

  return (
    <article
      id={`dispatch-${dispatch.id}`}
      ref={articleRef}
      className={`rounded-lg border bg-slate-900/50 ${
        highlight
          ? "border-cyan-500/60 ring-1 ring-cyan-500/30"
          : dispatch.outcome === "running"
            ? "border-cyan-500/40"
            : "border-slate-800"
      } ${isFollowUp ? "ml-5" : ""}`}
    >
      {/* div-with-button-role rather than <button>: the row hosts its own
          interactive chips (Kill), and buttons can't nest. */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setOpen((v) => !v);
          }
        }}
        className="flex w-full cursor-pointer flex-wrap items-center gap-2 px-3 py-2.5 text-left"
        aria-expanded={open}
      >
        {open ? (
          <ChevronDown size={14} className="shrink-0 text-slate-500" />
        ) : (
          <ChevronRight size={14} className="shrink-0 text-slate-500" />
        )}
        {isFollowUp && (
          <span className="inline-flex items-center gap-1 rounded-full border border-slate-600 bg-slate-800/60 px-2 py-0.5 text-[11px] text-slate-300">
            <CornerDownRight size={11} /> follow-up
          </span>
        )}
        <span className="text-sm font-semibold text-slate-100">{dispatch.executor}</span>
        {dispatch.model ? (
          <span
            className="rounded border border-purple-500/30 bg-purple-500/10 px-1.5 py-0.5 text-[11px] text-purple-200"
            title={`${executorLabel(dispatch.executor) ?? "The worker"} ran ${dispatch.model}`}
          >
            {dispatch.model}
          </span>
        ) : (
          /* No model on the record is said, not hidden: a missing chip reads as
             "nothing to know", and the transcript may still name the model. */
          <span
            className="rounded border border-slate-600/50 bg-slate-700/20 px-1.5 py-0.5 text-[11px] text-slate-400"
            title={`Praxis recorded no model for this ${executorLabel(dispatch.executor) ?? "worker"} run. Open the run and read its transcript for the model the CLI reported.`}
          >
            model not recorded
          </span>
        )}
        {typeof dispatch.tokens === "number" && tokenSource !== "unavailable" ? (
          <span
            className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 text-[11px] tabular-nums text-cyan-200"
            title={`${tokenSource === "estimated" ? "~" : ""}${dispatch.tokens.toLocaleString()} tokens: ${USAGE_SOURCE_DETAIL[tokenSource]}`}
          >
            {tokenSource === "estimated" ? "~" : ""}
            {dispatch.tokens.toLocaleString()} tok
            <span className="ml-1 text-cyan-400/70">{USAGE_SOURCE_TAG[tokenSource]}</span>
          </span>
        ) : (
          /* A run with no usage record is reported as unavailable, never omitted:
             a missing chip reads as "no spend", which is a different claim. */
          <span
            className="rounded border border-slate-600/50 bg-slate-700/20 px-1.5 py-0.5 text-[11px] text-slate-400"
            title="This run left no usage record, so its token count is unavailable, not zero."
          >
            tokens unavailable
          </span>
        )}
        {insight?.cost ? (
          <span
            className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[11px] tabular-nums text-emerald-200"
            title="ESTIMATE, not a bill — the API-equivalent value of the run at a cache-aware blended notional rate over the total token count (subscription runs don't bill per token; the input/output/cache split isn't recorded per run)"
          >
            {formatCostUsd(insight.cost.usd)} est
          </span>
        ) : insight ? (
          <span
            className="rounded border border-slate-600/50 bg-slate-700/20 px-1.5 py-0.5 text-[11px] text-slate-400"
            title={insight.usageUnknown?.detail
              ?? "No cost figure is available for this run."}
          >
            cost unavailable
          </span>
        ) : null}
        <OutcomeChip outcome={dispatch.outcome} />
        {insight?.overdue && (
          <span
            className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 text-[11px] font-semibold text-rose-300"
            title={`Elapsed ${insight.elapsedMs != null ? formatMs(insight.elapsedMs) : "?"} exceeds this run's ${formatCeiling(insight.ceiling)} ceiling. Praxis's timeout enforcer should be reaping it; if this persists, the run is a ghost.`}
          >
            <Timer size={11} /> over ceiling
          </span>
        )}
        {insight?.verification && <VerdictChip verification={insight.verification} />}
        {insight?.guardrails && insight.guardrails.length > 0 && (
          <span
            className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold text-amber-300"
            title={insight.guardrails.map((g) => `${g.label}: ${g.detail || ""}`).join("\n")}
          >
            <ShieldAlert size={11} /> {insight.guardrails.length}
          </span>
        )}
        {insight?.runTrace && (
          <span
            className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-800/60 px-2 py-0.5 text-[11px] font-semibold text-slate-400 tabular-nums"
            title={[formatTraceCompleteness(insight.runTrace), describeTraceGaps(insight.runTrace)]
              .filter(Boolean)
              .join(" · ")}
          >
            <ListChecks size={11} />
            {insight.runTrace.completeness.observedFields}/{insight.runTrace.completeness.requiredFields}
          </span>
        )}
        {insight?.canKill && <KillButton taskId={taskId} dispatchId={dispatch.id} onKilled={onRefresh} />}
        <span className="ml-auto flex items-center gap-2 text-[11px] text-slate-500">
          {dispatch.session_id && (
            <span
              className="rounded border border-cyan-500/20 bg-cyan-500/5 px-1.5 py-0.5 font-mono text-cyan-300/80"
              title={RESUMABLE_EXECUTORS.has(dispatch.executor)
                ? `CLI session ${dispatch.session_id}: resumable with a follow-up`
                : `${executorLabel(dispatch.executor) ?? "CLI"} session ${dispatch.session_id}. ${noFollowUpText(dispatch.executor)}`}
            >
              ⎔ {dispatch.session_id.slice(0, 8)}
            </span>
          )}
          <span>{formatWhen(dispatch.started_at)}</span>
          {duration && <span>· {duration}</span>}
        </span>
      </div>

      {open && (
        <div className="space-y-3 border-t border-slate-800 px-3 py-3">
          {dispatch.instructions && (
            <div>
              <h4 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Dispatch instructions
              </h4>
              <p className="whitespace-pre-wrap rounded border border-slate-800 bg-slate-950/60 p-2 text-xs text-slate-300">
                {dispatch.instructions}
              </p>
            </div>
          )}

          {dispatch.prompt && (
            <details className="group">
              <summary className="cursor-pointer text-[11px] font-semibold uppercase tracking-wide text-slate-500 transition-colors hover:text-cyan-300">
                {isFollowUp ? "Your message" : "Input — full prompt sent to the worker"}
              </summary>
              <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap rounded border border-slate-800 bg-slate-950/80 p-2.5 text-[11px] leading-4 text-slate-400">
                {dispatch.prompt}
              </pre>
            </details>
          )}

          <div>
            <h4 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              {isFollowUp ? "Reply" : "Output"}
            </h4>
            {dispatch.outcome === "running" ? (
              <p className="flex items-center gap-2 rounded border border-cyan-500/20 bg-cyan-500/5 p-2.5 text-xs text-cyan-200">
                <Loader2 size={13} className="animate-spin" />
                Running — output lands here when the worker finishes.
              </p>
            ) : dispatch.output ? (
              <div className="rounded border border-slate-800 bg-slate-950/60 p-3">
                <OutputMarkdown content={dispatch.output} />
              </div>
            ) : (
              <p className="text-xs italic text-slate-600">No output captured.</p>
            )}
          </div>

          {dispatch.error && (
            <p className="whitespace-pre-wrap rounded border border-rose-500/30 bg-rose-500/10 p-2 text-xs text-rose-200">
              {dispatch.error}
            </p>
          )}

          {insight && insight.guardrails.length > 0 && (
            <div>
              <h4 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Guardrail events
              </h4>
              <ul className="space-y-1">
                {insight.guardrails.map((g, i) => (
                  <li
                    key={`${g.label}-${g.at}-${i}`}
                    className="rounded border border-amber-500/30 bg-amber-500/5 p-2 text-xs text-amber-200"
                  >
                    <span className="font-semibold">{g.label}</span>
                    <span className="text-amber-200/60"> · {g.source}{g.at ? ` · ${formatWhen(g.at)}` : ""}</span>
                    {g.detail && <p className="mt-1 whitespace-pre-wrap text-amber-100/80">{g.detail}</p>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {insight?.verification && (
            <div>
              <h4 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Accepted outcome
              </h4>
              <div className="rounded border border-slate-800 bg-slate-950/60 p-2 text-xs text-slate-300">
                <VerdictChip verification={insight.verification} />
                {insight.verification.basis.length > 0 && (
                  <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-slate-400">
                    {insight.verification.basis.map((b, i) => (
                      <li key={i}>{b}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}

          {insight && (
            <p className="text-[10px] text-slate-600">
              {insight.ceiling.ms == null
                ? dispatch.outcome === "running" && insight.elapsedMs != null
                  ? `Elapsed ${formatMs(insight.elapsedMs)}; this run has no wall-clock deadline`
                  : "This run has no wall-clock deadline"
                : dispatch.outcome === "running" && insight.elapsedMs != null
                  ? `Elapsed ${formatMs(insight.elapsedMs)} of this run's ${formatMs(insight.ceiling.ms)} wall-clock ceiling`
                  : `Ceiling for this run: ${formatMs(insight.ceiling.ms)}`}
              {insight.ceiling.source === "praxis_run_record"
                ? " (from Praxis's live run record)."
                : " (assumed default — this run's actual ceiling was never persisted)."}
            </p>
          )}

          {dispatch.log_path && (
            <p className="truncate text-[10px] text-slate-600" title={dispatch.log_path}>
              Full transcript: {dispatch.log_path}
            </p>
          )}

          {canFollowUp(dispatch) && (
            <FollowUpComposer
              taskId={taskId}
              projectId={projectId}
              dispatch={dispatch}
              onSent={onRefresh}
            />
          )}
          {/* A session id is not a resumable session: Praxis takes follow-ups
              only for Claude Code and Codex runs (RESUMABLE_EXECUTORS here,
              FOLLOW_UP_EXECUTORS in Praxis src/executors/follow-up.ts), so say
              so and say what works. */}
          {dispatch.session_id && dispatch.outcome !== "running" && !RESUMABLE_EXECUTORS.has(dispatch.executor) && (
            <p className="rounded border border-slate-700 bg-slate-950/60 p-2 text-xs text-slate-400" data-follow-up-unavailable="">
              {noFollowUpText(dispatch.executor)}
            </p>
          )}
        </div>
      )}
    </article>
  );
}

/** Why a run with a session id offers no reply box, and the step that does continue the work. */
function noFollowUpText(executor: string): string {
  const name = executorLabel(executor) ?? executor;
  return `A follow-up reply is not available for ${name} runs: Praxis takes follow-up replies only for Claude Code and Codex runs. To continue this work, dispatch the task again from the bar above.`;
}

// ── Console (panel + history) ─────────────────────────────────────────────

export function TaskDispatchConsole({
  taskId,
  projectId,
  defaultExecutor,
  defaultModel,
  defaultInstructions,
}: {
  taskId: string;
  projectId: string | null;
  /** Saved dispatch defaults for this task — hydrate + auto-save the bar. */
  defaultExecutor?: string | null;
  defaultModel?: string | null;
  defaultInstructions?: string | null;
}) {
  const [dispatches, setDispatches] = useState<TaskDispatch[]>([]);
  const [insight, setInsight] = useState<TaskDispatchInsight | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Deep-link target from the activity feed: /task/[id]#dispatch-<id>. Open and
  // highlight that specific run so drilling down from a feed row lands on it.
  const [highlightId, setHighlightId] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const readHash = () => {
      const match = window.location.hash.match(/^#dispatch-(.+)$/);
      try { setHighlightId(match ? decodeURIComponent(match[1]) : null); }
      catch { setHighlightId(null); }
    };
    readHash();
    window.addEventListener("hashchange", readHash);
    return () => window.removeEventListener("hashchange", readHash);
  }, []);

  const anyRunning = useMemo(
    () => dispatches.some((d) => d.outcome === "running"),
    [dispatches],
  );

  const load = useCallback(async () => {
    // Resolve the hash before fetching so a page-only response cannot race
    // and overwrite the response that contains the older linked attempt.
    if (highlightId === undefined) return;
    try {
      const rows = await getTaskDispatches(taskId, 50, highlightId);
      setDispatches(rows);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load dispatch history");
    } finally {
      setLoaded(true);
    }
    // Insight rides the same poll but degrades independently — history must
    // never disappear because the eligibility/containment layer is down.
    try {
      setInsight(await getTaskDispatchInsight(taskId));
    } catch {
      setInsight(null);
    }
  }, [taskId, highlightId]);

  // Poll faster while a run is in flight so outputs appear without a refresh.
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => void load(), anyRunning ? POLL_ACTIVE_MS : POLL_IDLE_MS);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [dispatches, anyRunning, load]);

  return (
    <section className="space-y-3">
      <DispatchBar
        taskId={taskId}
        defaultExecutor={defaultExecutor}
        defaultModel={defaultModel}
        defaultInstructions={defaultInstructions}
        onDispatched={() => void load()}
      />

      {error && (
        <p className="flex items-center gap-2 rounded border border-rose-500/30 bg-rose-500/10 p-2 text-xs text-rose-200">
          <AlertTriangle size={13} /> {error}
        </p>
      )}

      {insight && dispatches.length > 0 && <GovernanceStrip insight={insight} />}
      {/* Not gated on dispatch history: a task is balloted before it ever runs. */}
      {insight && <CouncilBallots council={insight.council} />}

      {!loaded ? (
        <div className="flex items-center justify-center rounded-lg border border-slate-800 p-6 text-cyan-300">
          <Loader2 size={20} className="animate-spin" />
        </div>
      ) : dispatches.length === 0 ? (
        <p className="rounded-lg border border-dashed border-slate-800 p-4 text-center text-sm text-slate-500">
          No dispatch attempts recorded yet — history starts with the next dispatch.
        </p>
      ) : (
        <div className="space-y-2">
          {dispatches.map((d, idx) => (
            <DispatchRow
              key={d.id}
              taskId={taskId}
              projectId={projectId}
              dispatch={d}
              insight={insight?.runs.find((r) => r.dispatchId === d.id)}
              // Open the deep-linked run if present, else the newest attempt.
              defaultOpen={highlightId ? d.id === highlightId : idx === 0}
              highlight={d.id === highlightId}
              onRefresh={() => void load()}
            />
          ))}
        </div>
      )}
    </section>
  );
}
