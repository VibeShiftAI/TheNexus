"use client";

import { useEffect, useMemo, useState } from "react";
import { Cpu, Loader2 } from "lucide-react";
import { ModelCatalogNotes } from "@/components/model-catalog-note";
import { modelCatalogStatus, useAvailableModels } from "@/hooks/use-available-models";
import {
    CHAT_THINKING_LABELS,
    CHAT_THINKING_LEVELS,
    REGISTRY_EXECUTORS,
    getModelRoles,
    upsertModelRole,
    getModelControlState,
    type ChatThinkingLevel,
    type ModelControlRole,
    type ModelControlOptionsResponse,
} from "@/lib/model-control";

interface AssignmentOption {
    value: string;
    label: string;
    efforts?: string[];
}

interface AssignmentGroup {
    label: string;
    options: AssignmentOption[];
}

/** Model rows Praxis can serve as a `model:` assignment: local and the free OpenRouter lane. */
const ROW_PROVIDERS: Record<string, string> = { local: "Local", openrouter: "Free OpenRouter" };

/**
 * `cli:<backend>[/<model>]@<level>` splits into the model the picker offers
 * and the thinking level saved with it, the way the Nexus resolver and
 * Praxis's parseCliAssignment read it (text after the last "@").
 */
function splitCliLevel(assignment: string): { base: string; level: string | null } {
    const at = assignment.startsWith("cli:") ? assignment.lastIndexOf("@") : -1;
    if (at === -1) return { base: assignment, level: null };
    return { base: assignment.slice(0, at), level: assignment.slice(at + 1).trim() || null };
}

/** Levels low to high (agy lists its own as high, medium, low); unknown ones keep their place last. */
function orderLevels(levels: string[]): string[] {
    const rank = (level: string) => {
        const at = CHAT_THINKING_LEVELS.indexOf(level as ChatThinkingLevel);
        return at === -1 ? CHAT_THINKING_LEVELS.length : at;
    };
    return [...levels].sort((a, b) => rank(a) - rank(b));
}

const levelLabel = (level: string) => CHAT_THINKING_LABELS[level as ChatThinkingLevel] ?? level;

/**
 * Call-site role manager: the single place to see and control which model
 * each Praxis function (role) runs on. Offers every current subscription CLI
 * model of Claude Code, Codex and Antigravity (from the model registry Praxis
 * writes), the local model and the free OpenRouter models (rows synced from
 * Praxis's OpenRouter catalog). A CLI model that lists efforts also gets a
 * thinking level, saved as `@<level>` on the assignment; Praxis hands it to
 * that CLI (for Antigravity it picks the agy model variant, e.g. the "(High)"
 * one). With no level saved the CLI runs at its default.
 */
