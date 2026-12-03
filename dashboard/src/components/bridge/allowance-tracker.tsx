/**
 * AllowanceTracker: the weekly token allowance instruments under the Praxis
 * Core orb. One dial each for Claude, Codex and Antigravity.
 *
 * How a dial reads (the drawing is the statement; the words are on hover,
 * focus and in the accessible text: the focused dial is described by its
 * whole reading, and each window's meter speaks the same as its value text):
 *   - the scale is a 270 degree arc with a graduation at every tenth. The
 *     needle, turning on the hub, points at the share of the main weekly
 *     allowance used, and the outer arc is filled clockwise up to it;
 *   - the pin on the rim stands at the share of the week gone. A needle short
 *     of the pin is under pace. A needle past it is over pace, and the fill
 *     between pin and needle is drawn wider, so the two differ in shape and
 *     position, not only in colour;
 *   - the figure in the window at the foot of the dial is the needle's
 *     reading, rounded;
 *   - a block at the end stop means the provider's figure is 100% or more;
 *   - each further weekly window is a thinner arc inside the first, with its
 *     own pin;
 *   - a stale reading keeps its figure but its fill is cut into segments and
 *     its needle is an outline; a window with no reported reset time has a
 *     dotted track and no pin; a window whose reset has passed has an
 *     outlined, empty track, no needle, and a reset glyph instead of a
 *     figure; a provider with no meter has a thin dashed ring and no scale,
 *     track or needle at all. None of these can pass for 0% used, which is a
 *     solid empty track with a pin on it and a solid needle on the zero stop.
 *
 * Providers report a percentage, not a token cap: the token count in the
 * detail is today's measured throughput (the Tokens today tile's source),
 * never an allotment. The model and its rules are in lib/allowance-tracker.ts;
 * the styles are the "Weekly allowance tracker" block in app/globals.css.
 * Shorter (5-hour) windows and usage holds are on the Model Control page.
 */
"use client";

import { useId } from "react";
import Link from "next/link";
import { History, RotateCcw } from "lucide-react";
import { ProviderLogo } from "@/components/bridge/provider-logo";
import { useTokenUsage } from "@/hooks/use-token-usage";
import { useUsageMeters } from "@/hooks/use-usage-meters";
import { buildAllowance, formatPercent, formatSpan, paceLabel, type AllowanceWindow, type ProviderAllowance } from "@/lib/allowance-tracker";
import { fmtTokens, type TokenUsage } from "@/lib/token-usage";

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const moment = (ms: number) => new Date(ms).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** Today's token count for a provider, with what kind of number it is. */
function measuredToday(id: ProviderAllowance["id"], usage: TokenUsage | null): Measured | null {
  if (!usage) return null;
  if (id === "antigravity") {
    // The agy CLI emits no token signal; the only figure is a text-volume estimate.
    return usage.antigravity
      ? { text: `~${fmtTokens(usage.antigravity.today)} estimated today`, note: "Antigravity reports no token counts. This is an estimate from text volume (characters / 4), not a measurement." }
      : null;
  }
  const tokens = id === "claude" ? usage.today.claudeCode : usage.today.codex;
  return { text: `${fmtTokens(tokens)} measured today`, note: `${tokens.toLocaleString()} tokens, measured from the CLI's own session logs. Not an allowance.` };
}

// ── dial geometry, in the SVG's own units (viewBox 0 0 80 68) ──
// The scale is a 270 degree arc, open at the bottom, running clockwise from
// lower left (0%) over the top to lower right (100%).
const VIEW_W = 80;
const VIEW_H = 68;
const CX = 40;
const CY = 40;
const START_DEG = 135;
const SWEEP_DEG = 270;
const LEAD = { r: 30, width: 6 };
/** Further weekly windows nest inside the lead arc at this pitch, down to MIN_INNER_R. */
const INNER = { r: 21, width: 3, pitch: 5 };
const MIN_INNER_R = 6;
/** Graduations: one at every tenth of the scale, outside the lead arc and clear of its over-pace flare. */
const TENTHS = 10;
const TICK = { from: LEAD.r + LEAD.width / 2 + 2.5, minor: 1.5, major: 2.5 };
/** The needle runs from a short tail behind the hub to just inside the lead arc. */
const NEEDLE = { tail: 5, tip: LEAD.r - LEAD.width / 2 - 1, base: 1.5, point: 0.5 };
const HUB_R = 3;

const n = (value: number) => value.toFixed(2);
function point(r: number, share: number): [number, number] {
  const a = ((START_DEG + SWEEP_DEG * share) * Math.PI) / 180;
  return [CX + r * Math.cos(a), CY + r * Math.sin(a)];
}
/** An arc of radius `r` between two shares (0 to 1) of the scale. */
function arc(r: number, from: number, to: number): string {
  const [x0, y0] = point(r, from);
  const [x1, y1] = point(r, to);
  return `M${n(x0)} ${n(y0)}A${r} ${r} 0 ${(to - from) * SWEEP_DEG > 180 ? 1 : 0} 1 ${n(x1)} ${n(y1)}`;
}

