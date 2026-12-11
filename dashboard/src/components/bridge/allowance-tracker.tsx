/**
 * AllowanceTracker: the weekly token allowance instruments under the Praxis
 * Core orb. One dial each for Claude, Codex and Antigravity.
 *
 * How a dial reads (the drawing is the statement; the figures are on hover,
 * focus and in the accessible text: the focused dial is described by its
 * whole reading, and each window's meter speaks the same as its value text):
 *   - the scale is a 270 degree arc with a graduation at every tenth. The
 *     needle, turning on the hub, points at the share of the main weekly
 *     allowance used, and the outer arc is filled clockwise up to it;
 *   - the pin on the rim stands at the share of the week gone. A needle short
 *     of the pin is under pace. A needle past it is over pace, and the fill
 *     between pin and needle is drawn wider, so the two differ in shape and
 *     position, not only in colour;
 *   - at or under pace the arc is in the provider's brand colour. Over pace
 *     it is yellow, then red (lib/allowance-tracker.ts allowanceTone has the
 *     rule), and the figure's window takes the same colour;
 *   - the figure in the window at the foot of the dial is the needle's
 *     reading;
 *   - a block at the end stop means the provider's figure is 100% or more;
 *   - each further weekly window is a thinner arc inside the first, with its
 *     own pin;
 *   - a stale reading keeps its figure but its fill is cut into segments and
 *     its needle is an outline; a window with no reported reset time has a
 *     dotted track and no pin; a window whose reset has passed has an
 *     outlined, empty track, no needle, and a reset glyph instead of a
 *     figure; a provider with no meter has a thin dashed ring and no scale,
 *     track or needle at all. These are drawn muted and never in a warning
 *     colour. None of them can pass for 0% used, which is a solid empty track
 *     with a pin on it and a solid needle on the zero stop.
 *
 * The dial holds its shape without its stylesheet. Its size, the row the
 * three stand in, and every stroke and fill are attributes and inline styles
 * here, and the detail is kept out of sight by the `hidden` attribute, which
 * this component lifts on hover and focus. The "Weekly allowance tracker"
 * block in app/globals.css adds only type, the detail's box and its place,
 * and the easing of the hands. (On 2026-12-03 a stale stylesheet chunk drew
 * these dials as page-wide black discs over all of their detail text.)
 *
 * Providers report a percentage, not a token cap: the token count in the
 * detail is today's throughput (the Tokens today tile's source), never an
 * allotment. The model and its rules are in lib/allowance-tracker.ts.
 * Shorter (5-hour) windows and usage holds are on the Model Control page.
 */
"use client";

import { useId, useState, type CSSProperties } from "react";
import Link from "next/link";
import { History, RotateCcw } from "lucide-react";
import { ProviderLogo } from "@/components/bridge/provider-logo";
import { useTokenUsage } from "@/hooks/use-token-usage";
import { useUsageMeters } from "@/hooks/use-usage-meters";
import { MUTED_COLOR, WARNING_COLORS, allowanceTone, buildAllowance, formatPercent, formatSpan, paceLabel, roundPercent, type AllowanceTone, type AllowanceWindow, type ProviderAllowance } from "@/lib/allowance-tracker";
import { antigravityTokenGap, fmtTokens, type TokenUsage } from "@/lib/token-usage";

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const moment = (ms: number) => new Date(ms).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

type Measured = { label: string; figure: string };

/** Today's token count for a provider, under a label that says what kind of number it is. */
function measuredToday(id: ProviderAllowance["id"], usage: TokenUsage | null): Measured | null {
  if (!usage) return null;
  if (id === "antigravity") {
    const reading = usage.antigravity;
    // No count to show: measuredGap says why and what comes next.
    if (!reading || "signalMissing" in reading) return null;
    if (reading.estimated) return { label: "Estimated today", figure: `~${fmtTokens(reading.today)}` };
    return { label: "Measured today", figure: `${fmtTokens(reading.today)}${reading.missingTurns ? ` (${reading.missingTurns} without readings)` : ""}` };
  }
  return { label: "Tokens today", figure: fmtTokens(id === "claude" ? usage.today.claudeCode : usage.today.codex) };
}

/**
 * When the Antigravity dial has no count for today, why and what comes next,
 * as fragments in the detail's own idiom (it carries figures and labels, not
 * sentences): no run recorded today, or no token signal to read.
 */
