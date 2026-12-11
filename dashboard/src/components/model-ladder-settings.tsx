"use client";

import { useEffect, useState } from "react";
import { ModelCatalogNotes } from "@/components/model-catalog-note";
import { modelCatalogStatus, useAvailableModels } from "@/hooks/use-available-models";
import { REGISTRY_EXECUTORS } from "@/lib/model-control";

/** One ladder position as Praxis serves it: one per complexity level, 1 to 5. */
interface PositionView {
    position: number;
    model: string;
    /** "auto" or a model on another CLI than the first choice. */
    fallback: string;
    /** The model the fallback runs, "auto" resolved; null when "auto" finds no model of the first choice's class on the CLIs it looks on. */
    resolvedFallback: string | null;
    /** Why the position has no fallback, when resolvedFallback is null. */
    fallbackGap?: string;
    /** The thinking level the position runs its first choice at; "default" when that model takes none (an Antigravity variant that carries its effort). */
    thinkingLevel: string;
    /** No saved pick: the position runs its starting assignment. */
    starting: boolean;
}

interface LadderView {
    positions?: PositionView[];
    models?: string[];
    modelsByPosition?: Record<string, string[]>;
    labels?: Record<string, string>;
    providers?: Record<string, string>;
    /** flagship, mid or light per model. */
    classes?: Record<string, string>;
    /**
     * What "auto" runs behind each Claude Code and Codex first choice: the same class on the other CLI, or null when
     * it offers none. Praxis leaves Antigravity models out (since Praxis a761104ca, task f7c2a738), because "auto"
     * behind one depends on the position; that task's earlier Praxis commits (from 6125fff63) listed them here by
     * class, Claude Code then Codex. Praxis main before that task offers no Antigravity model on the ladder.
     */
    automaticFallbacks?: Record<string, string | null>;
    /** Why "auto" runs nothing behind a first choice, per model whose automaticFallbacks entry is null. */
    automaticFallbackGaps?: Record<string, string>;
    /** What "auto" runs behind an Antigravity first choice, by position: the newest version of the model the position starts on (Praxis since a761104ca, task f7c2a738). */
    antigravityAutomaticFallbacks?: Record<string, string>;
    /** Why the ladder differs from the saved file (an unreadable or older file). */
    notices?: string[];
    error?: string;
}

interface Choice { model: string; fallback: string }

const endpoint = '/api/praxis/models/ladder-settings';
/** How the ladder saves an Antigravity model: `cli:antigravity/<agy id>` (Praxis src/routing/ladder-settings.ts, ANTIGRAVITY_LADDER_PREFIX). */
const ANTIGRAVITY_LADDER_PREFIX = 'cli:antigravity/';
const LEVEL_WORK: Record<number, string> = {
    1: 'Trivial tweaks',
    2: 'Well-specified single-file work',
    3: 'Standard multi-file features',
    4: 'Cross-cutting refactors, gnarly debugging, fuzzy specs',
    5: 'Architecture and multi-repo work',
};

/** Models grouped by the CLI that runs them, in list order; one unnamed group when providers are unknown. */
function groupByProvider(models: string[], providers: Record<string, string>): Array<[string, string[]]> {
    const groups = new Map<string, string[]>();
    for (const model of models) {
        const provider = providers[model] || '';
        groups.set(provider, [...(groups.get(provider) || []), model]);
    }
    return [...groups.entries()];
}

function ModelOptions({ models, providers, labels, classes }: { models: string[]; providers: Record<string, string>; labels: Record<string, string>; classes: Record<string, string> }) {
    return <>{groupByProvider(models, providers).flatMap(([provider, group]) => {
        const options = group.map(model => <option key={model} value={model}>{labels[model] || model}{classes[model] ? ` · ${classes[model]}` : ''}</option>);
        return provider ? [<optgroup key={provider} label={provider}>{options}</optgroup>] : options;
    })}</>;
}

const selectClass = "mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 p-2 text-sm text-white";

/**
 * The Automatic option's label: the model "auto" runs behind the first choice,
 * "none" with the reason when the other CLI offers no model of its class (the
 * fallback never moves to another class), or plain Automatic when Praxis did
 * not say.
 */
export function automaticOptionLabel(auto: string | null | undefined, gap: string | undefined, labels: Record<string, string>): string {
    if (auto) return `Automatic · ${labels[auto] || auto}`;
    if (auto === null) return `Automatic · none (${gap || 'the other CLI offers no model of this class'})`;
    return 'Automatic';
}

/**
 * What "auto" runs behind `model` as the first choice at `position`. Behind an
 * Antigravity model that is the newest version of the model the position
 * starts on, which Praxis serves per position; a Praxis that serves no such map
 * (task f7c2a738's Praxis commits from 6125fff63 to before a761104ca) names one
 * model per first choice, by class. Undefined when Praxis did not say.
 */
