/**
 * Model status board client — per-model reachability, why anything is held,
 * and the release control for each hold.
 *
 * Backed by Praxis's /api/models/status via the praxis relay. The release call
 * is loopback-only on the Praxis side; the relay runs on the same box, so the
 * browser posts to the relay and never talks to Praxis directly.
 */

export type ModelAvailability = "ready" | "executor-suspended" | "credits-out" | "cooling";

export interface ModelStatusRow {
    model: string;
    family: "claude" | "codex";
    executor: "claude-code" | "codex";
    /** Ladder tiers this model serves; [] when the router never picks it. */
    tiers: number[];
    state: ModelAvailability;
    reason: string | null;
    releasesAt: string | null;
    lastHitAt: string | null;
    /** POST as `target` to release. Null when there is nothing to release. */
    releaseTarget: string | null;
    releaseIsFamilyWide: boolean;
    isScorer: boolean;
    todayEvents: number;
    todayTokens: number;
}

export interface FamilyStatusRow {
    family: "claude" | "codex";
    executor: "claude-code" | "codex";
    available: boolean;
    reason: string | null;
    suspendedUntil: string | null;
    allModelsCooling: boolean;
    usedPercent: number | null;
    windowMinutes: number | null;
    quotaResetsAt: string | null;
    releaseTarget: string;
}

/** One Antigravity model a ladder position names, with the quota hold the provider reports for it. */
export interface AntigravityModelStatus {
    /** The exact agy id, as the ladder stores it after `cli:antigravity/`. */
    model: string;
    /** The registry's display label for that id. */
    label: string;
    /** Positions that name this model, as first choice or fallback. */
    tiers: number[];
    /** True while Antigravity reports this model's quota group used up. */
    quotaHeld: boolean;
    reason: string | null;
    /** When Antigravity says the quota comes back; null when it gave no time. */
    resumesAt: string | null;
    /**
     * What the quota reading lacks while runs are still admitted (the
     * `agy usage --json` read failed, or named no meter or reset for this
     * model). Null when the reading is complete or the quota is held.
     */
    quotaNote?: string | null;
}

/**
 * Antigravity on the board (Praxis since 2026-12-10). Present only while a
 * ladder position names an Antigravity model. Antigravity is not a usage
 * family: its holds are the agy executor's circuit, which Release closes, and
 * the quota groups the provider reports per model, which lift only when the
 * provider reports them reset.
 */
export interface AntigravityStatus {
    executor: "antigravity";
    available: boolean;
    reason: string | null;
    suspendedUntil: string | null;
    releaseTarget: "antigravity";
    /** How often Praxis rereads Antigravity's quota (its USAGE_SCAN_INTERVAL_MS, in seconds). */
    quotaRereadSeconds: number;
    models: AntigravityModelStatus[];
}

export interface ModelStatusBoard {
    generatedAt: string;
    models: ModelStatusRow[];
    families: FamilyStatusRow[];
    ladder: LadderRung[];
    scorer: { model: string; mode: "cli" | "heuristic"; reachable: boolean };
    anySuspended: boolean;
    /** Absent when no position names an Antigravity model, and from a Praxis older than 2026-12-10. */
    antigravity?: AntigravityStatus;
}

export interface QuotaRestoreResult {
    target: string;
    family: "claude" | "codex" | null;
    executor: string | null;
    models: string[];
    executorReleased: boolean;
    chatCooldownsCleared: number;
    laneCooldownsCleared: number;
    summary: string;
}

export async function getModelStatusBoard(): Promise<ModelStatusBoard> {
    const res = await fetch("/api/praxis/models/status", { cache: "no-store" });
    if (!res.ok) throw new Error(`Model status unavailable (${res.status})`);
    return res.json();
}

/**
 * Lift every hold a usage limit put on `target` — a family ("claude", "codex")
 * or a single model id. Praxis clears the router cooldown, the executor
 * circuit, and both lane cooldowns in one call (quota-restore.ts).
 */
export async function releaseModelHold(target: string): Promise<QuotaRestoreResult> {
    const res = await fetch("/api/praxis/usage/clear-limit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target }),
    });
    if (!res.ok) {
        const detail = await res.text().catch(() => "");
        throw new Error(detail || `Release failed (${res.status})`);
    }
    return res.json();
}

/**
 * What a tier will ACTUALLY dispatch to, straight from the router — never
 * re-derived here. The ladder table still says claude-fable-5 at tiers 4-5
 * while Fable's credits are out, so a graphic drawn from model rows alone
 * would confidently show a model that cannot run.
 */