function measuredGap(id: ProviderAllowance["id"], usage: TokenUsage | null): { kind: "idle" | "missing"; text: string } | null {
  if (id !== "antigravity" || !usage) return null;
  const gap = antigravityTokenGap(usage.antigravity);
  if (!gap) return null;
  return { kind: gap.kind, text: `${gap.kind === "missing" ? "tokens not read · " : ""}${gap.reason} · ${gap.nextStep}` };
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

// ── size and paint, stated here so they hold with no stylesheet ──
/** The widest a dial is drawn, whatever the width of what holds it: 1.2 times the 80-unit drawing. A narrower column shrinks it. */
const DIAL_MAX_PX = 96;
/** The panel's own dark, for outlines and the figure's window; and the light the hands are drawn in. */
const INK = "#020617";
const HAND = "#F8FAFC";
const PAINT = { track: "#1E293B", dotted: "#475569", hollow: "#64748B", hollowCore: "#0B1220", tick: "#475569", tickMajor: "#94A3B8", figure: "#E2E8F0", figureStale: "#CBD5E1" };
/** The hands turn about the dial's centre. */
const TURN_ORIGIN = `${CX}px ${CY}px`;
const turned = (share: number): CSSProperties => ({ transform: `rotate(${n(START_DEG + SWEEP_DEG * share)}deg)`, transformOrigin: TURN_ORIGIN });
const STYLE = {
  // As wide as the column that holds it, so the row is the same with and without the stylesheet.
  tracker: { width: "100%", fontSize: 10, lineHeight: 1.4 },
  // One row of three, however wide the tracker is.
  row: { position: "relative", display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", listStyle: "none", margin: "4px 0 0", padding: 0 },
  face: { display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center" },
  gauge: { position: "relative", width: "100%", maxWidth: DIAL_MAX_PX },
  svg: { display: "block", width: "100%", height: "auto", overflow: "visible" },
  // Centred on the arcs' centre, CY of VIEW_H down the dial.
  centre: { position: "absolute", left: "50%", top: `${(CY / VIEW_H) * 100}%`, transform: "translate(-50%, -50%)", display: "grid", justifyItems: "center", whiteSpace: "nowrap" },
  // The figure's window, in the scale's opening: centred 60 of VIEW_H down the dial.
  readout: { position: "absolute", left: "50%", top: `${(60 / VIEW_H) * 100}%`, transform: "translate(-50%, -50%)", display: "grid" },
} satisfies Record<string, CSSProperties>;

const toneColor = (tone: AllowanceTone, brand: string) => (tone === "brand" ? brand : tone === "muted" ? MUTED_COLOR : WARNING_COLORS[tone]);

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
        return <line key={i} className="allowance-tick" data-major={major ? "true" : undefined} x1={n(x0)} y1={n(y0)} x2={n(x1)} y2={n(y1)} fill="none" stroke={major ? PAINT.tickMajor : PAINT.tick} strokeWidth={major ? 1 : 0.75} />;
      })}
    </g>
  );
}

/** The needle for the main weekly window: drawn at the scale's zero angle, then turned to the share used, and stopped at the end of the scale. A stale reading's needle is an outline. */
function Needle({ window: w }: { window: AllowanceWindow }) {
  const used = Math.min(100, w.usedPercent);
  return (
    <>
      <g className="allowance-needle" data-used={used} data-stale={String(w.stale)} style={turned(used / 100)}>
        <polygon className="allowance-needle-hand" points={`${CX - NEEDLE.tail},${CY - NEEDLE.base} ${CX + NEEDLE.tip},${CY - NEEDLE.point} ${CX + NEEDLE.tip},${CY + NEEDLE.point} ${CX - NEEDLE.tail},${CY + NEEDLE.base}`} fill={w.stale ? INK : HAND} stroke={w.stale ? HAND : INK} strokeWidth={0.75} strokeLinejoin="round" />
      </g>
      <circle className="allowance-hub" cx={CX} cy={CY} r={HUB_R} fill={INK} stroke={HAND} strokeWidth={1.5} />
    </>
  );
}

