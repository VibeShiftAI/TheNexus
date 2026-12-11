"use client";

import Link from "next/link";
import { ArrowUpRight, BookOpen, PauseCircle } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { LocalActivityQueue } from "@/lib/local-activity";
import { getModelRoles, type ModelControlRole } from "@/lib/model-control";
import { assignedModels, createOvernightReader, ingestionHold, itemProgress, overnightMaintenance, type OvernightRun } from "@/lib/overnight-ingestion";

function when(at: string | number) {
  const date = new Date(at);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    : null;
}

type Reading = { run: OvernightRun | null; delayed: boolean };
export function OvernightIngestion({ queue, updatedAt, fresh }: {
  queue?: LocalActivityQueue;
  updatedAt: string | null;
  fresh: boolean;
}) {
  const read = useMemo(createOvernightReader, []);
  const [reading, setReading] = useState<Reading | null>(null);
  const [roles, setRoles] = useState<ModelControlRole[]>([]);
  useEffect(() => {
    if (!queue || !updatedAt || !fresh) return;
    let current = true;
    read(queue).then(run => {
      if (current) setReading({ run, delayed: false });
    }).catch(() => {
      if (current) setReading({ run: null, delayed: true });
    });
    getModelRoles().then(result => { if (current) setRoles(result); })
      .catch(() => { if (current) setRoles([]); });
    return () => { current = false; };
  }, [queue, updatedAt, read, fresh]);

  return <IngestionReadout queue={queue} run={reading?.run ?? null} roles={roles} at={Date.parse(updatedAt ?? "")}
    fresh={fresh} loading={!reading} delayed={reading?.delayed ?? false} />;
}

