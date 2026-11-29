/**
 * The recorded audience of a client status report row (Nexus task 920f54e5, 2026-11-29). Praxis
 * shows a task, checkpoint stage or checkpoint in the client copy only when its marker says client;
 * an internal or unrecorded one is left out and listed for Robert in Mail Drafts with the reason.
 * Nothing reads the row's words to decide. The marker lives on the task (`metadata.report_audience`)
 * or on the checkpoint definition (`report_audience`); TheNexus checks it against the shared
 * contract (nexus-shared src/reports/audience.ts) when it is saved. Structural here, so the
 * dashboard reads a stored marker the same way whichever contract build it is bundled with.
 */
export type ReportLine = "summary" | "next_step" | "target";
export type ReportAudienceMarker = {
  audience: "client" | "internal";
  set_by: string;
  set_at?: string;
  internal_lines?: ReportLine[];
  inherited_rule?: string;
};

export const LINES: ReportLine[] = ["summary", "next_step", "target"];
export const LINE_NAMES: Record<ReportLine, string> = { summary: "summary", next_step: "next step", target: "target" };
/** The one-time carry-over from the retired wording rules writes this `set_by`. */
export const INHERITED = "inherited";
/** Who records a marker from this dashboard. */
export const OPERATOR = "robert";

/** The stored marker, or null when none is recorded or it is malformed (Praxis then treats it as none). */
export function readReportAudience(value: unknown): ReportAudienceMarker | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v.audience !== "client" && v.audience !== "internal") return null;
  if (typeof v.set_by !== "string" || !v.set_by.trim()) return null;
  if (v.internal_lines !== undefined && (!Array.isArray(v.internal_lines) || !v.internal_lines.every((l) => LINES.includes(l as ReportLine)))) return null;
  return {
    audience: v.audience,
    set_by: v.set_by,
    ...(typeof v.set_at === "string" ? { set_at: v.set_at } : {}),
    ...(Array.isArray(v.internal_lines) && v.internal_lines.length ? { internal_lines: v.internal_lines as ReportLine[] } : {}),
    ...(typeof v.inherited_rule === "string" ? { inherited_rule: v.inherited_rule } : {}),
  };
}

const list = (lines: ReportLine[]) => lines.map((l) => LINE_NAMES[l]).join(" and ");

/** One plain sentence: what the client copy does with this row. */
export function reportAudienceSummary(marker: ReportAudienceMarker | null, internalOnly = false): string {
  if (internalOnly) return "Internal: the internal-only flag keeps this out of every client report.";
  if (!marker) return "Not recorded: kept out of client reports and listed for you in Mail Drafts.";
  if (marker.audience === "internal") return "Internal: kept out of client reports and listed for you in Mail Drafts.";
  const lines = marker.internal_lines ?? [];
  return lines.length ? `Client: shown in client reports without its ${list(lines)}.` : "Client: shown in client reports.";
}

/** Who recorded it and when, or that it is a carried-over starting value still to confirm. */
export function reportAudienceSource(marker: ReportAudienceMarker | null): string | null {
  if (!marker) return null;
  const day = marker.set_at ? ` on ${marker.set_at.slice(0, 10)}` : "";
  if (marker.set_by === INHERITED) {
    return `Starting value carried over${day} from the retired wording rules${marker.inherited_rule ? ` (${marker.inherited_rule})` : ""}. Confirm it or change it.`;
  }
  return `Recorded by ${marker.set_by}${day}.`;
}