export function ModelRoleManager({ compact = false }: { compact?: boolean }) {
    const [roles, setRoles] = useState<ModelControlRole[]>([]);
    const [state, setState] = useState<ModelControlOptionsResponse>({});
    const [savingRole, setSavingRole] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    // The Subscription CLIs group is built from the same registry
    // (server/services/model-registry.js cliAssignmentOptions).
    const available = useAvailableModels();

    const load = async () => {
        const [r, s] = await Promise.all([getModelRoles(), getModelControlState(null)]);
        setRoles(r);
        setState(s);
        setLoading(false);
    };

    useEffect(() => {
        load().catch(err => { setError(err.message); setLoading(false); });
    }, []);

    const assignmentGroups = useMemo<AssignmentGroup[]>(() => {
        const rowsFor = (provider: string) => (state.models || [])
            .filter(m => String(m.provider || "").toLowerCase() === provider)
            .map(m => ({ value: `model:${m.id}`, label: m.display_name || m.name || m.id }));
        const aliases = (state.aliases || []).map(a => ({ value: `alias:${a.alias}`, label: `alias:${a.alias}` }));
        const groups: AssignmentGroup[] = [
            { label: "Subscription CLIs", options: (state.cliAssignments || []).map(o => ({ value: o.value, label: o.label, efforts: o.efforts })) },
            { label: ROW_PROVIDERS.local, options: [...aliases.filter(a => a.value === "alias:local_default"), ...rowsFor("local")] },
            { label: ROW_PROVIDERS.openrouter, options: rowsFor("openrouter") },
            { label: "Aliases", options: aliases.filter(a => a.value !== "alias:local_default") },
        ];
        return groups.filter(g => g.options.length > 0);
    }, [state]);

    const assignmentOptions = useMemo(() => assignmentGroups.flatMap(g => g.options), [assignmentGroups]);

    /** Keep the role's thinking level when it moves to another CLI model that accepts it. */
    const withThinking = (current: string, next: string): string => {
        if (!next.startsWith("cli:") || next.includes("@")) return next;
        const level = splitCliLevel(current).level;
        const efforts = assignmentOptions.find(o => o.value === next)?.efforts || [];
        return level && efforts.includes(level) ? `${next}@${level}` : next;
    };

    const changeAssignment = async (role: string, assignment: string) => {
        setSavingRole(role);
        setError(null);
        try {
            await upsertModelRole(role, { assignment, is_active: true });
            await load();
        } catch (err) {
            setError(err instanceof Error ? err.message : "Failed to save role");
        } finally {
            setSavingRole(null);
        }
    };

    return (
        <div className={`rounded-lg border border-slate-800 bg-slate-950/40 ${compact ? "p-3" : "p-4"}`}>
            <div className="mb-3 flex items-center gap-2">
                <Cpu size={14} className="text-cyan-400" />
                <h3 className="text-sm font-semibold text-slate-200">Call-site Roles</h3>
                <span className="text-[11px] text-slate-500">— which model each Praxis function uses</span>
            </div>
            {/* The CLI groups list current models only (cliAssignmentOptions), so a list of older ones counts as missing. */}
            <ModelCatalogNotes statuses={REGISTRY_EXECUTORS.map(executor => modelCatalogStatus(available, executor, { currentOnly: true }))} className="mb-2" />
            {loading ? (
                <div className="flex items-center gap-2 text-xs text-slate-500"><Loader2 size={12} className="animate-spin" /> Loading…</div>
            ) : (
                <div className="space-y-1">
                    {roles.map(r => {
                        const { base, level } = splitCliLevel(r.assignment);
                        // A saved `@level` reopens as the model it names plus its level;
                        // anything the picker does not offer stays visible as saved.
                        const offered = assignmentOptions.find(o => o.value === base);
                        const efforts = orderLevels(offered?.efforts || []);
                        const resolved = r.resolvedProvider === "cli" && r.resolvedLabel
                            ? r.resolvedLabel
                            : r.resolvedProvider ? `${r.resolvedProvider}/${r.resolvedModel}` : "(unresolved)";
                        return (
                            // Wraps rather than squeezing: when the name's 10rem and the selects do not fit on
                            // one line (a phone), the selects drop below the name instead of drawing it 0px wide.
                            <div key={r.role} className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded border border-slate-800 bg-slate-950/40 px-2 py-1.5" data-role-row={r.role}>
                                <div className="min-w-0 flex-[1_1_10rem]" data-role-name>
                                    <div className="truncate text-xs font-medium text-slate-200">{r.role}</div>
                                    {/* Wraps rather than cutting off: a CLI lane label ("CLI lane · antigravity ·
                                        gemini-4-neon · high thinking") leaves no room on a phone for the description. */}
                                    <div className="break-words text-[11px] text-slate-500" data-role-resolved>
                                        → {resolved}
                                        {r.description ? ` · ${r.description}` : ""}
                                    </div>
                                </div>
                                <div className="ml-auto flex min-w-0 max-w-full items-center gap-1" data-role-controls>
                                    {savingRole === r.role && <Loader2 size={11} className="animate-spin text-slate-500" />}
                                    <select
                                        aria-label={`${r.role} model`}
                                        value={offered ? base : r.assignment}
                                        disabled={savingRole === r.role}
                                        onChange={e => changeAssignment(r.role, withThinking(r.assignment, e.target.value))}
                                        className="min-w-0 max-w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-white outline-none focus:border-cyan-500 disabled:opacity-50 sm:max-w-[16rem]"
                                    >
                                        {!offered && (
                                            <option value={r.assignment}>{r.assignment}</option>
                                        )}
                                        {assignmentGroups.map(g => (
                                            <optgroup key={g.label} label={g.label}>
                                                {g.options.map(o => (
                                                    <option key={o.value} value={o.value}>{o.label}</option>
                                                ))}
                                            </optgroup>
                                        ))}
                                    </select>
                                    {offered && (efforts.length > 0 || level) && (
                                        <select
                                            aria-label={`${r.role} thinking level`}
                                            title="Thinking level Praxis hands this CLI for the role"
                                            value={level ?? ""}
                                            disabled={savingRole === r.role}
                                            onChange={e => changeAssignment(r.role, e.target.value ? `${base}@${e.target.value}` : base)}
                                            className="shrink-0 rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-[11px] text-white outline-none focus:border-cyan-500 disabled:opacity-50"
                                        >
                                            <option value="">{CHAT_THINKING_LABELS.default}</option>
                                            {level && !efforts.includes(level) && (
                                                <option value={level}>{levelLabel(level)} (model does not list it)</option>
                                            )}
                                            {efforts.map(effort => (
                                                <option key={effort} value={effort}>{levelLabel(effort)}</option>
                                            ))}
                                        </select>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
            {error && <div className="mt-2 text-[11px] text-red-400">{error}</div>}
        </div>
    );
}