/** The scale's graduations: a longer one at each end and at the half. */
function Graduations() {
  return (
    <g className="allowance-ticks">
      {Array.from({ length: TENTHS + 1 }, (_, i) => {
        const major = i === 0 || i === TENTHS || i * 2 === TENTHS;
        const [x0, y0] = point(TICK.from, i / TENTHS);
        const [x1, y1] = point(TICK.from + (major ? TICK.major : TICK.minor), i / TENTHS);
        return <line key={i} className="allowance-tick" data-major={major ? "true" : undefined} x1={n(x0)} y1={n(y0)} x2={n(x1)} y2={n(y1)} />;
      })}
    </g>
  );
}

/** The needle for the main weekly window: drawn at the scale's zero angle, then turned to the share used, and stopped at the end of the scale. */
function Needle({ window: w }: { window: AllowanceWindow }) {
  const used = Math.min(100, w.usedPercent);
  return (
    <>
      <g className="allowance-needle" data-used={used} data-stale={String(w.stale)} style={{ transform: `rotate(${n(START_DEG + (SWEEP_DEG * used) / 100)}deg)` }}>
        <polygon className="allowance-needle-hand" points={`${CX - NEEDLE.tail},${CY - NEEDLE.base} ${CX + NEEDLE.tip},${CY - NEEDLE.point} ${CX + NEEDLE.tip},${CY + NEEDLE.point} ${CX - NEEDLE.tail},${CY + NEEDLE.base}`} />
      </g>
      <circle className="allowance-hub" cx={CX} cy={CY} r={HUB_R} />
    </>
  );
}

/** One weekly window as an arc: track, fill, over-pace flare, end-stop block and week pin. */
function WindowArc({ window: w, r, width, lead, maskId }: { window: AllowanceWindow; r: number; width: number; lead: boolean; maskId: string }) {
  const track = arc(r, 0, 1);
  if (w.expired) {
    // The reset time has passed: no fill, and an outlined track.
    return (
      <g className="allowance-arc" data-window={w.key} data-ring={lead ? "lead" : "inner"} data-pace="unknown" data-stale="true" data-expired="true">
        <path className="allowance-track allowance-track-hollow" d={track} strokeWidth={width} />
        <path className="allowance-track-core" d={track} strokeWidth={width - 2} />
      </g>
    );
  }
  const used = Math.min(100, w.usedPercent);
  const flare = w.pace === "over" && w.elapsedPercent !== null && used > w.elapsedPercent ? arc(r, w.elapsedPercent / 100, used / 100) : null;
  const [sx0, sy0] = point(r - width, 1);
  const [sx1, sy1] = point(r + width, 1);
  const mask = w.stale ? `url(#${maskId})` : undefined;
  return (
    <g className="allowance-arc" data-window={w.key} data-ring={lead ? "lead" : "inner"} data-pace={w.pace} data-spent={w.usedPercent >= 100 ? "true" : undefined} data-stale={String(w.stale)} data-reset={w.resetsAt === null ? "unreported" : "reported"}>
      {w.stale && (
        // A stale fill is cut into segments along the arc.
        <mask id={maskId} maskUnits="userSpaceOnUse" x={0} y={0} width={VIEW_W} height={VIEW_H}>
          <path d={track} fill="none" stroke="#fff" strokeWidth={width + 8} strokeDasharray="2.5 2.5" />
        </mask>
      )}
      <path className="allowance-track" d={track} strokeWidth={width} />
      <path className="allowance-fill" d={track} pathLength={100} strokeWidth={width} strokeDasharray={`${used} 100`} data-used={used} mask={mask} />
      {flare && <path className="allowance-over" d={flare} strokeWidth={width + 4} mask={mask} />}
      {w.usedPercent >= 100 && <path className="allowance-pegged" d={`M${n(sx0)} ${n(sy0)}L${n(sx1)} ${n(sy1)}`} strokeWidth={lead ? 4 : 3} />}
      {w.elapsedPercent !== null && (
        // Drawn at the scale's zero angle, then turned to the elapsed share of the week.
        <g className="allowance-pin" data-elapsed={w.elapsedPercent} style={{ transform: `rotate(${n(START_DEG + (SWEEP_DEG * w.elapsedPercent) / 100)}deg)` }}>
          <line className="allowance-pin-edge" x1={CX + r - width / 2 - 2.5} y1={CY} x2={CX + r + width / 2 + 2.5} y2={CY} />
          <line className="allowance-pin-stem" x1={CX + r - width / 2 - 2} y1={CY} x2={CX + r + width / 2 + 2} y2={CY} />
          {lead && <circle className="allowance-pin-head" cx={CX + r + width / 2 + 4} cy={CY} r={2.5} />}
        </g>
      )}
    </g>
  );
}