/** One weekly window as an arc: track, fill, over-pace flare, end-stop block and week pin. */
function WindowArc({ window: w, r, width, lead, maskId, brand }: { window: AllowanceWindow; r: number; width: number; lead: boolean; maskId: string; brand: string }) {
  const track = arc(r, 0, 1);
  const tone = allowanceTone(w);
  if (w.expired) {
    // The reset time has passed: no fill, and an outlined track (the core stroke hollows it out).
    return (
      <g className="allowance-arc" data-window={w.key} data-ring={lead ? "lead" : "inner"} data-pace="unknown" data-tone={tone} data-stale="true" data-expired="true">
        <path className="allowance-track allowance-track-hollow" d={track} fill="none" stroke={PAINT.hollow} strokeWidth={width} strokeDasharray="4 2" />
        <path className="allowance-track-core" d={track} fill="none" stroke={PAINT.hollowCore} strokeWidth={width - 2} />
      </g>
    );
  }
  const used = Math.min(100, w.usedPercent);
  const flare = w.pace === "over" && w.elapsedPercent !== null && used > w.elapsedPercent ? arc(r, w.elapsedPercent / 100, used / 100) : null;
  const [sx0, sy0] = point(r - width, 1);
  const [sx1, sy1] = point(r + width, 1);
  const mask = w.stale ? `url(#${maskId})` : undefined;
  const color = toneColor(tone, brand);
  // No reported reset time: the scale has no week on it, so the track is dotted and carries no pin.
  const unreported = w.resetsAt === null;
  return (
    <g className="allowance-arc" data-window={w.key} data-ring={lead ? "lead" : "inner"} data-pace={w.pace} data-tone={tone} data-spent={w.usedPercent >= 100 ? "true" : undefined} data-stale={String(w.stale)} data-reset={unreported ? "unreported" : "reported"}>
      {w.stale && (
        // A stale fill is cut into segments along the arc.
        <mask id={maskId} maskUnits="userSpaceOnUse" x={0} y={0} width={VIEW_W} height={VIEW_H}>
          <path d={track} fill="none" stroke="#fff" strokeWidth={width + 8} strokeDasharray="2.5 2.5" />
        </mask>
      )}
      <path className="allowance-track" d={track} fill="none" stroke={unreported ? PAINT.dotted : PAINT.track} strokeWidth={width} strokeDasharray={unreported ? "1 2.5" : undefined} />
      <path className="allowance-fill" d={track} pathLength={100} fill="none" stroke={color} strokeWidth={width} strokeDasharray={`${used} 100`} data-used={used} mask={mask} />
      {/* Use beyond the week's pace: the same colour, wider than the track. */}
      {flare && <path className="allowance-over" d={flare} fill="none" stroke={color} strokeWidth={width + 4} mask={mask} />}
      {/* At or past 100%: a block on the end stop, across the track. */}
      {w.usedPercent >= 100 && <path className="allowance-pegged" d={`M${n(sx0)} ${n(sy0)}L${n(sx1)} ${n(sy1)}`} fill="none" stroke={color} strokeWidth={lead ? 4 : 3} />}
      {w.elapsedPercent !== null && (
        // Drawn at the scale's zero angle, then turned to the elapsed share of the week. Outlined in the panel's dark so it reads on the fill and off it.
        <g className="allowance-pin" data-elapsed={w.elapsedPercent} style={turned(w.elapsedPercent / 100)}>
          <line className="allowance-pin-edge" x1={CX + r - width / 2 - 2.5} y1={CY} x2={CX + r + width / 2 + 2.5} y2={CY} fill="none" stroke={INK} strokeWidth={4} />
          <line className="allowance-pin-stem" x1={CX + r - width / 2 - 2} y1={CY} x2={CX + r + width / 2 + 2} y2={CY} fill="none" stroke={HAND} strokeWidth={2} />
          {lead && <circle className="allowance-pin-head" cx={CX + r + width / 2 + 4} cy={CY} r={2.5} fill={HAND} stroke={INK} strokeWidth={1} />}
        </g>
      )}
    </g>
  );
}

const elapsedWords = (w: AllowanceWindow) => (w.elapsedPercent === null ? null : `${Math.round(w.elapsedPercent)}% of week`);
const leftWords = (w: AllowanceWindow) => (w.msLeft === null ? null : `${formatSpan(w.msLeft)} left`);

/**
 * One weekly window's reading as a run of figures and labels: the meter's
 * value text, and that window's part of the description of the dial that
 * takes focus. Percentages are to one decimal place at most.
 */
