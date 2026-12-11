import { getIngestionRunDetail, getIngestionRuns } from "./ingestion-control";
import type { LocalActivityJob, LocalActivityQueue, LocalActivityRun } from "./local-activity";
import type { ModelControlRole } from "./model-control";

interface ItemJob extends Pick<LocalActivityJob, "id" | "status" | "completedAt"> {
  step?: string;
}
export interface OvernightRun {
  run_id: string;
  status: string;
  created_at: string;
  updated_at: string;
  finalized_at?: string;
  items: {
    hash: string;
    title?: string;
    outcome: { status: string; skip_reason?: string };
    job?: ItemJob;
  }[];
  evidence?: { sources_total: number; sources_outstanding: number } | null;
  evidence_titles?: string[];
}

async function readJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: "no-store", credentials: "same-origin" });
  if (!response.ok) throw new Error(`Ingestion telemetry unavailable (${response.status})`);
  return response.json();
}

// Older Praxis exposes the same item outcomes and job clocks in two larger
// responses. Reuse their join until dispatch observes a change to the batch.
export function createOvernightReader() {
  let cached: { key: string; run: OvernightRun } | null = null;
  return async (queue: LocalActivityQueue): Promise<OvernightRun | null> => {
    if (queue.overnightProgressAvailable) {
      const result = await readJson<{ run: OvernightRun | null }>("/api/ingestion-control/runs/overnight");
      return result.run;
    }
    const groups = (queue.runs ?? []).filter(r => r.type === "ingest_item" && r.runId)
      .sort((a, b) => Number(!!b.running) - Number(!!a.running) || b.runId!.localeCompare(a.runId!));
    let key: string | undefined;
    let detail: Awaited<ReturnType<typeof getIngestionRunDetail>> | undefined;
    for (const group of groups) {
      const batchKey = JSON.stringify(group);
      if (cached?.key === batchKey) return cached.run;
      const candidate = await getIngestionRunDetail(group.runId!).catch(() => null);
      if (candidate?.trigger === "ingestion_cron") {
        key = batchKey;
        detail = candidate;
        break;
      }
    }
    const active = !!detail;
    if (!detail) {
      const latest = (await getIngestionRuns(1)).runs?.[0];
      if (!latest) return null;
      // Older history caps a list at 60 (Praxis ingestion/control-api.ts).
      const selected = latest.trigger === "ingestion_cron" ? latest
        : (await getIngestionRuns(60)).runs.find(run => run.trigger === "ingestion_cron");
      if (!selected) return null;
      key = JSON.stringify([selected.run_id, selected.status, selected.updated_at, selected.outcomes]);
      if (cached?.key === key) return cached.run;
      detail = await getIngestionRunDetail(selected.run_id);
    }
    const history = active ? await readJson<LocalActivityQueue>("/api/local-queue").catch(() => null) : null;
    const jobs = new Map<string, ItemJob>();
    for (const job of history?.jobs ?? []) {
      const hash = job.payload?.item_hash;
      if (job.type !== "ingest_item" || job.payload?.run_id !== detail.run_id || typeof hash !== "string") continue;
      const previous = jobs.get(hash);
      if (!previous?.status || !["running", "queued", "paused"].includes(previous.status) || job.status === "running") {
        jobs.set(hash, { id: job.id, status: job.status, completedAt: job.completedAt });
      }
    }
    const run = { run_id: detail.run_id, status: detail.status, created_at: detail.created_at, updated_at: detail.updated_at,
      items: detail.items.map(({ hash, title, outcome }) => ({ hash, title, outcome, job: jobs.get(hash) })) };
    if (key && (!active || history?.jobs)) cached = { key, run };
    return run;
  };
}

