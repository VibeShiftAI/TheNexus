"use client";
/**
 * Robert's control for the recorded audience of a client status report row
 * (src/lib/report-audience.ts): Client, Internal or Not recorded, the detail lines a shown row keeps
 * internal, and Confirm for a starting value carried over from the retired wording rules.
 */
import { useState } from "react";
import {
  INHERITED,
  LINE_NAMES,
  OPERATOR,
  reportAudienceSource,
  reportAudienceSummary,
  type ReportAudienceMarker,
  type ReportLine,
} from "@/lib/report-audience";

export function ReportAudienceControl({
  marker,
  lines,
  internalOnly = false,
  onSave,
}: {
  marker: ReportAudienceMarker | null;
  /** The detail lines this kind of row can keep internal while it is shown. */
  lines: ReportLine[];
  internalOnly?: boolean;
  /** Saves the next marker (null clears it); rejects with the server's reason. */
  onSave: (next: ReportAudienceMarker | null) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const current = marker?.internal_lines ?? [];

  async function save(next: ReportAudienceMarker | null) {
    setBusy(true);
    setError("");
    try {
      await onSave(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the report audience");
    } finally {
      setBusy(false);
    }
  }
  const record = (audience: "client" | "internal", internal_lines: ReportLine[] = [], useTaskText = false) =>
    save({ audience, set_by: OPERATOR,
      ...(audience === "client" && internal_lines.length ? { internal_lines } : {}),
      ...(audience === "client" && marker?.client_excerpt && !useTaskText ? { client_excerpt: marker.client_excerpt } : {}),
    });
  const button = (active: boolean) =>
    `rounded border px-2 py-1 text-xs disabled:opacity-40 ${active ? "border-cyan-400 bg-cyan-400/10 text-cyan-100" : "border-slate-600 text-slate-200 hover:border-cyan-400"}`;

  return (
    <div className="space-y-2 text-sm" data-report-audience={internalOnly ? "internal_only" : marker?.audience ?? "unrecorded"}>
      <p className="text-slate-200">{reportAudienceSummary(marker, internalOnly)}</p>
      {!internalOnly && marker?.audience === "client" && marker.client_excerpt && (
        <div className="rounded border border-slate-700 p-2">
          <p className="font-medium text-slate-200">{marker.client_excerpt.title}</p>
          {!current.includes("summary") && marker.client_excerpt.summary && <p>{marker.client_excerpt.summary}</p>}
          <button type="button" disabled={busy} className={button(false)}
            onClick={() => void record("client", current, true)}>Use task text</button>
        </div>
      )}
      {!internalOnly && reportAudienceSource(marker) && <p className="text-xs text-slate-400">{reportAudienceSource(marker)}</p>}
      {!internalOnly && (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={busy} aria-pressed={marker?.audience === "client"} className={button(marker?.audience === "client")}
            onClick={() => void record("client", current)}>Client</button>
          <button type="button" disabled={busy} aria-pressed={marker?.audience === "internal"} className={button(marker?.audience === "internal")}
            onClick={() => void record("internal")}>Internal</button>
          <button type="button" disabled={busy || !marker} aria-pressed={!marker} className={button(!marker)}
            onClick={() => void save(null)}>Not recorded</button>
          {marker?.set_by === INHERITED && (
            <button type="button" disabled={busy} className={button(false)}
              onClick={() => void record(marker.audience, current)}>Confirm</button>
          )}
        </div>
      )}
      {!internalOnly && marker?.audience === "client" && lines.length > 0 && (
        <fieldset className="flex flex-wrap gap-3 text-xs text-slate-300">
          <legend className="sr-only">Lines kept internal</legend>
          {lines.map((line) => (
            <label key={line} className="flex items-center gap-1">
              <input type="checkbox" disabled={busy} checked={current.includes(line)} aria-label={`Keep the ${LINE_NAMES[line]} internal`}
                onChange={(e) => void record("client", e.target.checked ? [...current, line] : current.filter((l) => l !== line))} />
              Keep the {LINE_NAMES[line]} internal
            </label>
          ))}
        </fieldset>
      )}
      {error && <p role="alert" className="text-xs text-amber-300">{error}</p>}
    </div>
  );
}
