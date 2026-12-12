"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { operatorFetch } from "@/lib/local-operator-session";

const labels = {
  ready: "Ready for your decision",
  preparing: "Preparing a fresh review",
  deferred: "Deferred until you resume",
  held: "Held",
  failed: "Failed",
  pending: "Pending implementation and QA",
  applied: "Applied, checking live files",
  superseded: "Superseded by a later edit",
  verified: "Verified after QA",
  rejected: "Rejected and archived",
  "rolled-back": "Rolled back",
};
const kinds: Record<string, string> = {
  new: "New skill",
  "skill-amendment": "Skill amendment",
  "protocol-amendment": "Protocol amendment",
  "skill-split": "Split",
  "skill-retirement": "Retirement",
};
type Action = "implement" | "revise" | "defer" | "reject-reviewed" | "resume" | "retry" | "rollback";
type Sample = { passed: number; total: number; tasks?: string[] };
export interface Proposal {
  id: string;
  kind: string;
  summary: string;
  targetSkill?: string;
  status: keyof typeof labels;
  revision?: string;
  reason?: string;
  next?: string;
  taskId?: string;
  feedback?: string;
  retryable?: boolean;
  diff?: string;
  assessment?: string;
  recommendation?: string;
  evidence?: string;
  rationale?: string;
  measure?: string;
  probation?: string;
  history?: { decision: Action; feedback: string; signedAt: number; revision: string }[];
  result?: { state: string; prior: Sample; current: Sample };
}
const messages: Record<Action, string> = {
  implement: "Approve & Implement",
  revise: "Request Changes",
  defer: "Defer",
  "reject-reviewed": "Reject",
  resume: "Resume",
  retry: "Retry preparation",
  rollback: "Roll back",
};

export function checkedProposal(row: Proposal, id: string) {
  if (
    !row ||
    row.id !== id ||
    !Object.hasOwn(labels, row.status) ||
    (row.status === "ready" &&
      (!Object.hasOwn(kinds, row.kind) ||
        !/^[a-f0-9]{64}$/.test(row.revision ?? "") ||
        ![row.summary, row.evidence, row.rationale, row.recommendation, row.assessment, row.measure, row.diff].every(
          (value) => typeof value === "string" && value.trim(),
        )))
  ) {
    throw Error("The current review is incomplete or belongs to another proposal. Refresh to check again.");
  }
  return row;
}
const button =
  "rounded-md border border-slate-600 px-2.5 py-1.5 font-medium text-slate-200 hover:border-cyan-400 disabled:cursor-not-allowed disabled:opacity-40";
const positive =
  "rounded-md border border-emerald-500/60 bg-emerald-500/15 px-2.5 py-1.5 font-semibold text-emerald-100 hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-40";
const warning =
  "rounded-md border border-rose-600/50 px-2.5 py-1.5 font-medium text-rose-200 hover:border-rose-400 disabled:opacity-40";

