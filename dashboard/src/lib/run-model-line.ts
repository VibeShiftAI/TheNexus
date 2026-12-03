/**
 * Which model and thinking level a live run is on, for the Tactical cards, and
 * where each value came from. Pure: the card passes the run from dispatch state
 * and the model registry (hooks/use-available-models.ts).
 *
 * Model, best source first:
 *   reported   the CLI itself named it in its own stream (`servedModel`). Only
 *              Claude Code does; Codex's JSON stream and agy name no model.
 *   requested  what Praxis recorded for the run at dispatch (`requestedModel`,
 *              or the older `model` field, which Praxis fills from the same
 *              record). Shown as requested, never as confirmed.
 *   unknown    nothing recorded. Never filled from a default or from the
 *              executor's name.
 *
 * Thinking level: no CLI reports the level it runs at, so the only source is
 * what Praxis recorded at dispatch (`requestedEffort`), shown as requested. For
 * Antigravity the level is part of the agy display name Praxis passed at
 * dispatch ("Gemini 4 Neon (High)"); the registry's displayByEffort maps it
 * back. With neither, the level is unknown: a launch without one runs at the
 * CLI's own default, which the CLI does not report.
 *
 * Display names come from the model registry, never from a list kept here; an
 * id the registry does not list is shown as recorded.
 */

import { CHAT_THINKING_LABELS, findRegistryModel, REGISTRY_EXECUTORS, type AvailableModels, type ChatThinkingLevel, type RegistryExecutor, type RegistryModel } from "./model-control";

export type RunModelSource = "reported" | "requested" | "unknown";
export type RunEffortSource = "requested" | "unknown";

export interface RunModelFields {
    executor?: string | null;
    servedModel?: string | null;
    requestedModel?: string | null;
    requestedEffort?: string | null;
    model?: string | null;
}

export interface RunModelLine {
    /** Display name, or null when unknown. */
    model: string | null;
    modelSource: RunModelSource;
    /** Display label of the thinking level, or null when unknown. */
    effort: string | null;
    effortSource: RunEffortSource;
    /** Where each value came from, in one or two sentences, for the hover title and assistive tech. */
    description: string;
}

const CLI_NAME: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex", antigravity: "Antigravity" };

function text(value: unknown): string | null {
    return typeof value === "string" && value.trim() ? value.trim() : null;
}

function cliName(executor: string | null): string {
    return (executor && CLI_NAME[executor]) || executor || "the CLI";
}

function registryExecutors(executor: string | null): RegistryExecutor[] {
    return REGISTRY_EXECUTORS.includes(executor as RegistryExecutor) ? [executor as RegistryExecutor] : REGISTRY_EXECUTORS;
}

/** The agy model whose display name for some level is `name`, and that level. */
function antigravityDisplay(registry: AvailableModels | null | undefined, name: string): { model: RegistryModel; effort: string } | null {
    for (const model of registry?.executors?.antigravity?.models ?? []) {
        for (const [effort, display] of Object.entries(model.displayByEffort ?? {})) {
            if (display === name) return { model, effort };
        }
    }
    return null;
}

/** The registry's display name for a model id, with the "Claude" prefix the model pickers give Claude labels. */
export function registryDisplayName(registry: AvailableModels | null | undefined, id: string, executor: string | null): string {
    if (executor === "antigravity") {
        const display = antigravityDisplay(registry, id);
        if (display) return display.model.label || id;
        const named = (registry?.executors?.antigravity?.models ?? []).find(model => model.id === id || model.label === id);
        return named?.label || id;
    }
    const found = findRegistryModel(registry, id, registryExecutors(executor));
    if (!found?.label) return id;
    const claude = executor === "claude-code" || found.id.startsWith("claude-");
    return claude && !/^claude\b/i.test(found.label) ? `Claude ${found.label}` : found.label;
}

export function thinkingLabel(effort: string): string {
    return CHAT_THINKING_LABELS[effort.toLowerCase() as ChatThinkingLevel] ?? effort;
}

export function runModelLine(run: RunModelFields | null | undefined, registry: AvailableModels | null | undefined): RunModelLine {
    const executor = text(run?.executor);
    const cli = cliName(executor);
    const served = text(run?.servedModel);
    const requested = text(run?.requestedModel) ?? text(run?.model);
    const modelId = served ?? requested;
    const model = modelId ? registryDisplayName(registry, modelId, executor) : null;
    const modelSource: RunModelSource = served ? "reported" : requested ? "requested" : "unknown";

    let effortId = text(run?.requestedEffort);
    let effortFromName = false;
    if (!effortId && executor === "antigravity" && requested) {
        const display = antigravityDisplay(registry, requested);
        if (display) {
            effortId = display.effort;
            effortFromName = true;
        }
    }
    const effort = effortId ? thinkingLabel(effortId) : null;
    const effortSource: RunEffortSource = effort ? "requested" : "unknown";

    const modelSentence = modelSource === "reported"
        ? `Model ${model}, as ${cli} itself reported it.`
        : modelSource === "requested"
            ? `Model ${model}, as Praxis recorded it at dispatch; ${executor === "claude-code" ? "Claude Code has not reported its model yet" : `${cli} does not report the model it runs`}, so it is not confirmed.`
            : "Model unknown: Praxis recorded none for this run.";
    const effortSentence = effort
        ? `Thinking level ${effort}, as Praxis recorded it at dispatch${effortFromName ? " (part of the model name it passed)" : ""}; no CLI reports the level it runs at, so it is not confirmed.`
        : "Thinking level unknown: none was recorded for this run, and a launch without one runs at the CLI's own default, which the CLI does not report.";
    return { model, modelSource, effort, effortSource, description: `${modelSentence} ${effortSentence}` };
}
