import type { OvernightProgress } from "./local-activity";

interface OvernightResponse {
  run: {
    run_id: string;
    items?: { job?: { id?: string; status?: string; step?: string } }[];
    evidence_titles?: string[];
  } | null;
}

/**
 * The step each running overnight item is on and the evidence sources being
 * read. The dispatch signal carries neither. Null when no overnight run exists.
 */
export async function readOvernightProgress(): Promise<OvernightProgress | null> {
  const response = await fetch("/api/ingestion-control/runs/overnight", { cache: "no-store", credentials: "same-origin" });
  if (!response.ok) throw new Error(`Overnight progress unavailable (${response.status})`);
  const { run } = (await response.json()) as OvernightResponse;
  if (!run) return null;
  const steps = new Map<string, string | null>();
  for (const { job } of run.items ?? []) {
    if (job?.id && job.status === "running") steps.set(job.id, job.step ?? null);
  }
  return { runId: run.run_id, steps, evidenceTitles: run.evidence_titles ?? [] };
}