function windowWords(w: AllowanceWindow, asOf: number): string {
  const age = formatSpan(asOf - w.readAt);
  if (w.expired) return `window reset, awaiting read, due ${moment(w.resetsAt ?? asOf)}, previous window ${formatPercent(w.usedPercent)}, ${age} ago`;
  return [
    `${formatPercent(w.usedPercent)} used`,
    ...(w.resetsAt === null ? ["no reset time", paceLabel(w)] : [elapsedWords(w), paceLabel(w), `resets ${moment(w.resetsAt)}`, leftWords(w)]),
    w.stale ? `stale, read ${age} ago` : null,
  ].filter(Boolean).join(", ");
}

/** The figures for one weekly window, shown in the detail. Its meter speaks the same. */
function WindowDetail({ provider, window: w, asOf }: { provider: string; window: AllowanceWindow; asOf: number }) {
  const age = formatSpan(asOf - w.readAt);
  if (w.expired) {
    return (
      <div className="allowance-window" data-window={w.key} data-pace="unknown" data-stale="true" data-expired="true">
        <span className="allowance-label">{w.label}</span>
        <span className="allowance-stale">window reset</span>
        <span className="allowance-due">Due {moment(w.resetsAt ?? asOf)}</span>
        <span className="allowance-awaiting">awaiting read</span>
        <span className="allowance-previous-label">previous window</span>
        <span className="allowance-previous">{formatPercent(w.usedPercent)} · {age} ago</span>
      </div>
    );
  }
  const shown = roundPercent(w.usedPercent);
  const elapsed = elapsedWords(w);
  const left = leftWords(w);
  const pace = paceLabel(w);
  return (
    <div
      className="allowance-window"
      data-window={w.key}
      data-pace={w.pace}
      data-tone={allowanceTone(w)}
      data-spent={w.usedPercent >= 100 ? "true" : undefined}
      data-stale={String(w.stale)}
      role="meter"
      aria-label={`${provider} ${w.label.toLowerCase()} allowance used`}
      aria-valuemin={0}
      aria-valuemax={Math.max(100, shown)}
      aria-valuenow={shown}
      aria-valuetext={windowWords(w, asOf)}
    >
      <span className="allowance-label">{w.label}</span>
      <span className="allowance-used">{formatPercent(w.usedPercent)} used</span>
      {elapsed && left && w.resetsAt !== null ? (
        <>
          <span className="allowance-elapsed">{elapsed}</span>
          <span className="allowance-pace">{pace}</span>
          <span className="allowance-reset">Resets {moment(w.resetsAt)}</span>
          <span className="allowance-left">{left}</span>
        </>
      ) : (
        <>
          <span className="allowance-unknown">no reset time</span>
          <span className="allowance-pace">{pace}</span>
        </>
      )}
      {w.stale && <span className="allowance-stale">stale · read {age} ago</span>}
    </div>
  );
}