export type LadderExecutor = "claude-code" | "codex" | "antigravity";

export interface LadderRung {
    tier: number;
    /** "antigravity" when the position runs an Antigravity model Robert picked for it; `model` is then its agy id. */
    executor: LadderExecutor;
    model: string;
    /** "default" when the model takes no thinking level (an Antigravity model whose CLI lists no effort). */
    thinkingLevel: string;
    /**
     * A slot is null when the position has no model on that CLI: "auto" found
     * none of the first choice's class there. `antigravity` (an agy id) is
     * present only at a position whose first choice or fallback runs on
     * Antigravity; there the Claude Code and Codex slots hold the position's
     * one Claude Code or Codex model and that model's own "auto" on the other
     * CLI (Praxis model-router.ts ladderForTier, since 2026-12-10), so a null
     * slot again means "auto" found no model of the class. A Praxis from
     * before that change left a slot the position did not name null.
     */
    nominal: { claude: string | null; codex: string | null; antigravity?: string };
    /** True when pressure moved the position off every model it names. */
    substituted: boolean;
    dispatchable: boolean;
}

/** Rungs most-capable-first, for top-down rendering. */
export function ladderFromBoard(board: ModelStatusBoard): LadderRung[] {
    return [...(board.ladder ?? [])].sort((a, b) => b.tier - a.tier);
}

/**
 * How the ladder graphic names and colours each CLI. Antigravity is fuchsia
 * #e879f9, its colour on the LLM Activity page (app/llm-activity/page.tsx and
 * its widget) and on the ops core canvas (bridge/core-canvas.tsx), where
 * orange #fb923c means Claude Code.
 */
export const LADDER_CLI: Record<LadderExecutor, { name: string; colour: string; hex: string; fill: string }> = {
    "claude-code": { name: "Claude Code", colour: "cyan", hex: "#22d3ee", fill: "rgba(34,211,238,0.10)" },
    codex: { name: "Codex", colour: "violet", hex: "#a78bfa", fill: "rgba(167,139,250,0.10)" },
    antigravity: { name: "Antigravity", colour: "fuchsia", hex: "#e879f9", fill: "rgba(232,121,249,0.10)" },
};

/**
 * A rung's thinking level in words: `label` for the graphic, `phrase` for a
 * sentence. Praxis sends "default" when the model takes no thinking level (an
 * Antigravity model that carries its own level, so agy lists no effort for
 * it); that is not a level to print, so it reads "no level".
 */
export function thinkingWords(level: string): { label: string; phrase: string } {
    if (level === "default") return { label: "no level", phrase: "with no thinking level" };
    return { label: level, phrase: `at ${level} thinking` };
}

/**
 * What the ladder names at a position, in fixed CLI order (Claude Code,
 * Codex, Antigravity). A two-CLI position names both slots, "none" for an
 * empty one. A position with an Antigravity model names its filled slots and
 * the agy model, marked, because agy also runs Claude models.
 */
export function nominalText(rung: LadderRung): string {
    const { claude, codex, antigravity } = rung.nominal;
    if (antigravity === undefined) return `${shortModel(claude)} / ${shortModel(codex)}`;
    return [
        ...(claude !== null ? [shortModel(claude)] : []),
        ...(codex !== null ? [shortModel(codex)] : []),
        `agy ${shortModel(antigravity)}`,
    ].join(" / ");
}

/**
 * The whole graphic in words, for the ladder's accessible description: each
 * position's CLI, model and thinking level, and what the ladder names when
 * pressure displaced it.
 */
export function ladderDescription(rungs: LadderRung[]): string {
    return rungs.map((rung) => {
        if (!rung.dispatchable) return `Position ${rung.tier} cannot dispatch: every model it names is blocked.`;
        const cli = LADDER_CLI[rung.executor]?.name ?? rung.executor;
        const thinking = thinkingWords(rung.thinkingLevel).phrase;
        const displaced = rung.substituted ? ` The ladder names ${nominalText(rung)}; pressure displaced it.` : "";
        return `Position ${rung.tier} runs ${rung.model} on ${cli} ${thinking}.${displaced}`;
    }).join(" ");
}

/**
 * What the listed positions run right now, in words, for the Antigravity card
 * while agy cannot take their work; null when no position is listed. Each
 * rung already carries the hold (the router reads the same suspension and
 * quota holds as the card): a position whose first choice is the agy model
 * shows its fallback, or cannot dispatch when that is blocked too, and a
 * position where agy is only the fallback shows its first choice. Neither the
 * rung nor the card says which slot is the first choice, so the words name
 * what runs, not which slot it is. A position with no rung, or whose rung
 * still runs on Antigravity (the card and the ladder read a moment apart),
 * gets only what holds for every one of them: it runs nothing on Antigravity.
 */
