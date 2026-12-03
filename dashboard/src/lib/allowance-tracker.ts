/**
 * Weekly allowance model for the Praxis Core tracker (bridge/allowance-tracker.tsx).
 *
 * Input is Praxis usage state (GET /api/usage-monitor/state): per provider
 * family, the meter readings the provider itself reported. A provider reports
 * a percentage of its allowance used and, usually, when the window resets. It
 * never reports a token cap, so nothing here turns a percentage into tokens.
 *
 * For each weekly reading this works out how far through the window the clock
 * is (from the provider's reset time and the window length), the time left,
 * and the gap between the two shares: used less than elapsed is under pace,
 * more is over. What the provider did not report stays unknown: no reset time
 * means no elapsed share, no time left and no pace; no weekly reading means
 * the provider is unreported, which is not zero use.
 */

export const WEEK_MINUTES = 7 * 24 * 60;
const MINUTE_MS = 60_000;
/**
 * A reading is stale once it is older than one percent of its window (100.8
 * minutes for a week): the bar is drawn in percent of the window, so past that
 * age the used share and the elapsed share on one bar were taken at moments
 * the bar itself can tell apart.
 */
export const STALE_WINDOW_SHARE = 1 / 100;

/** One provider meter reading, as Praxis reports it. */
export interface ReportedMeter {
  ts: number;
  windowMinutes: number | null;
  windowId?: string;
  windowLabel?: string;
  usedPercent: number;
  resetsAt: number | null;
}
export interface MeterFamily {
  rateLimits?: ReportedMeter[];
  lastObservedAt?: number | null;
}
export interface UsageMeterState {
  families?: { claude?: MeterFamily; codex?: MeterFamily; antigravity?: MeterFamily };
}

export type AllowanceProviderId = "claude" | "codex" | "antigravity";
export type Pace = "under" | "on" | "over" | "unknown";

export interface AllowanceWindow {
  key: string;
  label: string;
  /** The provider's own figure, unrounded. */
  usedPercent: number;
  /** When the provider says the window resets; null when it did not say. */
  resetsAt: number | null;
  /** When Praxis took this reading. */
  readAt: number;
  /** Share of the window gone at `asOf`, 0 to 100; null without a reset time. */
  elapsedPercent: number | null;
  msLeft: number | null;
  /** Used share minus elapsed share, rounded to whole percentage points; null when either is unknown. */
  pacePoints: number | null;
  /**
   * Which side of the week's pace the reading is on. "over" is the unrounded comparison (used share greater than the
   * elapsed share, by any margin), since that is what the warning colours go by; "under" is a whole point or more behind.
   */
  pace: Pace;
  /** The reading is older than STALE_WINDOW_SHARE of its window. */
  stale: boolean;
  /** The reported reset time has passed, so the reading describes the previous window. */
  expired: boolean;
}

/**
 * How a window's arc is coloured. brand: at or under pace, in the provider's
 * own colour. yellow and red: over pace. muted: the reading cannot be set
 * against the week (stale, no reset time, or the window has reset).
 */
export type AllowanceTone = "brand" | "yellow" | "red" | "muted";

/** The two over-pace colours. Chosen clear of every brand colour below, Claude's orange first: a pure yellow, and a red leaning to crimson. */
export const WARNING_COLORS = { yellow: "#FFE600", red: "#FF1744" } as const;
/** The colour of a reading that carries no pace. */
export const MUTED_COLOR = "#94A3B8";

export interface ProviderAllowance {
  id: AllowanceProviderId;
  name: string;
  /** Key into lib/provider-logos. */
  logo: string;
  /** The provider's brand colour, which its dial is drawn in at or under pace. */
  brand: string;
  /** reported: at least one weekly reading. unreported: usage state has none. unknown: usage state itself is missing. */
  meter: "reported" | "unreported" | "unknown";
  windows: AllowanceWindow[];
  lastObservedAt: number | null;
}

