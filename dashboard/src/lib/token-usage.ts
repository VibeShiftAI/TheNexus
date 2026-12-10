/** Daily measured throughput for the CLI seats and API providers. */
export type AntigravityTokens = { today: number; estimated: true } | {
  today: number | null;
  estimated: false;
  measuredTurns: number;
  missingTurns: number;
  /** Text-volume estimates for dispatches with no exact reading, excluded from totals. */
  estimatedTokens?: number;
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

export function antigravityDetail(reading: AntigravityTokens | null | undefined): string {
  if (!reading) return "No Antigravity token reading today";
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
