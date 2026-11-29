"use client";
/**
 * The task's recorded audience in client status reports (`metadata.report_audience`), where Robert
 * sees it and changes it. Praxis shows the task, or its checkpoint stage, in the client copy only
 * when this says client (src/components/report-audience-control.tsx).
 */
import { updateTaskById, type TaskById } from "@/lib/nexus";
import { ReportAudienceControl } from "@/components/report-audience-control";
import { readReportAudience } from "@/lib/report-audience";

export function ReportAudiencePanel({ task, onChanged }: { task: TaskById; onChanged: () => Promise<void> | void }) {
  const metadata = (task.metadata ?? {}) as Record<string, unknown>;
  const marker = readReportAudience(metadata.report_audience);
  return (
    <section aria-label="Client status report" className="rounded-lg border border-slate-800 bg-slate-900/40 p-4">
      <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">Client status report</h2>
      <ReportAudienceControl
        marker={marker}
        internalOnly={metadata.internal_only === true}
        lines={["summary", "next_step"]}
        onSave={async (next) => {
          await updateTaskById(task.id, { report_audience: next,
            ...(task.version !== undefined ? { expected_version: task.version } : {}),
            ...(marker?.client_excerpt && next?.audience === "client" && !next.client_excerpt ? { report_summary: null } : {}),
          });
          await onChanged();
        }}
      />
    </section>
  );
}
