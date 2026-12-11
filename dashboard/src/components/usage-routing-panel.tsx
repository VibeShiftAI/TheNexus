"use client";

/**
 * Usage & Routing panel — quota runway per model family plus the model
 * router's recent decisions. Data comes from Praxis's usage monitor via the
 * /api/usage-monitor node proxy, so it works identically at home and through
 * the tunnel.
 */

import { Fragment, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { untilLabel } from "@/lib/model-status";
import { executorLabel } from "@/lib/cli-lane";
import { formatWhen } from "@/lib/local-model";
import { useLiveRefetch } from "@/components/live-board-state";
import { Activity, Gauge, Loader2, RefreshCw, Route } from "lucide-react";
import {
    getUsageMonitorState,
    type UsageFamilyState,
    type UsageRateLimit,
    type UsageMonitorState,
} from "@/lib/nexus";

/** The Antigravity family: readings, how the last `agy usage --json` check went, and the nearest quota signal. */
type AntigravityQuotaFamily = NonNullable<UsageMonitorState["families"]["antigravity"]>;

// Praxis runs `agy usage --json` every 30 seconds (Praxis src/usage/usage-alerts.ts
// startUsageAlerts, USAGE_SCAN_INTERVAL_MS = 30s), so a minute covers two checks.
const AGY_RECHECK = "Praxis checks again every 30 seconds";
const AGY_TERMINAL_STEP = "run agy usage --json in Terminal on the Mac running Praxis to see the CLI's own answer";
// The sentence Praxis puts in meterNote when there is no current reading (Praxis
// src/usage/usage-monitor.ts getUsageReport). The headline below says the same with its cause.
const PRAXIS_NO_METER_SENTENCE = "No current provider percentage or used-and-limit figure. No early warning is available.";

/**
 * Why there is no Antigravity quota reading, and what happens next or what Robert can do. `time` is when the last
 * check ran, as the headline words it, so the note can keep it on one line.
 */
function antigravityQuotaGap(family: AntigravityQuotaFamily | undefined): { headline: string; next: string; time?: string } {
    if (!family) {
        return {
            headline: "Antigravity quota not reported: the usage state Praxis sent has no Antigravity section.",
            next: "Praxis builds that section from agy usage --json; restart Praxis if it is running a build from before Antigravity quota support.",
        };
    }
    const when = family.lastAttemptAt ? formatWhen(new Date(family.lastAttemptAt).toISOString()) : "";
    const at = when ? ` (${when})` : "";
    const signal = family.nearestSignal ? ` Until a figure arrives, the nearest quota signal is ${family.nearestSignal}.` : "";
    switch (family.probeStatus) {
        case "unavailable":
            return {
                headline: `Antigravity quota unavailable: the last agy usage --json check failed${at}.`,
                next: `${AGY_RECHECK}; if this stays, ${AGY_TERMINAL_STEP}.${signal}`,
                time: when,
            };
        case "reported":
            return {
                headline: `Antigravity quota not measured: agy usage --json answered${at} without a current percentage or used-and-limit figure, so there is no early warning.`,
                next: `${AGY_RECHECK}.${signal}`,
                time: when,
            };
        case "unobserved":
            return {
                headline: "Antigravity quota not read yet: Praxis has no agy usage --json result on record.",
                next: `${AGY_RECHECK} while it runs; if nothing shows within a minute, ${AGY_TERMINAL_STEP}.${signal}`,
            };
        default:
            return {
                headline: "Antigravity quota unavailable: Praxis sent no reading and no check status.",
                next: `To see whether the CLI reports a quota, ${AGY_TERMINAL_STEP}.${signal}`,
            };
    }
}

const AGY_USAGE_COMMAND = "agy usage --json";

/**
 * A note line with the agy command set as code and `time` (when given) set in a span, neither of which breaks across
 * lines: a browser may end a line after a hyphen in the command ("agy usage --" then "json") or at the space before
 * the time's AM or PM.
 */
function NoteText({ text, time }: { text: string; time?: string }) {
    return text.split(AGY_USAGE_COMMAND).map((part, i) => (
        <Fragment key={i}>
            {i > 0 && <code className="whitespace-nowrap rounded bg-slate-900/80 px-1 font-mono text-[11px] text-slate-200">{AGY_USAGE_COMMAND}</code>}
            {time ? part.split(time).map((piece, j) => (
                <Fragment key={j}>
                    {j > 0 && <span className="whitespace-nowrap">{time}</span>}
                    {piece}
                </Fragment>
            )) : part}
        </Fragment>
    ));
}

function AntigravityQuotaGap({ family }: { family: AntigravityQuotaFamily | undefined }) {
    const { headline, next, time } = antigravityQuotaGap(family);
    // Praxis's other notes (a quota refusal and its reset) stay visible.
    const otherNotes = family?.meterNote?.replace(PRAXIS_NO_METER_SENTENCE, "").trim();
    return (
        <div data-quota-gap={family ? family.probeStatus ?? "no-status" : "no-section"} className="mt-2 space-y-1 text-xs">
            <p className="text-slate-300"><NoteText text={headline} time={time} /></p>
            <p className="text-slate-400"><NoteText text={next} /></p>
            {otherNotes ? <p className="text-amber-400">{otherNotes}</p> : null}
        </div>
    );
}

function formatTokens(n: number): string {
    if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
    return `${n}`;
}

function windowLabel(minutes: number): string {
    if (minutes >= 10080) return "weekly";
    if (minutes >= 240 && minutes <= 360) return "5h";
    return `${Math.round(minutes / 60)}h`;
}

function QuotaWindows({ windows, now }: { windows: UsageRateLimit[]; now: number }) {
    return windows.map((rl) => (
        <div key={rl.windowId ?? rl.windowMinutes} className="mt-2">
            <div className="mb-1 flex justify-between text-xs text-slate-400">
                <span>{rl.windowLabel ?? (rl.windowMinutes === null ? "Provider" : windowLabel(rl.windowMinutes))} quota ({rl.planType ?? "plan"})</span>
                <span>
                    {rl.quotaState === "exhausted" ? "Exhausted" : `${rl.usedPercent.toLocaleString(undefined, { maximumFractionDigits: 1 })}% used`}
                    {rl.resetsAt ? ` · resets ${untilLabel(rl.resetsAt, now)}` : " · reset time unavailable"}
                </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded bg-slate-800">
                <div
                    className={`h-full ${rl.usedPercent >= 85 ? "bg-red-500" : rl.usedPercent >= 60 ? "bg-amber-500" : "bg-emerald-500"}`}
                    style={{ width: `${Math.min(100, rl.usedPercent)}%` }}
                />
            </div>
        </div>
    ));
}

/**
 * Coverage of a family's daily cost aggregate: how many of today's events
 * carried a price. Praxis reports `unpricedEvents`; the priced count is the
 * remainder of `events`. Reported as a ratio rather than a bare count of
 * failures, because the aggregate's credibility depends on the denominator —
 * 864 unpriced out of 864 is a different claim from 864 out of 20,000.
 */
function describePricedCoverage(today: UsageFamilyState["today"]): { label: string; complete: boolean } {
    const events = today.events ?? 0;
    const unpriced = today.unpricedEvents ?? 0;
    const priced = Math.max(0, events - unpriced);
    if (events === 0) return { label: "no events today", complete: true };
    if (unpriced === 0) return { label: `all ${events} events priced`, complete: true };
    const pct = Math.round((priced / events) * 100);
    return { label: `${priced} of ${events} events priced (${pct}%)`, complete: false };
}

function FamilyCard({
    name,
    accent,
    family,
    now,
}: {
    name: string;
    accent: string;
    family: UsageFamilyState;
    now: number;
}) {
    const { today, window: win, rateLimits, limit } = family;
    const pricedCoverage = describePricedCoverage(today);
    return (
        <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-4">
            <div className="mb-3 flex items-center justify-between">
                <span className={`text-sm font-semibold ${accent}`}>{name}</span>
                {limit.coolingDown ? (
                    <span className="rounded bg-red-500/15 px-2 py-0.5 text-xs text-red-400">
                        limit hit{limit.resetAt ? ` — resets ${untilLabel(limit.resetAt, now)}` : ""}
                    </span>
                ) : (
                    <span className="rounded bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-400">available</span>
                )}
            </div>

            <div className="grid grid-cols-3 gap-3 text-center">
                <div>
                    <div className="text-lg font-semibold text-slate-100">{formatTokens(today.inputTokens + today.outputTokens)}</div>
                    <div className="text-xs text-slate-500">tokens today</div>
                </div>
                <div>
                    <div className="text-lg font-semibold text-slate-100">{formatTokens(today.outputTokens)}</div>
                    <div className="text-xs text-slate-500">output today</div>
                </div>
                <div>
                    <div
                        className={`text-lg font-semibold ${today.estCostUsd == null ? 'text-slate-400' : 'text-slate-100'}`}
                        title={today.estCostUsd == null
                            ? 'No event today could be priced, so the API-equivalent value is unknown — not $0.'
                            : 'ESTIMATE, not a bill — the API-equivalent value of subscription work at notional list rates.'}
                    >
                        {today.estCostUsd == null ? 'Unknown' : `~$${today.estCostUsd.toFixed(2)}`}
                    </div>
                    <div className="text-xs text-slate-500">est. API value</div>
                    {/* Coverage sits beside the aggregate: a total over partial
                        telemetry is not the whole figure, and the reader cannot
                        tell how far it falls short without the denominator. */}
                    <div className={`text-xs ${pricedCoverage.complete ? 'text-slate-500' : 'text-amber-400/90'}`}>
                        {pricedCoverage.label}
                    </div>
                    {!!today.unpricedEvents && <div className="text-xs text-slate-500">{today.unpricedEvents} events without a price</div>}
                    {/* Only claim a priced subtotal when something was actually
                        priced. With every event unpriced Praxis sends a 0
                        subtotal, and rendering that as "$0.00" asserts a
                        measured zero the telemetry never established — the
                        coverage line above already states the zero honestly. */}
                    {!!today.unpricedEvents && typeof today.pricedSubtotalUsd === 'number' && today.pricedSubtotalUsd > 0 && (
                        <div className="text-xs text-slate-500">Priced subtotal: ${today.pricedSubtotalUsd.toFixed(2)}</div>
                    )}
                </div>
            </div>

            {win ? (
                <div className="mt-3 rounded border border-slate-800 bg-slate-950/60 p-2 text-xs text-slate-400">
                    <span className="text-slate-300">5h window:</span> {formatTokens(win.inputTokens + win.outputTokens)} tokens
                    {" · "}resets <span className="text-slate-200">{untilLabel(win.endsAt, now)}</span>
                </div>
            ) : (
                <div className="mt-3 rounded border border-slate-800 bg-slate-950/60 p-2 text-xs text-slate-500">
                    no open 5h window — next message starts one
                </div>
            )}

            <QuotaWindows windows={rateLimits} now={now} />

            {Object.keys(today.byModel).length > 0 && (
                <div className="mt-3 space-y-1 text-xs">
                    {Object.entries(today.byModel)
                        .sort((a, b) => b[1].inputTokens + b[1].outputTokens - (a[1].inputTokens + a[1].outputTokens))
                        .slice(0, 4)
                        .map(([model, m]) => (
                            <div key={model} className="flex justify-between text-slate-500">
                                <span className="truncate pr-2">{model}</span>
                                <span className="shrink-0 text-slate-400">{formatTokens(m.inputTokens + m.outputTokens)}</span>
                            </div>
                        ))}
                </div>
            )}
        </div>
    );
}

export function UsageRoutingPanel() {
    const [state, setState] = useState<UsageMonitorState | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [now, setNow] = useState(() => Date.now());

    const refresh = useCallback(async () => {
        setLoading(true);
        try {
            setState(await getUsageMonitorState());
            setError(null);
        } catch (err) {
            setError(err instanceof Error ? err.message : "Failed to load usage state");
        } finally {
            setLoading(false);
        }
    }, []);

    // D-1: provider quota/routing state has no stream frame — poll only,
    // through the shared mechanism.
    useLiveRefetch([], () => void refresh(), { fallbackPollMs: 60_000 });

    // Clock tick only (relative "resets in" labels) — touches no network, so
    // it is not a poller and stays as it is.
    useEffect(() => {
        const tick = setInterval(() => setNow(Date.now()), 30_000);
        return () => clearInterval(tick);
    }, []);

    return (
        <section className="mb-6 rounded-lg border border-slate-800 bg-slate-950/50 p-4">
            <div className="mb-4 flex items-center justify-between">
                <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
                    <Gauge className="h-4 w-4 text-cyan-400" />
                    Usage &amp; Routing
                </h2>
                <button
                    onClick={() => void refresh()}
                    className="flex items-center gap-1 rounded border border-slate-700 px-2 py-1 text-xs text-slate-400 hover:text-slate-200"
                    disabled={loading}
                >
                    {loading ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                    Refresh
                </button>
            </div>

            <Link href="/activity#routing-economics" className="mb-4 block text-xs text-cyan-300 hover:underline">
                Compare measured model costs, latency, and outcomes →
            </Link>

            {error && (
                <div className="mb-3 rounded border border-red-900/50 bg-red-950/30 p-2 text-xs text-red-400">{error}</div>
            )}

            {state ? (
                <>
                    <div className="grid gap-4 md:grid-cols-2">
                        <FamilyCard name="Claude (Anthropic)" accent="text-orange-300" family={state.families.claude} now={now} />
                        <FamilyCard name="Codex (OpenAI)" accent="text-sky-300" family={state.families.codex} now={now} />
                        <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-4">
                            <span className="text-sm font-semibold text-orange-300">Antigravity</span>
                            {!!state.families.antigravity?.rateLimits.length && state.families.antigravity.meterNote && (
                                <p className="mt-2 text-xs text-amber-400">{state.families.antigravity.meterNote}</p>
                            )}
                            {state.families.antigravity?.rateLimits.length ? (
                                <QuotaWindows windows={state.families.antigravity.rateLimits} now={now} />
                            ) : (
                                <AntigravityQuotaGap family={state.families.antigravity} />
                            )}
                        </div>
                    </div>

                    <div className="mt-4">
                        <h3 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                            <Route className="h-3.5 w-3.5" />
                            Recent routing decisions
                        </h3>
                        {state.recentDecisions.length === 0 ? (
                            <p className="text-xs text-slate-500">
                                No routed dispatches yet — decisions appear here as autonomous tasks go out.
                            </p>
                        ) : (
                            <div className="max-h-64 overflow-y-auto rounded border border-slate-800">
                                <table className="w-full text-left text-xs">
                                    <thead className="sticky top-0 bg-slate-900 text-slate-500">
                                        <tr>
                                            <th className="px-2 py-1.5 font-medium">Time</th>
                                            <th className="px-2 py-1.5 font-medium">Task</th>
                                            <th className="px-2 py-1.5 font-medium">Cx</th>
                                            <th className="px-2 py-1.5 font-medium">Risk</th>
                                            <th className="px-2 py-1.5 font-medium">Pos</th>
                                            <th className="px-2 py-1.5 font-medium">Executor</th>
                                            <th className="px-2 py-1.5 font-medium">Model @ thinking</th>
                                            <th className="px-2 py-1.5 font-medium">Applied</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-800/70 text-slate-400">
                                        {state.recentDecisions.map((d, i) => (
                                            <tr key={`${d.ts}-${i}`} title={d.rationale ?? undefined}>
                                                <td className="whitespace-nowrap px-2 py-1.5">
                                                    {new Date(d.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                                                </td>
                                                <td className="max-w-[220px] truncate px-2 py-1.5 text-slate-300">{d.task_title ?? d.task_id ?? "—"}</td>
                                                <td className="px-2 py-1.5">
                                                    {d.complexity ?? "—"}
                                                    {d.scorer === "heuristic" ? <span className="text-slate-600">*</span> : null}
                                                </td>
                                                <td className="px-2 py-1.5">
                                                    {typeof d.risk === "number" ? (
                                                        <>
                                                            {d.risk}
                                                            {d.risk_scorer === "heuristic" ? <span className="text-slate-600">*</span> : null}
                                                        </>
                                                    ) : (
                                                        <span className="text-slate-600">not scored</span>
                                                    )}
                                                </td>
                                                <td className="px-2 py-1.5">{d.ladder_position ?? ""}</td>
                                                {/* The CLI beside the model: an Antigravity display name ("Gemini 4 Neon (High)") does not say which CLI ran it. */}
                                                <td className="whitespace-nowrap px-2 py-1.5" title={d.executor ?? undefined}>
                                                    {executorLabel(d.executor) ?? <span className="text-slate-600">executor not recorded</span>}
                                                </td>
                                                <td className="whitespace-nowrap px-2 py-1.5">
                                                    {d.model ?? <span className="text-slate-600">model not recorded</span>}
                                                    {d.thinking_level ? <span className="text-slate-500"> @ {d.thinking_level}</span> : null}
                                                </td>
                                                <td className="px-2 py-1.5">{d.applied ? "✓" : "suggested"}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                        <p className="mt-1 text-[10px] text-slate-600">
                            Pos is the ladder position the pick ran at: the higher of complexity and risk, except on a retry; blank on a decision made before it was recorded. * scored by the keyword heuristic (the scorer was unavailable, or the risk beside a council complexity). Hover a row for the full rationale.
                        </p>
                    </div>
                </>
            ) : !error ? (
                <div className="flex items-center gap-2 py-6 text-xs text-slate-500">
                    <Activity className="h-4 w-4 animate-pulse" /> Loading usage state…
                </div>
            ) : null}
        </section>
    );
}
