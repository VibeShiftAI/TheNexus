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
  /** Used share minus elapsed share, in whole percentage points; null when either is unknown. */
  pacePoints: number | null;
  pace: Pace;
  /** The reading is older than STALE_WINDOW_SHARE of its window. */
  stale: boolean;
  /** The reported reset time has passed, so the reading describes the previous window. */
  expired: boolean;
}

export interface ProviderAllowance {
  id: AllowanceProviderId;
  name: string;
  /** Key into lib/provider-logos. */
  logo: string;
  /** reported: at least one weekly reading. unreported: usage state has none. unknown: usage state itself is missing. */
  meter: "reported" | "unreported" | "unknown";
  windows: AllowanceWindow[];
  lastObservedAt: number | null;
}

/** The three subscription providers, in the order the tracker lists them. */
const PROVIDERS: { id: AllowanceProviderId; name: string; logo: string; lead?: string }[] = [
  // `lead` is the window listed first: the account-wide week for Claude, the
  // Gemini week for Antigravity (its own models). Codex reports one week.
  { id: "claude", name: "Claude", logo: "claude-code", lead: "seven_day" },
  { id: "codex", name: "Codex", logo: "codex" },
  { id: "antigravity", name: "Antigravity", logo: "antigravity", lead: "gemini-weekly" },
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
  const elapsedPercent = Math.min(100, Math.max(0, (1 - (resetsAt - asOf) / windowMs) * 100));
  const pacePoints = Math.round(meter.usedPercent - elapsedPercent);
  return { ...base, elapsedPercent, msLeft: resetsAt - asOf, pacePoints, pace: pacePoints < 0 ? "under" : pacePoints > 0 ? "over" : "on", expired: false };
}

/**
 * One entry per provider, always all three. `state` null means usage state
 * could not be read at all; `asOf` is when the dashboard received it.
 */
export function buildAllowance(state: UsageMeterState | null, asOf: number): ProviderAllowance[] {
  return PROVIDERS.map(({ id, name, logo, lead }) => {
    if (!state) return { id, name, logo, meter: "unknown" as const, windows: [], lastObservedAt: null };
    const family = state.families?.[id];
    const weekly = (family?.rateLimits ?? []).filter((m) => m.windowMinutes === WEEK_MINUTES && finite(m.usedPercent) && m.usedPercent >= 0 && finite(m.ts));
    const windows = weekly.map((m) => weeklyWindow(m, asOf));
    // Stable: the lead window first, the rest in the order the provider reported them.
    windows.sort((a, b) => Number(b.key === lead) - Number(a.key === lead));
    return { id, name, logo, meter: windows.length ? ("reported" as const) : ("unreported" as const), windows, lastObservedAt: finite(family?.lastObservedAt) ? family.lastObservedAt : null };
  });
}

/** The provider's percentage to one decimal place, without a trailing ".0". */
export function formatPercent(value: number): string {
  return `${Math.round(value * 10) / 10}%`;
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

export function paceLabel(window: Pick<AllowanceWindow, "pacePoints">): string {
  const points = window.pacePoints;
  if (points === null) return "pace unknown";
  if (points === 0) return "on pace";
  return `${Math.abs(points)} ${Math.abs(points) === 1 ? "pt" : "pts"} ${points < 0 ? "under" : "over"} pace`;
}