/**
 * The provider's percentage digit for digit, as it reported it. Only the
 * figure on the dial's face is rounded (formatPercent); the detail and the
 * accessible text give this one.
 */
const exactPercent = (w: AllowanceWindow) => `${w.usedPercent}%`;
const elapsedWords = (w: AllowanceWindow) => (w.elapsedPercent === null ? null : `${Math.round(w.elapsedPercent)}% of week`);
const leftWords = (w: AllowanceWindow) => (w.msLeft === null ? null : `${formatSpan(w.msLeft)} left`);

/**
 * One weekly window's reading as a single phrase: the meter's value text, and
 * that window's part of the description of the dial that takes focus.
 */
function windowWords(w: AllowanceWindow, asOf: number): string {
  const age = formatSpan(asOf - w.readAt);
  if (w.expired) {
    return `window reset, awaiting a reading for the new week, reset was due ${moment(w.resetsAt ?? asOf)}, the last reading (${exactPercent(w)}, ${age} ago) is from the window before it`;
  }
  const elapsed = elapsedWords(w);
  return [
    `${exactPercent(w)} used`,
    elapsed ? `${elapsed} elapsed` : "share of week unknown",
    w.resetsAt === null ? "reset time not reported" : `resets ${moment(w.resetsAt)}, ${leftWords(w)}`,
    paceLabel(w),
    `read ${moment(w.readAt)}`,
    w.stale ? `stale: read ${age} ago` : null,
  ].filter(Boolean).join(", ");
}

type Measured = { text: string; note: string };

/** The words for one weekly window, shown in the detail. Its meter speaks the same, and today's token count after it. */
function WindowDetail({ provider, window: w, asOf, measured }: { provider: string; window: AllowanceWindow; asOf: number; measured: Measured | null }) {
  const age = formatSpan(asOf - w.readAt);
  if (w.expired) {
    return (
      <div className="allowance-window" data-window={w.key} data-pace="unknown" data-stale="true" data-expired="true">
        <span className="allowance-label">{w.label}</span>
        <span className="allowance-stale">window reset</span>
        <span className="allowance-note">Awaiting a reading for the new week</span>
        <span className="allowance-previous">Reset was due {moment(w.resetsAt ?? asOf)}. The last reading ({exactPercent(w)}, {age} ago) is from the window before it.</span>
      </div>
    );
  }
  const used = exactPercent(w);
  const elapsed = elapsedWords(w);
  const left = leftWords(w);
  const pace = paceLabel(w);
  const words = windowWords(w, asOf);
  const spoken = measured ? `${words}; ${measured.text}: ${measured.note}` : words;
  return (
    <div
      className="allowance-window"
      data-window={w.key}
      data-pace={w.pace}
      data-spent={w.usedPercent >= 100 ? "true" : undefined}
      data-stale={String(w.stale)}
      role="meter"
      aria-label={`${provider} ${w.label.toLowerCase()} allowance used`}
      aria-valuemin={0}
      aria-valuemax={Math.max(100, w.usedPercent)}
      aria-valuenow={w.usedPercent}
      aria-valuetext={spoken}
    >
      <span className="allowance-label">{w.label}</span>
      <span className="allowance-used">{used} used</span>
      {elapsed && left && w.resetsAt !== null ? (
        <>
          <span className="allowance-elapsed">{elapsed}</span>
          <span className="allowance-pace">{pace}</span>
          <span className="allowance-reset">Resets {moment(w.resetsAt)}</span>
          <span className="allowance-left">{left}</span>
        </>
      ) : (
        <>
          <span className="allowance-unknown">reset time not reported</span>
          <span className="allowance-pace">{pace}</span>
        </>
      )}
      <span className="allowance-read">Read {moment(w.readAt)}</span>
      {w.stale && <span className="allowance-stale">stale · read {age} ago</span>}
    </div>
  );
}

