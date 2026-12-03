/**
 * AllowanceTracker: the weekly token allowance readout under the Praxis Core
 * orb. One entry each for Claude, Codex and Antigravity; under each, one bar
 * per weekly window the provider reports. The bar's fill is the provider's own
 * used percentage, the tick on it is how far through the week the clock is, so
 * fill short of the tick is under pace and fill past it is over.
 *
 * Providers report a percentage, not a token cap: the token counts beside each
 * name are today's measured throughput (the Tokens today tile's source), never
 * an allotment. The model and its rules are in lib/allowance-tracker.ts; the
 * styles are the "Weekly allowance tracker" block in app/globals.css. Shorter
 * (5-hour) windows and usage holds are on the Model Control page.
 */
"use client";

import Link from "next/link";
import { ProviderLogo } from "@/components/bridge/provider-logo";
import { useTokenUsage } from "@/hooks/use-token-usage";
import { useUsageMeters } from "@/hooks/use-usage-meters";
import { buildAllowance, formatPercent, formatSpan, paceLabel, type AllowanceWindow, type ProviderAllowance } from "@/lib/allowance-tracker";
import { fmtTokens, type TokenUsage } from "@/lib/token-usage";

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const moment = (ms: number) => new Date(ms).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** Today's token count for a provider, with what kind of number it is. */
function measuredToday(id: ProviderAllowance["id"], usage: TokenUsage | null): { text: string; title: string } | null {
  if (!usage) return null;
  if (id === "antigravity") {
    // The agy CLI emits no token signal; the only figure is a text-volume estimate.
    return usage.antigravity
      ? { text: `~${fmtTokens(usage.antigravity.today)} estimated today`, title: "Antigravity reports no token counts. This is an estimate from text volume (characters / 4), not a measurement." }
      : null;
  }
  const tokens = id === "claude" ? usage.today.claudeCode : usage.today.codex;
  return { text: `${fmtTokens(tokens)} measured today`, title: `${tokens.toLocaleString()} tokens today, measured from the CLI's own session logs. Not an allowance: the provider reports no token cap.` };
}

function WindowRow({ provider, window: w, asOf }: { provider: string; window: AllowanceWindow; asOf: number }) {
  const age = formatSpan(asOf - w.readAt);
  if (w.expired) {
    // The reset time has passed: this reading belongs to the window before.
    return (
      <li className="allowance-window" data-window={w.key} data-pace="unknown" data-stale="true" data-expired="true">
        <div className="allowance-row">
          <span className="allowance-label">{w.label}</span>
          <span className="allowance-stale">window reset</span>
        </div>
        <div className="allowance-track allowance-track-empty" aria-hidden="true" />
        <p className="allowance-note" title={`Reset was due ${moment(w.resetsAt ?? asOf)}. The last reading (${formatPercent(w.usedPercent)}, ${age} ago) is from the window before it.`}>
          Awaiting a reading for the new week
        </p>
      </li>
    );
  }
  const used = formatPercent(w.usedPercent);
  const elapsed = w.elapsedPercent === null ? null : `${Math.round(w.elapsedPercent)}% of week`;
  const left = w.msLeft === null ? null : `${formatSpan(w.msLeft)} left`;
  const pace = paceLabel(w);
  const spoken = [
    `${used} used`,
    elapsed ? `${elapsed} elapsed` : "share of week unknown",
    w.resetsAt === null ? "reset time not reported" : `resets ${moment(w.resetsAt)}, ${left}`,
    pace,
    w.stale ? `stale: read ${age} ago` : null,
  ].filter(Boolean).join(", ");
  return (
    <li className="allowance-window" data-window={w.key} data-pace={w.pace} data-spent={w.usedPercent >= 100 ? "true" : undefined} data-stale={String(w.stale)}>
      <div className="allowance-row">
        <span className="allowance-label">{w.label}</span>
        {w.stale && <span className="allowance-stale" title={`Praxis last read this meter at ${moment(w.readAt)}.`}>stale · read {age} ago</span>}
        <span className="allowance-used" title={`${w.usedPercent}% of the allowance used, as the provider reported it at ${clock(w.readAt)}.`}>{used} used</span>
      </div>
      <div
        className="allowance-track"
        role="meter"
        aria-label={`${provider} ${w.label.toLowerCase()} allowance used`}
        aria-valuemin={0}
        aria-valuemax={Math.max(100, w.usedPercent)}
        aria-valuenow={w.usedPercent}
        aria-valuetext={spoken}
        title={spoken}
      >
        <span className="allowance-fill" style={{ width: `${Math.min(100, w.usedPercent)}%` }} />
        {w.elapsedPercent !== null && <span className="allowance-tick" style={{ left: `${w.elapsedPercent}%` }} />}
      </div>
      <div className="allowance-row">
        {elapsed && left && w.resetsAt !== null ? (
          <span title={`Resets ${moment(w.resetsAt)}.`}>
            <span className="allowance-elapsed">{elapsed}</span> · <span className="allowance-left">{left}</span>
          </span>
        ) : (
          <span className="allowance-unknown">reset time not reported</span>
        )}
        <span className="allowance-pace">{pace}</span>
      </div>
    </li>
  );
}

export function AllowanceTracker() {
  const { reading, failed } = useUsageMeters();
  const { usage } = useTokenUsage();
  const state = reading ? "ready" : failed ? "unavailable" : "loading";
  const providers = buildAllowance(reading?.state ?? null, reading?.receivedAt ?? 0);

  return (
    <section className="allowance-tracker" aria-label="Weekly token allowance" data-state={state} data-as-of={reading?.receivedAt}>
      <div className="allowance-head">
        <h4>Weekly allowance</h4>
        {reading && <span title="When the dashboard read Praxis usage state.">as of {clock(reading.receivedAt)}</span>}
      </div>
      {reading && failed && (
        <p className="allowance-warning" role="status">Usage state is unreachable. Showing the read from {clock(reading.receivedAt)}.</p>
      )}
      <ul className="allowance-providers">
        {providers.map((p) => {
          const measured = measuredToday(p.id, usage);
          return (
            <li key={p.id} className="allowance-provider" data-provider={p.id} data-meter={p.meter}>
              <div className="allowance-provider-head">
                <ProviderLogo provider={p.logo} size={14} />
                <span className="allowance-provider-name">{p.name}</span>
                {measured && <span className="allowance-measured" title={measured.title}>{measured.text}</span>}
              </div>
              {p.meter === "reported" ? (
                <ul className="allowance-windows">
                  {p.windows.map((w) => <WindowRow key={w.key} provider={p.name} window={w} asOf={reading?.receivedAt ?? 0} />)}
                </ul>
              ) : (
                <>
                  <div className="allowance-track allowance-track-empty" aria-hidden="true" />
                  <p className="allowance-note">
                    {p.meter === "unreported"
                      ? `No weekly meter reported${p.lastObservedAt ? ` (provider last heard from at ${clock(p.lastObservedAt)})` : ""}`
                      : state === "loading" ? "Reading the meter" : "Unknown: usage state is unreachable"}
                  </p>
                </>
              )}
            </li>
          );
        })}
      </ul>
      <div className="allowance-foot">
        <span className="allowance-legend" aria-hidden="true"><i className="allowance-legend-fill" /> used <i className="allowance-legend-tick" /> week elapsed</span>
        <Link href="/model-control">5-hour windows and holds →</Link>
      </div>
    </section>
  );
}
