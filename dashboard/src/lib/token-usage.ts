/**
 * Why there is no Antigravity token signal at all: the Praxis token ledger
 * could not be read (app/api/token-usage/token-usage-service.ts says which way).
 */
export interface TokenSignalMissing {
  /** What is missing, as a clause ("no Praxis token ledger at /path"). */
  reason: string;
  /** What Robert can do, or what happens next, as a clause. */
  nextStep: string;
}

/**
 * Daily measured throughput for the CLI seats and API providers. The body's
 * `antigravity: null` is a different state from `signalMissing`: the ledger
 * was read and no Antigravity run is in it today.
 */
export type AntigravityTokens = { today: number; estimated: true } | {
  today: number | null;
  estimated: false;
  measuredTurns: number;
  missingTurns: number;
  /** Text-volume estimates for dispatches with no exact reading, excluded from totals. */
  estimatedTokens?: number;
} | {
  /** Unknown, not zero: whether anything ran cannot be read. */
  today: null;
  estimated: false;
  signalMissing: TokenSignalMissing;
};

export interface TokenDay {
  date: string;
  claudeCode: number;
  codex: number;
  local: number;
  cloud: number;
  antigravity?: number;
  total: number;
}

export interface TokenUsage {
  today: TokenDay;
  record: { date: string; total: number };
  days: TokenDay[];
  antigravity: AntigravityTokens | null;
  windowDays: number;
  computedAt: string;
}

export function fmtTokens(n: number | null | undefined): string {
  if (n == null) return 'Unknown';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(0)}k`;
  return String(n);
}

/** No measured Antigravity count today, in clauses: why, and what happens next or what to do. */
export interface AntigravityTokenGap {
  /** "idle": the ledger was read and nothing ran. "missing": the signal itself is missing. */
  kind: "idle" | "missing";
  reason: string;
  nextStep: string;
}

/** Why there is no measured Antigravity count today; null when there is one, or the usage has not loaded (undefined). */
export function antigravityTokenGap(reading: AntigravityTokens | null | undefined): AntigravityTokenGap | null {
  if (reading === undefined) return null;
  if (reading === null) {
    return { kind: "idle", reason: "no Antigravity run is recorded in Praxis's token ledger today", nextStep: "the next run is counted when Praxis records it" };
  }
  if ("signalMissing" in reading) return { kind: "missing", ...reading.signalMissing };
  return null;
}

const sentence = (clause: string) => `${clause.charAt(0).toUpperCase()}${clause.slice(1)}.`;

export function antigravityDetail(reading: AntigravityTokens | null | undefined): string {
  if (reading === undefined) return "Antigravity token count not loaded";
  const gap = antigravityTokenGap(reading);
  if (gap) {
    const why = gap.kind === "missing" ? `Antigravity tokens not read: ${gap.reason}.` : sentence(gap.reason);
    return `${why} ${sentence(gap.nextStep)}`;
  }
  // Unreachable (antigravityTokenGap answered both); narrows the type for what follows.
  if (reading === null || "signalMissing" in reading) return "";
  if (reading.estimated) return "Estimated from dispatch text volume. Excluded from daily totals.";
  return [
    `${reading.measuredTurns} Antigravity usage records measured`,
    `${reading.missingTurns} without a token reading`,
    ...(reading.estimatedTokens === undefined ? [] : [`~${fmtTokens(reading.estimatedTokens)} estimated dispatch tokens excluded from totals`]),
  ].join(". ");
}

export async function getTokenUsage(): Promise<TokenUsage> {
  const res = await fetch("/api/token-usage", { cache: "no-store" });
  if (!res.ok) throw new Error(`token-usage failed (${res.status})`);
  return res.json();
}