function ProviderDial({ provider: p, asOf, loading, usage }: { provider: ProviderAllowance; asOf: number; loading: boolean; usage: TokenUsage | null }) {
  const measured = measuredToday(p.id, usage);
  // The dial is what takes focus, so the whole reading is its description: the
  // windows' words (kept out of sight, since a meter referenced directly would
  // give only its name), then the detail's own paragraphs, referenced in place.
  const uid = useId();
  const ids = { reading: `${uid}-reading`, note: `${uid}-note`, measured: `${uid}-measured`, cap: `${uid}-cap`, key: `${uid}-key` };
  const reported = p.meter === "reported";
  const describedBy = [reported ? ids.reading : ids.note, measured ? ids.measured : null, ids.cap, ids.key].filter(Boolean).join(" ");
  const lead = p.meter === "reported" ? p.windows[0] : null;
  const inner = p.windows.slice(1).map((w, i) => ({ w, r: INNER.r - INNER.pitch * i }));
  const drawn = inner.filter(({ r }) => r >= MIN_INNER_R);
  const undrawn = inner.length - drawn.length;
  // The figure sits in the scale's opening at the foot of the dial, which every arc leaves clear.
  const figure = lead && !lead.expired ? (
    <span className="allowance-figure" data-stale={String(lead.stale)}>
      {formatPercent(lead.usedPercent)}
      {lead.stale && <History size={9} aria-hidden="true" />}
    </span>
  ) : null;
  const centre = lead
    ? lead.expired ? <RotateCcw className="allowance-reset-glyph" size={14} /> : null
    : <span className="allowance-absent">{p.meter === "unreported" ? "no meter" : loading ? "…" : "?"}</span>;
  const status = lead
    ? lead.expired ? "awaiting read" : lead.msLeft === null ? "no reset time" : `${formatSpan(lead.msLeft)} left`
    : p.meter === "unreported" ? "not reported" : loading ? "reading" : "unreachable";
  return (
    <li className="allowance-provider" data-provider={p.id} data-meter={p.meter}>
      <div className="allowance-dial" tabIndex={0} role="group" aria-label={`${p.name} weekly allowance`} aria-describedby={describedBy}>
        {reported && <span className="allowance-reading" id={ids.reading} hidden>{p.windows.map((w) => `${w.label}: ${windowWords(w, asOf)}.`).join(" ")}</span>}
        <div className="allowance-face" aria-hidden="true">
          <div className="allowance-gauge">
            <svg viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} focusable="false">
              {lead ? (
                <>
                  <Graduations />
                  <WindowArc window={lead} r={LEAD.r} width={LEAD.width} lead maskId={`allowance-seg-${p.id}-0`} />
                  {drawn.map(({ w, r }, i) => <WindowArc key={w.key} window={w} r={r} width={INNER.width} lead={false} maskId={`allowance-seg-${p.id}-${i + 1}`} />)}
                  {/* Over the arcs. No needle for a window that has reset: there is no reading for the new week to point at. */}
                  {!lead.expired && <Needle window={lead} />}
                </>
              ) : (
                // No reading at all: a thin dashed ring, not a scale.
                <path className="allowance-track-none" d={arc(LEAD.r, 0, 1)} />
              )}
            </svg>
            {centre && <span className="allowance-center">{centre}</span>}
            {figure && <span className="allowance-readout">{figure}</span>}
          </div>
          <span className="allowance-nameplate">
            <span className="allowance-logo"><ProviderLogo provider={p.logo} size={12} /></span>
            <span className="allowance-provider-name">{p.name}</span>
          </span>
          <span className="allowance-status">{status}</span>
          {undrawn > 0 && <span className="allowance-more">+{undrawn} in detail</span>}
        </div>
        <div className="allowance-detail">
          <p className="allowance-detail-title">{p.name} · weekly allowance</p>
          {reported ? (
            p.windows.map((w) => <WindowDetail key={w.key} provider={p.name} window={w} asOf={asOf} measured={measured} />)
          ) : (
            <p className="allowance-note" id={ids.note}>
              {p.meter === "unreported"
                ? `No weekly meter reported${p.lastObservedAt ? ` (provider last heard from at ${clock(p.lastObservedAt)})` : ""}`
                : loading ? "Reading the meter" : "Unknown: usage state is unreachable"}
            </p>
          )}
          {measured && <p className="allowance-measured" id={ids.measured}><strong>{measured.text}</strong> <span>{measured.note}</span></p>}
          <p className="allowance-cap-note" id={ids.cap}>The provider reports a share used, never a token cap.</p>
          <p className="allowance-key" id={ids.key}>
            Needle and arc: share used. Pin: share of the week gone.
            {asOf > 0 && <> <span className="allowance-as-of">Usage state as of {clock(asOf)}.</span></>}
          </p>
        </div>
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
        <Link href="/model-control" title="Model Control: 5-hour windows and holds" aria-label="Model Control: 5-hour windows and holds">Model Control →</Link>
      </div>
      {reading && failed && (
        <p className="allowance-warning" role="status">Usage state is unreachable. Showing the read from {clock(reading.receivedAt)}.</p>
      )}
      <ul className="allowance-providers">
        {providers.map((p) => <ProviderDial key={p.id} provider={p} asOf={reading?.receivedAt ?? 0} loading={state === "loading"} usage={usage} />)}
      </ul>
    </section>
  );
}