export function IngestionReadout({ queue, run, roles, at, fresh, delayed, loading }: {
  queue?: LocalActivityQueue; run: OvernightRun | null; roles: ModelControlRole[];
  at: number; fresh: boolean; delayed: boolean; loading?: boolean;
}) {
  const counts = useMemo(() => run ? itemProgress(run, at) : null, [run, at]);
  if (!queue || !fresh || queue.available === false) {
    return <p className="mt-2 text-xs text-slate-400">Overnight ingestion signal delayed</p>;
  }
  const batches = queue.runs?.filter(r => r.type === "ingest_item") ?? [];
  const group = run ? batches.find(r => r.runId === run.run_id)
    : loading || delayed ? batches.find(r => r.running) ?? batches[0] : undefined;
  const evidence = run?.evidence;
  const evidenceItems = run?.evidence_titles ?? [];
  const trackedItems = run?.items.filter(item => item.job?.status === "running");
  const active = !!group || run?.status === "created" || !!trackedItems?.length || evidenceItems.length > 0;
  const hold = ingestionHold(group, queue);
  const maintenance = overnightMaintenance(queue);
  const jobs = group?.items ?? [];
  const hasHistory = !!run && (queue.overnightProgressAvailable || run.items.some(item => item.job));
  const current = trackedItems && hasHistory
    ? trackedItems.map(item => ({ id: item.hash, step: item.job?.step,
      title: item.title || jobs.find(job => job.id === item.job?.id)?.sourceTitle || "Source title unreported" }))
    : jobs.filter(job => job.type !== "ingestion_finalize_run").map(job => ({
      id: job.id, title: job.sourceTitle || "Source title unreported", step: undefined,
    }));
  const total = counts?.total ?? group?.total;
  const finished = hasHistory ? counts?.finished : group?.finished ?? counts?.finished;
  const left = total != null && finished != null ? Math.max(0, total - finished) : null;
  const waiting = hasHistory ? counts?.waiting : left != null ? Math.max(0, left - jobs.filter(job => job.type !== "ingestion_finalize_run").length) : null;
  const waitingForWork = !!hold && !current.length && !jobs.some(job => job.type === "ingestion_finalize_run") && evidenceItems.length === 0;
  let status = "Between items";
  if (waitingForWork) status = "Waiting";
  else if (current.length || evidenceItems.length) status = "In progress";
  else if (jobs.some(job => job.type === "ingestion_finalize_run")) status = "Finalizing";
  else if (run?.status === "created") status = "Discovering";
  else if (!group?.started && !finished) status = "Queued";
  const estimate = !waitingForWork && !queue.worker?.paused && counts?.estimateAt ? when(counts.estimateAt) : null;
  const metrics: (string | number)[][] = counts ? [
    [counts.processed, "processed"], [counts.triaged, "skipped at triage"],
    ...(counts.skipped ? [[counts.skipped, "other skips"]] : []),
    ...(counts.cancelled ? [[counts.cancelled, "cancelled"]] : []),
    ...(counts.unclassified ? [[counts.unclassified, "outcome unknown"]] : []),
  ] : [];
  const runEnd = run?.finalized_at || (run?.status === "finalized" || run?.status === "failed" ? run.updated_at : null);
  const linkClass = "inline-flex items-center gap-0.5 text-cyan-300 hover:underline";
  const links = <div className="flex flex-wrap gap-x-3">
    <Link href="/knowledge-ingestion" className={linkClass}>Run details <ArrowUpRight size={12} /></Link>
    <Link href="/local-queue" className={linkClass}>Queue <ArrowUpRight size={12} /></Link>
  </div>;

  return <section aria-label="Overnight ingestion" className="mt-2 min-w-0 space-y-2 border-t border-slate-700/70 pt-2.5 text-xs leading-relaxed text-slate-300 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-x-2">
      <h3 className="flex items-center gap-1.5 font-semibold text-slate-100"><BookOpen size={14} className="text-teal-300" />Overnight ingestion</h3>
      {active ? <span className={waitingForWork ? "text-amber-300" : "text-teal-300"}>
        {status}
      </span> : links}
    </div>
    {active ? <>
      <div>
        <div className="flex flex-wrap items-baseline justify-between gap-x-2 tabular-nums">
          <span><strong className="text-lg font-semibold leading-none text-slate-100">{finished ?? "?"}</strong> of {total ?? "?"} items finished</span>
          {left != null && <span className="text-slate-300">{left} left</span>}
        </div>
        <progress aria-label="Items finished" value={total ? finished ?? undefined : undefined} max={total || undefined}
          className="my-1 block h-1.5 w-full appearance-none overflow-hidden rounded-full bg-slate-800 [&::-webkit-progress-bar]:bg-slate-800 [&::-webkit-progress-value]:bg-teal-400 [&::-moz-progress-bar]:bg-teal-400" />
        <div className="flex flex-wrap gap-x-3 tabular-nums">
          {metrics.map(([n, label]) => <span key={label} className={label === "processed" ? "text-teal-200" : undefined}>{n} {label}</span>)}
          <span>{waiting ?? "?"} waiting</span>
          <span className={counts?.failed ? "text-rose-300" : undefined}>{counts?.failed ?? "?"} failed</span>
        </div>
      </div>
      {current.concat(evidenceItems.map((title, i) => ({ id: `evidence-${i}`, title, step: "Evidence" }))).map(item =>
        <div key={item.id} className="border-l-2 border-teal-500/70 pl-2.5">
          <span className="mr-1.5 font-semibold text-teal-200">{item.step || "Working on"}</span>{" "}{item.title}
        </div>)}
      {hold && <p className={waitingForWork || queue.worker?.paused ? "text-amber-200" : "text-slate-400"}>
        {waitingForWork || queue.worker?.paused ? <PauseCircle size={13} className="mr-1 inline align-text-bottom" /> : null}{hold}
      </p>}
      {counts?.perHour != null && <p className="tabular-nums">
        {counts.perHour.toLocaleString(undefined, { maximumFractionDigits: 1 })} items/hour
        {estimate && <> · Estimated item finish <strong className="font-medium text-slate-100">{estimate}</strong></>}
      </p>}
      <p><strong className="font-medium text-slate-100">Evidence</strong> · {evidence
        ? `${evidence.sources_total - evidence.sources_outstanding} of ${evidence.sources_total} sources done · ${evidence.sources_outstanding} outstanding`
        : "Progress unreported"}</p>
      <div className="border-t border-slate-800 pt-1.5">
        <h4 className="mb-1 font-semibold text-slate-200">Assigned models</h4>
        {roles.length ? <dl className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-3">
          {assignedModels(roles).map(({ model, steps }) => <div key={model} className="contents">
            <dt className="text-slate-400">{steps}</dt><dd>{model}</dd>
          </div>)}
        </dl> : <p className="text-slate-400">Model Control assignments unavailable</p>}
      </div>
    </> : <p>{run && counts
      ? [runEnd ? `Last run ${run.status === "failed" ? "failed" : "finished"} ${when(runEnd)}` : "Last run · finish unreported",
        `${counts.processed} processed`, `${counts.triaged + counts.skipped} skipped`,
        counts.failed ? `${counts.failed} failed` : null, counts.cancelled ? `${counts.cancelled} cancelled` : null,
        counts.unclassified ? `${counts.unclassified} outcomes unreported` : null, `${counts.left} unfinished`, evidence ? `${evidence.sources_outstanding} evidence sources outstanding` : null].filter(Boolean).join(" · ")
      : loading ? "Reading last run…" : delayed ? "Run history unavailable" : "No overnight run reported"}</p>}
    {maintenance.length > 0 && <div>
      <h4 className="font-semibold text-slate-200">Overnight maintenance</h4>
      <ul>{maintenance.map(row => <li key={row.name} className="flex justify-between gap-3">
        <span>{row.name}</span>{" "}
        <span className={row.running ? "shrink-0 text-teal-200" : "shrink-0 text-slate-400"}>
          {[row.running && `${row.running} running`, row.queued && `${row.queued} queued`].filter(Boolean).join(" · ")}
        </span>
      </li>)}</ul>
    </div>}
    {active && links}
  </section>;
}