export function ProposalRow({
  initial,
  onProgress,
}: {
  initial: Proposal;
  onProgress?: (row: Proposal, busy: boolean) => void;
}) {
  const [row, setRow] = useState(initial);
  const [open, setOpen] = useState(false);
  const [checked, setChecked] = useState<string>();
  const [editing, setEditing] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [undo, setUndo] = useState(false);
  const url = "/api/skill-candidates/" + encodeURIComponent(row.id);
  const ready = row.status === "ready";
  const released = row.status === "verified" || row.status === "applied";
  const result = row.result;
  async function send(decision?: Action, showDiff = false) {
    if (
      busy ||
      (decision && (!row.revision || conflict)) ||
      (decision === "implement" && (!open || checked !== row.revision))
    )
      return;
    setBusy(true);
    setChecked(undefined);
    setError("");
    setOpen(false);
    onProgress?.(row, true);
    let current = row;
    try {
      const response = decision
        ? await operatorFetch(url + "/decide", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              decision,
              revision: row.revision,
              feedback: decision === "revise" ? feedback.trim() : "",
            }),
          })
        : await fetch(url + "/review", { cache: "no-store" });
      const body = await response.json();
      if (!response.ok || (decision && body?.ok !== true))
        throw Error(body.error || "Praxis could not confirm the decision. Check the current status.");
      current = checkedProposal(body.workflow, row.id);
      setRow(current);
      setConflict(false);
      setOpen(showDiff && !!current.diff);
      setUndo(false);
      setEditing(false);
      setFeedback("");
      if (decision) window.dispatchEvent(new window.Event("nexus:skill-review"));
    } catch (e) {
      setConflict(true);
      setError(e instanceof Error ? e.message : "Status unknown. Check again.");
    } finally {
      setBusy(false);
      onProgress?.(current, false);
    }
  }
  const action = (name: Action, disabled = false) => (
    <button
      type="button"
      disabled={busy || conflict || disabled}
      className={name === "implement" ? positive : name === "reject-reviewed" ? warning : button}
      onClick={() => void send(name)}
    >
      {messages[name]}
    </button>
  );
  return (
    <li className="space-y-2 break-words py-3 text-[length:var(--hitl-fs-xs,0.75rem)] leading-relaxed text-slate-300">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded border border-violet-500/50 px-1.5 text-violet-200">
          {kinds[row.kind] ?? "Proposal"}
        </span>
        <strong className="text-slate-100">{row.targetSkill || row.id}</strong>
        <span role="status" className={released ? "text-emerald-300" : "text-amber-200"}>
          {labels[row.status]}
        </span>
        {row.taskId && (
          <Link href={"/task/" + encodeURIComponent(row.taskId)} className="text-cyan-300 underline">
            View implementation task
          </Link>
        )}
      </div>
      <p>{row.summary}</p>
      {row.reason && <p className="border-l-2 border-amber-400 pl-2 text-amber-100">{row.reason}</p>}
      {row.next && <p>{row.next}</p>}
      {row.feedback && <p className="whitespace-pre-wrap">Your feedback: {row.feedback}</p>}
      {row.recommendation && (
        <p>
          <strong>Recommendation</strong> {row.recommendation}
        </p>
      )}
      {row.rationale && <p>{row.rationale}</p>}
      {row.assessment && <p className="text-sky-200">{row.assessment}</p>}
      {row.evidence && (
        <details>
          <summary className="cursor-pointer text-cyan-300">Evidence and success measures</summary>
          <div className="space-y-2 whitespace-pre-wrap border-l border-slate-600 pl-3">
            <p>{row.evidence}</p>
            <p>{row.measure}</p>
            <p>{row.probation}</p>
            {result &&
              (["prior", "current"] as const).map((period) =>
                result[period].tasks?.length ? (
                  <div key={period} className="flex flex-wrap gap-2">
                    {period === "prior" ? "Baseline tasks" : "Observed tasks"}
                    {result[period].tasks?.map((id) => (
                      <Link key={id} href={"/task/" + encodeURIComponent(id)} className="text-cyan-300 underline">
                        {id}
                      </Link>
                    ))}
                  </div>
                ) : null,
              )}
          </div>
        </details>
      )}
      {released && result && (
        <p className={result.state === "regression" ? "text-rose-300" : "text-slate-300"}>
          Measured outcome: {result.state}. Prior {result.prior.passed}/{result.prior.total}, current{" "}
          {result.current.passed}/{result.current.total}.
        </p>
      )}
      {!!row.history?.length && (
        <details>
          <summary className="cursor-pointer text-cyan-300">Decision history</summary>
          {row.history.map((item) => (
            <p key={item.revision}>
              {new Date(item.signedAt).toLocaleString()} · {messages[item.decision]} · {item.revision.slice(0, 12)}{" "}
              {item.feedback}
            </p>
          ))}
        </details>
      )}
      {open && row.diff && (
        <div className="space-y-2">
          <p className="font-mono text-slate-400">Revision {row.revision}</p>
          <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-md bg-slate-950 p-2 text-[length:var(--hitl-fs-11,0.6875rem)]">
            {row.diff.split("\n").map((line, i) => (
              <span
                key={i}
                className={line.startsWith("+") ? "text-emerald-300" : line.startsWith("-") ? "text-rose-300" : ""}
              >
                {line}
                {"\n"}
              </span>
            ))}
          </pre>
          {ready && (
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={checked === row.revision}
                onChange={(event) => setChecked(event.target.checked ? row.revision : undefined)}
              />
              I reviewed every target and this exact change
            </label>
          )}
        </div>
      )}
      {editing && ready && (
        <label className="block">
          What should change?
          <textarea
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            className="mt-1 block w-full rounded-md border border-slate-600 bg-slate-950 p-2"
          />
        </label>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {row.diff && (
          <button
            type="button"
            className={button}
            disabled={busy}
            aria-expanded={open}
            onClick={() => {
              if (open) {
                setChecked(undefined);
                setOpen(false);
              } else void send(undefined, true);
            }}
          >
            {open ? "Hide changes" : "See what changes"}
          </button>
        )}
        {ready && !editing && (
          <>
            {action("implement", !open || checked !== row.revision)}
            <button
              type="button"
              disabled={busy || conflict}
              className={button}
              onClick={() => {
                setEditing(true);
                setChecked(undefined);
              }}
            >
              Request Changes
            </button>
            {action("defer")}
            {action("reject-reviewed")}
          </>
        )}
        {editing && ready && (
          <>
            <button
              type="button"
              className={positive}
              disabled={busy || conflict || !feedback.trim()}
              onClick={() => void send("revise")}
            >
              Send feedback
            </button>
            <button type="button" className={button} disabled={busy} onClick={() => setEditing(false)}>
              Cancel
            </button>
          </>
        )}
        {row.status === "deferred" && action("resume")}
        {row.retryable && action("retry")}
        {released &&
          (undo ? (
            <>
              <button
                type="button"
                className={warning}
                disabled={busy || conflict}
                onClick={() => void send("rollback")}
              >
                Restore prior versions
              </button>
              <button type="button" className={button} onClick={() => setUndo(false)}>
                Cancel
              </button>
            </>
          ) : (
            <button type="button" className={button} onClick={() => setUndo(true)}>
              Roll back
            </button>
          ))}
        <button type="button" className="text-cyan-300 underline" disabled={busy} onClick={() => void send()}>
          Check again
        </button>
        {busy && <span role="status">Checking with Praxis…</span>}
      </div>
      {error && (
        <p role="alert" className="text-rose-300">
          {error}
        </p>
      )}
    </li>
  );
}

export function SkillReviewHistory({ activeIds = [] }: { activeIds?: string[] }) {
  const [items, setItems] = useState<Proposal[]>([]);
  const [error, setError] = useState("");
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => setGeneration((value) => value + 1);
    window.addEventListener("nexus:skill-review", refresh);
    void fetch("/api/skill-candidates", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw Error("Could not load skill review history.");
        const { items } = await response.json();
        if (!controller.signal.aborted) {
          setItems(items.map((item: Proposal) => checkedProposal(item, item.id)));
          setError("");
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(String(e));
      });
    return () => {
      controller.abort();
      window.removeEventListener("nexus:skill-review", refresh);
    };
  }, [generation]);
  const rows = items.filter((item) => !activeIds.includes(item.id) || item.status !== "ready");
  if (!error && !rows.length) return null;
  return (
    <details className="rounded-lg border border-slate-700 bg-slate-900/60 px-3 py-2">
      <summary className="cursor-pointer text-sm font-medium text-slate-200">
        Skill review history and recovery ({rows.length})
      </summary>
      <p className="py-1 text-xs text-slate-400">
        Deferred proposals stay here until you resume them. Follow implementation, retry preparation or restore a
        previous version.
      </p>
      {error && <p role="alert">{error}</p>}
      <button className="text-xs text-cyan-300 underline" onClick={() => setGeneration((value) => value + 1)}>
        Refresh history
      </button>
      <ul className="divide-y divide-slate-700">
        {rows.map((row) => (
          <ProposalRow
            key={JSON.stringify([row.id, row.revision, row.status, row.taskId, row.result, row.reason])}
            initial={row}
          />
        ))}
      </ul>
    </details>
  );
}