export function whatPositionsRunNow(tiers: number[], rungs: LadderRung[]): string | null {
    const listed = [...new Set(tiers)].sort((a, b) => a - b);
    if (!listed.length) return null;
    // Positions with the same outcome share one clause: "position 4/5 cannot dispatch".
    const outcomes = new Map<string, number[]>();
    for (const tier of listed) {
        const rung = rungs.find((r) => r.tier === tier);
        const outcome = !rung || (rung.dispatchable && rung.executor === "antigravity")
            ? "runs nothing on Antigravity"
            : !rung.dispatchable
                ? "cannot dispatch"
                : `runs ${rung.model} on ${LADDER_CLI[rung.executor]?.name ?? rung.executor}`;
        outcomes.set(outcome, [...(outcomes.get(outcome) ?? []), tier]);
    }
    const clauses = [...outcomes].map(([outcome, at]) => `position ${at.join("/")} ${outcome}`);
    const last = clauses[clauses.length - 1];
    return clauses.length > 1 ? `${clauses.slice(0, -1).join(", ")} and ${last}` : last;
}

/**
 * `text` cut around each of the model ids in `ids` it names, so the card can
 * draw every id on one line: a browser may end a line after any hyphen in one
 * ("gemini-4-" then "neon"). The ids are the odd entries; a longer id is
 * matched before an id it starts with.
 */
export function splitAroundModelIds(text: string, ids: readonly string[]): string[] {
    const named = [...new Set(ids)].filter((id) => id && text.includes(id)).sort((a, b) => b.length - a.length);
    if (!named.length) return [text];
    return text.split(new RegExp(`(${named.map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`));
}

/**
 * Models the board counts as held: each non-ready Claude Code or Codex row,
 * plus each Antigravity model whose quota is held, or every one while the agy
 * executor is suspended.
 */
export function heldModelCount(board: ModelStatusBoard): number {
    const rows = board.models.filter((r) => r.state !== "ready").length;
    const agy = board.antigravity;
    if (!agy) return rows;
    return rows + (agy.available ? agy.models.filter((m) => m.quotaHeld).length : agy.models.length);
}

export const STATE_LABEL: Record<ModelAvailability, string> = {
    ready: "Ready",
    cooling: "Rate limited",
    "credits-out": "Credits out",
    "executor-suspended": "Executor suspended",
};

/** Tailwind classes per state — one source of truth for the panel's palette. */
export const STATE_STYLE: Record<ModelAvailability, { chip: string; dot: string; hex: string }> = {
    ready: {
        chip: "border-emerald-500/30 bg-emerald-500/10 text-emerald-200",
        dot: "bg-emerald-400",
        hex: "#34d399",
    },
    cooling: {
        chip: "border-amber-500/30 bg-amber-500/10 text-amber-200",
        dot: "bg-amber-400",
        hex: "#fbbf24",
    },
    "credits-out": {
        chip: "border-red-500/30 bg-red-500/10 text-red-200",
        dot: "bg-red-400",
        hex: "#f87171",
    },
    "executor-suspended": {
        chip: "border-red-500/30 bg-red-500/10 text-red-200",
        dot: "bg-red-400",
        hex: "#f87171",
    },
};

const resetTime = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", year: "numeric",
    hourCycle: "h23", hour: "2-digit", minute: "2-digit", timeZoneName: "short",
});

export function untilLabel(value: string | number | null, now = Date.now()): string | null {
    if (value === null) return null;
    const at = typeof value === "number" ? value : Date.parse(value);
    if (!Number.isFinite(at)) return null;
    return `${resetTime.format(at)} (${countdown(at - now)})`;
}

function countdown(delta: number): string {
    if (delta <= 0) return "due";
    const mins = Math.round(delta / 60_000);
    if (mins < 60) return `in ${mins}m`;
    const hours = Math.floor(mins / 60);
    const rem = mins % 60;
    if (hours < 24) return rem ? `in ${hours}h ${rem}m` : `in ${hours}h`;
    const days = Math.floor(hours / 24);
    return `in ${days}d ${hours % 24}h`;
}

export function shortModel(model: string | null): string {
    // An empty ladder slot: the position has no model of its class on that CLI.
    if (model === null) return "none";
    return model.replace(/^claude-/, "").replace(/^gpt-/, "").replace(/^gemini-/, "");
}