const HOUR_MS = 60 * 60 * 1000;
export function itemProgress(run: OvernightRun, at: number) {
  let processed = 0, triaged = 0, skipped = 0, failed = 0, cancelled = 0, unclassified = 0, running = 0;
  const times: number[] = [];
  const start = Date.parse(run.created_at);
  for (const { outcome, job } of run.items) {
    if (job?.status === "running") { running++; continue; }
    if (job?.status === "queued" || job?.status === "paused") continue;
    if (job?.status === "cancelled") { cancelled++; continue; }
    if (job?.status === "failed" || outcome.status === "failed") failed++;
    else if (outcome.status === "succeeded") processed++;
    else if (outcome.status === "skipped") {
      if (/^(salience-triage|off-topic|importance\s)/i.test(outcome.skip_reason ?? "")) triaged++;
      else skipped++;
    } else if (job?.status === "succeeded" || job?.status === "settled") unclassified++;
    else continue;

    const completed = Date.parse(job?.completedAt ?? "");
    if (completed > start && completed <= at) times.push(completed);
  }
  const total = run.items.length;
  const finished = processed + triaged + skipped + failed + cancelled + unclassified;
  const left = total - finished;
  // Retention can remove early rows. Measure between observed completions.
  // With one observation, measure from its own run's start to that completion.
  times.sort((a, b) => a - b);
  const elapsed = times.length > 1 ? times[times.length - 1] - times[0] : times[0] - start;
  const msPerItem = elapsed > 0 ? elapsed / Math.max(1, times.length - 1) : null;
  return { total, finished, left, waiting: left - running, processed, triaged, skipped, failed, cancelled, unclassified,
    perHour: msPerItem ? HOUR_MS / msPerItem : null, estimateAt: msPerItem && left > 0 ? at + msPerItem * left : null };
}

export function ingestionHold(group: LocalActivityRun | undefined, queue: LocalActivityQueue) {
  if (!group) return null;
  if (queue.worker?.paused) {
    const actor = queue.worker.pauseSource === "governor" ? "resource governor" : queue.worker.pauseSource || "operator";
    return [`Queue paused by ${actor}`, queue.worker.pauseReason || group.waitReason].filter(Boolean).join(" · ");
  }
  if (group.waitReason) return group.waitReason;
  if (queue.localWindowOpen === false) return "Local model lane closed for the day";
  if (!group.running && group.allowedNow === false) return "Waiting for local admission";
  if (!group.running && queue.nextLocalRunId && queue.nextLocalRunId !== group.id) return "Waiting for the queue worker";
  return null;
}

const roleNames = {
  "ingestion.extract": "Extract", "ingestion.refine": "Refine", "ingestion.evidence": "Evidence",
  "ingestion.summary": "Summary", "cortex.entity_extract": "Cortex entities", "cortex.query_expand": "Cortex queries",
};

export function assignedModels(roles: ModelControlRole[]) {
  const rows = new Map<string, string[]>();
  for (const [key, label] of Object.entries(roleNames)) {
    const role = roles.find(r => r.role === key && r.is_active !== false);
    const cli = role?.cli?.backend;
    const model = cli && role?.resolvedModel ? `${cli} / ${role.resolvedModel}`
      : role?.resolvedLabel || role?.resolvedModel || role?.assignment || "Unreported";
    const labels = rows.get(model) ?? [];
    labels.push(label);
    rows.set(model, labels);
  }
  return Array.from(rows, ([model, labels]) => ({ model, steps: labels.join(" + ") }));
}

const maintenanceTypes = new Set(["nightly_synthesis", "nightly_synthesis_item", "knowledge_community_summaries",
  "conversation_evolve_sweep", "conversation_evolve_item", "session_search_summary"]);
export function overnightMaintenance(queue: LocalActivityQueue) {
  const jobs = new Map<string, { name: string; queued: number; running: number }>();
  for (const run of queue.runs ?? []) {
    if (!maintenanceTypes.has(run.type)) continue;
    const name = run.name || run.type.replaceAll("_", " ");
    const row = jobs.get(name) ?? { name, queued: 0, running: 0 };
    row.queued += run.queued;
    row.running += run.running;
    jobs.set(name, row);
  }
  return [...jobs.values()].sort((a, b) => b.running - a.running || a.name.localeCompare(b.name));
}