export function automaticFallbackFor(view: Pick<LadderView, 'automaticFallbacks' | 'antigravityAutomaticFallbacks'> | null, position: number, model: string): string | null | undefined {
    if (model.startsWith(ANTIGRAVITY_LADDER_PREFIX)) {
        const byPosition = view?.antigravityAutomaticFallbacks?.[String(position)];
        if (byPosition) return byPosition;
    }
    return view?.automaticFallbacks?.[model];
}

/**
 * What a position thinks at. "default" means the model takes no thinking
 * level: Praxis sends none because its CLI lists no effort for it (an
 * Antigravity "(XHigh)" variant or Orchestrator carries its effort in the model).
 */
export function thinkingText(level: string): string {
    return level === 'default' ? 'Takes no thinking level: its CLI lists none for this model' : `Thinks at ${level}`;
}

export function ModelLadderSettings() {
    const [view, setView] = useState<LadderView | null>(null);
    const [choices, setChoices] = useState<Record<number, Choice>>({});
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [saved, setSaved] = useState(false);
    // Praxis builds each position's menu from the same registry file
    // (src/routing/ladder-settings.ts, LADDER_EXECUTORS: Claude Code, Codex, Antigravity).
    const available = useAvailableModels();
    function apply(body: LadderView) {
        setView(body);
        setChoices(Object.fromEntries((body.positions || []).map(p => [p.position, { model: p.model, fallback: p.fallback || 'auto' }])));
    }
    useEffect(() => {
        let cancelled = false;
        fetch(endpoint).then(async response => {
            const body = await response.json();
            if (!response.ok) throw new Error(body.error || 'Unable to load model ladder');
            if (!cancelled) apply(body);
        }).catch(error => { if (!cancelled) setError(String(error.message || error)); });
        return () => { cancelled = true; };
    }, []);
    const positions = view?.positions || [];
    const labels = view?.labels || {};
    const providers = view?.providers || {};
    const classes = view?.classes || {};
    async function save() {
        setSaving(true); setError(''); setSaved(false);
        try {
            const body = { positions: Object.fromEntries(positions.map(p => [String(p.position), choices[p.position]])) };
            const response = await fetch(endpoint, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            const result = await response.json();
            if (!response.ok) throw new Error(result.error || 'Unable to save model ladder');
            apply(result); setSaved(true);
        } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
        finally { setSaving(false); }
    }
    function chooseFirst(position: number, model: string) {
        const current = choices[position];
        // A fallback must run on another CLI than the first choice: a first choice moved onto the
        // fallback's CLI resets it to Automatic, and one moved onto a third CLI keeps it.
        const clash = current.fallback !== 'auto' && Boolean(providers[model]) && providers[current.fallback] === providers[model];
        const fallback = clash ? 'auto' : current.fallback;
        setChoices({ ...choices, [position]: { model, fallback } }); setSaved(false);
    }
    function chooseFallback(position: number, fallback: string) {
        setChoices({ ...choices, [position]: { ...choices[position], fallback } }); setSaved(false);
    }
    // A Praxis from before 2026-12-03 serves no positions: nothing to edit until it restarts.
    const olderPraxis = view !== null && positions.length === 0;
    // Antigravity is said only when Praxis offers one of its models: Praxis main before task f7c2a738 offers none on
    // the ladder. Task f7c2a738's Praxis commits from 6125fff63 to before a761104ca offer them but run "auto" behind
    // one by the agy model's class and serve no per-position map, so the card says what such a Praxis does.
    const offersAntigravity = [...(view?.models || []), ...Object.values(view?.modelsByPosition || {}).flat()].some(model => model.startsWith(ANTIGRAVITY_LADDER_PREFIX));
    const agyAutoByClass = !view?.antigravityAutomaticFallbacks;
    // Antigravity's list shapes the menus only on a Praxis that puts agy on the ladder: one offering an agy model, or
    // one serving antigravityAutomaticFallbacks (from a761104ca), which offers none while agy's list is missing or
    // empty and so needs the note most. Against Praxis main a stale agy list changes nothing here, so it is not said.
    const ladderTakesAntigravity = offersAntigravity || view?.antigravityAutomaticFallbacks !== undefined;
    const catalogExecutors = REGISTRY_EXECUTORS.filter(executor => executor !== 'antigravity' || ladderTakesAntigravity);
    return <section aria-label="Model ladder settings" className="rounded-xl border border-slate-800 bg-slate-950/50 p-5 space-y-4">
        <div><h2 className="text-lg font-semibold text-white">Model ladder</h2>
            <p className="mt-1 text-sm text-slate-400">Choose who handles each level of work. There is one position per complexity level, and a task runs at the position of the higher of its complexity and risk scores (1 to 5): a risky small change runs above its complexity, and a low risk never lowers a hard task. Each position runs its first choice; when that CLI is suspended, out of quota or cooling down, the position switches to its fallback on another CLI, and if both are limited the work waits for a reset.</p>
            <p className="mt-1 text-sm text-slate-400">Every position offers the newest version of every Claude Code and Codex model line, refreshed every morning: the flagships (Opus, GPT Sol, GPT Astra), the mid class (Sonnet, GPT Terra), the light class (Haiku, GPT Luna) and any new line. Until you save a pick, positions 1 and 2 run the newest light and mid model. Automatic picks the same class on the other CLI, and when that CLI has none it picks nothing and the task waits: it never moves a task to another class. Fable is never on the ladder: it runs only when you pick it for a task. Changes apply to new routing decisions immediately.</p>
            {offersAntigravity && <p className="mt-1 text-sm text-slate-400">Every model the Antigravity CLI lists is offered too, Gemini and Claude alike, and runs through agy at the effort that model offers. Antigravity runs a position only when you pick one of its models there, as the first choice or the fallback: the starting assignment, Automatic and the morning model check never pick it. Behind an Antigravity first choice, Automatic {agyAutoByClass ? 'looks on Claude Code, then Codex' : <>runs the newest version of the model the position starts on, so the fallback keeps the position&apos;s class</>}.</p>}</div>
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        {(view?.notices || []).map(notice => <p key={notice} role="note" className="rounded-lg border border-amber-700/50 bg-amber-950/30 p-2 text-sm text-amber-200">{notice}</p>)}
        {/* The notes explain the menus' lists, and which CLIs the menus hold is known only from the ladder:
            nothing is said while it loads or when it cannot load. */}
        {view && <ModelCatalogNotes statuses={catalogExecutors.map(executor => modelCatalogStatus(available, executor))} />}
        {!view && !error && <p className="text-sm text-slate-400">Loading ladder…</p>}
        {olderPraxis && <p role="note" className="rounded-lg border border-amber-700/50 bg-amber-950/30 p-2 text-sm text-amber-200">Praxis is running an older version without a position per complexity level, so the ladder can&apos;t be edited here until Praxis restarts. Routing keeps the ladder it has.</p>}
        {positions.length > 0 && <><div className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">{positions.map(p => {
            const choice = choices[p.position] || { model: p.model, fallback: p.fallback };
            const label = `Position ${p.position} · complexity ${p.position}`;
            const options = view?.modelsByPosition?.[String(p.position)] || view?.models || [];
            const firstCli = providers[choice.model] || '';
            const auto = automaticFallbackFor(view, p.position, choice.model);
            const autoGap = view?.automaticFallbackGaps?.[choice.model];
            const changed = choice.model !== p.model;
            return <div key={p.position} role="group" aria-label={label} className="space-y-3 rounded-lg border border-slate-800 p-3">
                <div><div className="text-sm font-medium text-slate-200">{label}</div>
                    <div className="text-xs text-slate-500">{LEVEL_WORK[p.position]}</div></div>
                <label className="block text-xs text-slate-400">First choice
                    <select aria-label={`${label}: first choice`} disabled={saving} className={selectClass} value={choice.model} onChange={event => chooseFirst(p.position, event.target.value)}>
                        <ModelOptions models={options} providers={providers} labels={labels} classes={classes} />
                    </select></label>
                <label className="block text-xs text-slate-400">If {firstCli || 'it'} can&apos;t take it
                    <select aria-label={`${label}: fallback`} disabled={saving} className={selectClass} value={choice.fallback} onChange={event => chooseFallback(p.position, event.target.value)}>
                        <option value="auto">{automaticOptionLabel(auto, autoGap, labels)}</option>
                        <ModelOptions models={options.filter(model => providers[model] && providers[model] !== firstCli)} providers={providers} labels={labels} classes={classes} />
                    </select></label>
                {choice.fallback === 'auto' && auto === null && <p role="note" className="text-xs text-amber-200">No fallback: when {firstCli || 'the first choice'} can&apos;t take it, the task waits.</p>}
                <div className="text-xs text-slate-500">{changed ? 'Thinking level set on save' : thinkingText(p.thinkingLevel)}{!changed && p.starting ? ' · starting assignment' : ''}</div>
            </div>;
        })}</div>
            <div className="flex items-center gap-3"><button disabled={saving} onClick={save} className="rounded-lg bg-cyan-700 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">{saving ? 'Saving…' : 'Save ladder'}</button>
                {saved && <span role="status" className="text-sm text-emerald-300">Ladder saved</span>}</div></>}
    </section>;
}