/** The three subscription providers, in the order the tracker lists them. */
const PROVIDERS: { id: AllowanceProviderId; name: string; logo: string; brand: string; lead?: string }[] = [
  // `lead` is the window listed first: the account-wide week for Claude, the
  // Gemini week for Antigravity (its own models). Codex reports one week.
  // `brand` comes from the vendor marks in public/brand:
  //   Claude: the one fill of claude-color.svg.
  //   Codex: codex.svg paints with currentColor, so it has no colour of its
  //     own; this is the colour the dashboard gives that mark (.dispatch-logo
  //     and .allowance-logo in globals.css).
  //   Antigravity: antigravity-color.svg blends several fills; this blue is
  //     the one under the body of the mark (the largest shape), and the only
  //     one of them that is neither a pace warning colour nor green.
  { id: "claude", name: "Claude", logo: "claude-code", brand: "#D97757", lead: "seven_day" },
  { id: "codex", name: "Codex", logo: "codex", brand: "#E2E8F0" },
  { id: "antigravity", name: "Antigravity", logo: "antigravity", brand: "#3186FF", lead: "gemini-weekly" },
];

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function weeklyWindow(meter: ReportedMeter, asOf: number): AllowanceWindow {
  const windowMs = WEEK_MINUTES * MINUTE_MS;
  const resetsAt = finite(meter.resetsAt) ? meter.resetsAt : null;
  const label = meter.windowLabel?.trim() || "weekly";
  const base = {
    key: meter.windowId ?? String(meter.windowMinutes),
    label: label.charAt(0).toUpperCase() + label.slice(1),
    usedPercent: meter.usedPercent,
    resetsAt,
    readAt: meter.ts,
    stale: asOf - meter.ts > windowMs * STALE_WINDOW_SHARE,
  };
  if (resetsAt === null) return { ...base, elapsedPercent: null, msLeft: null, pacePoints: null, pace: "unknown", expired: false };
  if (resetsAt <= asOf) return { ...base, elapsedPercent: null, msLeft: null, pacePoints: null, pace: "unknown", expired: true };
  const msLeft = resetsAt - asOf;
  // Scale elapsed milliseconds before dividing so an exact pace match survives the conversion to percent.
  const elapsedMs = Math.max(0, windowMs - msLeft);
  const elapsedPercent = (elapsedMs * 100) / windowMs;
  const pacePoints = Math.round(meter.usedPercent - elapsedPercent);
  return { ...base, elapsedPercent, msLeft, pacePoints, pace: meter.usedPercent > elapsedPercent ? "over" : pacePoints < 0 ? "under" : "on", expired: false };
}

/**
 * One entry per provider, always all three. `state` null means usage state
 * could not be read at all; `asOf` is when the dashboard received it.
 */
export function buildAllowance(state: UsageMeterState | null, asOf: number): ProviderAllowance[] {
  return PROVIDERS.map(({ id, name, logo, brand, lead }) => {
    if (!state) return { id, name, logo, brand, meter: "unknown" as const, windows: [], lastObservedAt: null };
    const family = state.families?.[id];
    const weekly = (family?.rateLimits ?? []).filter((m) => m.windowMinutes === WEEK_MINUTES && finite(m.usedPercent) && m.usedPercent >= 0 && finite(m.ts));
    const windows = weekly.map((m) => weeklyWindow(m, asOf));
    // Stable: the lead window first, the rest in the order the provider reported them.
    windows.sort((a, b) => Number(b.key === lead) - Number(a.key === lead));
    return { id, name, logo, brand, meter: windows.length ? ("reported" as const) : ("unreported" as const), windows, lastObservedAt: finite(family?.lastObservedAt) ? family.lastObservedAt : null };
  });
}

/**
 * How much of the room a window had at the pace line its overrun has taken:
 * (used - elapsed) / (100 - elapsed). 0 at or under pace, 1 when the allowance
 * is spent. null when the reading has no share of the week to set it against.
 */
export function overrunShare(window: Pick<AllowanceWindow, "usedPercent" | "elapsedPercent">): number | null {
  const { usedPercent: used, elapsedPercent: elapsed } = window;
  if (elapsed === null) return null;
  if (used >= 100) return 1;
  return Math.max(0, (used - elapsed) / (100 - elapsed));
}

/**
 * The colour a window's arc takes.
 *   - muted when the reading is stale, has no reset time, or its window has
 *     reset: none of those is a current reading against the week, so none of
 *     them warns;
 *   - red when the allowance is spent (100% or more);
 *   - brand at or under pace, by the unrounded figures: used share no greater
 *     than the share of the week gone;
 *   - over pace by any margin, a fraction of a point included: yellow while the lead over pace (used - elapsed) is no more
 *     than the allowance left (100 - used), red once it is more. On the dial
 *     that is the needle passing the midpoint between the pace pin and the end
 *     stop, which is overrunShare passing one half.
 */
export function allowanceTone(window: Pick<AllowanceWindow, "usedPercent" | "elapsedPercent" | "stale" | "expired">): AllowanceTone {
  const { usedPercent: used, elapsedPercent: elapsed } = window;
  if (window.expired || window.stale || elapsed === null) return "muted";
  if (used >= 100) return "red";
  if (used <= elapsed) return "brand";
  return used - elapsed > 100 - used ? "red" : "yellow";
}

/** A percentage to one decimal place: the most a person or a screen reader is given. */
export function roundPercent(value: number): number {
  return Math.round(value * 10) / 10;
}

/** The provider's percentage to one decimal place, without a trailing ".0". */
export function formatPercent(value: number): string {
  return `${roundPercent(value)}%`;
}

/** A duration as its two largest units: "3d 4h", "5h 12m", "42m", "<1m". */
export function formatSpan(ms: number): string {
  const days = Math.floor(ms / 86_400_000);
  const hours = Math.floor((ms % 86_400_000) / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / MINUTE_MS);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return minutes > 0 ? `${minutes}m` : "<1m";
}

export function paceLabel(window: Pick<AllowanceWindow, "pacePoints" | "pace">): string {
  const points = window.pacePoints;
  if (points === null) return "pace unknown";
  // Over pace by less than half a point rounds to no points; the label still says which side, as the colour does.
  if (points === 0) return window.pace === "over" ? "<1 pt over pace" : "on pace";
  return `${Math.abs(points)} ${Math.abs(points) === 1 ? "pt" : "pts"} ${points < 0 ? "under" : "over"} pace`;
}