function ProviderDial({ provider: p, asOf, loading, usage }: { provider: ProviderAllowance; asOf: number; loading: boolean; usage: TokenUsage | null }) {
  const measured = measuredToday(p.id, usage);
  const gap = measuredGap(p.id, usage);
  // The detail is out of sight (the `hidden` attribute) until a pointer that hovers is on the dial or the dial has
  // focus. A touch does not count as hovering: a touch screen reports a pointer entering on a tap and none leaving,
  // which would hold the detail open after focus had left. There a tap focuses the dial, and a tap elsewhere takes
  // the focus away.
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const open = hovered || focused;
  // The dial is what takes focus, so the whole reading is its description: the
  // windows' figures (a span of their own, since a meter referenced directly
  // would give only its name), then today's tokens, referenced in place.
  const uid = useId();
  const ids = { reading: `${uid}-reading`, note: `${uid}-note`, measured: `${uid}-measured`, gap: `${uid}-gap` };
  const reported = p.meter === "reported";
  const describedBy = [reported ? ids.reading : ids.note, measured ? ids.measured : null, gap ? ids.gap : null].filter(Boolean).join(" ");
  const lead = p.meter === "reported" ? p.windows[0] : null;
  const inner = p.windows.slice(1).map((w, i) => ({ w, r: INNER.r - INNER.pitch * i }));
  const drawn = inner.filter(({ r }) => r >= MIN_INNER_R);
  const undrawn = inner.length - drawn.length;
  // The figure sits in the scale's opening at the foot of the dial, which every arc leaves clear. Over pace its
  // window takes the arc's warning colour, with the figure in the panel's dark.
  const tone = lead ? allowanceTone(lead) : "muted";
  const warned = tone === "yellow" || tone === "red";
  const figure = lead && !lead.expired ? (
    <span className="allowance-figure" data-stale={String(lead.stale)} data-tone={tone} style={{ display: "inline-flex", alignItems: "center", gap: 2, padding: "0 3px", borderRadius: 3, whiteSpace: "nowrap", background: warned ? WARNING_COLORS[tone] : INK, color: warned ? INK : lead.stale ? PAINT.figureStale : PAINT.figure }}>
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
      <div
        className="allowance-dial"
        tabIndex={0}
        role="group"
        aria-label={`${p.name} weekly allowance`}
        aria-describedby={describedBy}
        data-open={open ? "true" : "false"}
        onPointerEnter={(event) => { if (event.pointerType !== "touch") setHovered(true); }}
        onPointerLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
      >
        {reported && <span className="allowance-reading" id={ids.reading} hidden>{p.windows.map((w) => `${w.label}: ${windowWords(w, asOf)}`).join("; ")}</span>}
        <div className="allowance-face" aria-hidden="true" style={STYLE.face}>
          <div className="allowance-gauge" style={STYLE.gauge}>
            <svg viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} width={VIEW_W} height={VIEW_H} focusable="false" style={STYLE.svg}>
              {lead ? (
                <>
                  <Graduations />
                  <WindowArc window={lead} r={LEAD.r} width={LEAD.width} lead maskId={`allowance-seg-${p.id}-0`} brand={p.brand} />
                  {drawn.map(({ w, r }, i) => <WindowArc key={w.key} window={w} r={r} width={INNER.width} lead={false} maskId={`allowance-seg-${p.id}-${i + 1}`} brand={p.brand} />)}
                  {/* Over the arcs. No needle for a window that has reset: there is no reading for the new week to point at. */}
                  {!lead.expired && <Needle window={lead} />}
                </>
              ) : (
                // No reading at all: a thin dashed ring, not a scale.
                <path className="allowance-track-none" d={arc(LEAD.r, 0, 1)} fill="none" stroke={PAINT.dotted} strokeWidth={1} strokeDasharray="2 3" />
              )}
            </svg>
            {centre && <span className="allowance-center" style={STYLE.centre}>{centre}</span>}
            {figure && <span className="allowance-readout" style={STYLE.readout}>{figure}</span>}
          </div>
          <span className="allowance-nameplate">
            <span className="allowance-logo"><ProviderLogo provider={p.logo} size={12} /></span>
            <span className="allowance-provider-name">{p.name}</span>
          </span>
          <span className="allowance-status">{status}</span>
          {undrawn > 0 && <span className="allowance-more">+{undrawn} in detail</span>}
        </div>
        <div className="allowance-detail" hidden={!open}>
          <p className="allowance-detail-title">{p.name}</p>
          {reported ? (
            p.windows.map((w) => <WindowDetail key={w.key} provider={p.name} window={w} asOf={asOf} />)
          ) : (
            <p className="allowance-note" id={ids.note}>
              {p.meter === "unreported"
                ? `no weekly meter${p.lastObservedAt ? ` · last heard ${clock(p.lastObservedAt)}` : ""}`
                : loading ? "reading meter" : "usage state unreachable"}
            </p>
          )}
          {measured && <p className="allowance-measured" id={ids.measured}><span>{measured.label}</span> <strong>{measured.figure}</strong></p>}
          {gap && <p className="allowance-measured-gap" id={ids.gap} data-measured-gap={gap.kind}>{gap.text}</p>}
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
    <section className="allowance-tracker" aria-label="Weekly token allowance" data-state={state} data-as-of={reading?.receivedAt} style={STYLE.tracker}>
      <div className="allowance-head">
        <h4>Weekly allowance</h4>
        <Link href="/model-control" title="Model Control: 5-hour windows and holds" aria-label="Model Control: 5-hour windows and holds">Model Control →</Link>
      </div>
      {reading && failed && (
        <p className="allowance-warning" role="status">Usage state is unreachable. Showing the read from {clock(reading.receivedAt)}.</p>
      )}
      <ul className="allowance-providers" style={STYLE.row}>
        {providers.map((p) => <ProviderDial key={p.id} provider={p} asOf={reading?.receivedAt ?? 0} loading={state === "loading"} usage={usage} />)}
      </ul>
    </section>
  );
}
