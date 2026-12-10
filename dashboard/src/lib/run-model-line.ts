/**
 * Which model and thinking level a live run is on, for the Tactical cards, and
 * where each value came from. Pure: the card passes the run from dispatch state
 * and the model registry (hooks/use-available-models.ts).
 *
 * The values a card leads with are the ones the run is actually using, and they
 * come only from what the CLI itself reported:
 *   model      `servedModel`, the model the CLI named in its own stream. Only
 *              Claude Code and Antigravity name the model in stream-json.
 *              Without that observation the model is unknown.
 *   thinking   the Antigravity model ID identifies its catalog effort tier.
 *              Other executors supply their requested level only.
 *
 * What Praxis asked the CLI for at dispatch is shown beside those, marked as
 * requested, whenever it adds something: the actual value is unknown, or the
 * CLI reported a different model. It is never shown as the actual value.
 *   requested model   `requestedModel`; without it, the older `model` field,
 *                     which Praxis fills from the same record while the CLI
 *                     has reported nothing (Praxis executors/run-registry.ts).
 *   requested level   `requestedEffort`. For Antigravity the level is part of
 *                     the agy display name Praxis passed ("Gemini 4 Neon
 *                     (High)"), and the registry's displayByEffort maps it back.
 * Nothing is filled from a default or from the executor's name.
 *
 * Display names come from the model registry, never from a list kept here; an
 * id the registry does not list is shown as recorded.
 */

import { CHAT_THINKING_LABELS, findRegistryModel, REGISTRY_EXECUTORS, type AvailableModels, type ChatThinkingLevel, type RegistryExecutor, type RegistryModel } from "./model-control";

/** Where the model a card leads with came from: the CLI's own report, or nowhere. */
export type RunModelSource = "reported" | "unknown";

export interface RunModelFields {
    executor?: string | null;
    servedModel?: string | null;
    requestedModel?: string | null;
    requestedEffort?: string | null;
    model?: string | null;
}

export interface RunModelLine {
    /** Effort tier attached to a model that the CLI confirmed. */
    servedEffort?: string;
    /** The model the run is using, as its CLI reported it, by display name. Null when unknown. */
    model: string | null;
    modelSource: RunModelSource;
    /**
     * The model Praxis asked for at dispatch, by display name, when it adds
     * something: the model is unknown, or the CLI reported a different one.
     * Otherwise null.
     */
    requestedModel: string | null;
    /**
     * The thinking level Praxis asked for at dispatch, by label, or null when
     * none was recorded.
     */
    requestedEffort: string | null;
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
            if (display === name || `${model.id}-${effort}` === name) return { model, effort };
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

/** Why the CLI's own report is missing, as a clause. */
function unreportedClause(executor: string | null): string {
    if (executor === "claude-code" || executor === "antigravity") return `${cliName(executor)} has not reported its model yet`;
    if (executor === "codex") return "Codex does not report the model it runs";
    return "no CLI has reported a model for this run";
}

export function runModelLine(run: RunModelFields | null | undefined, registry: AvailableModels | null | undefined): RunModelLine {
    const executor = text(run?.executor);
    const served = text(run?.servedModel);
    // Praxis's `model` is the served model once there is one, so it stands for the request only before that.
    const requestedId = text(run?.requestedModel) ?? (served ? null : text(run?.model));
    const servedVariant = served && executor === "antigravity" ? antigravityDisplay(registry, served) : null;
    const model = served ? registryDisplayName(registry, served, executor) : null;
    const requestedName = requestedId ? registryDisplayName(registry, requestedId, executor) : null;
    const requestedModel = requestedName && requestedName !== model ? requestedName : null;

    let effortId = text(run?.requestedEffort);
    let effortFromName = false;
    if (!effortId && executor === "antigravity" && requestedId) {
        const display = antigravityDisplay(registry, requestedId);
        if (display) {
            effortId = display.effort;
            effortFromName = true;
        }
    }
    const requestedEffort = effortId ? thinkingLabel(effortId) : null;

    const modelSentence = model
        ? `Model ${model}, as ${cliName(executor)} itself reported it${requestedModel ? `; Praxis asked for ${requestedModel} at dispatch` : ""}.`
        : `Model unknown: ${unreportedClause(executor)}${requestedModel ? `. Praxis asked for ${requestedModel} at dispatch, which does not confirm what runs.` : ", and Praxis recorded no request for this run."}`;
    const effortSentence = servedVariant
        ? `The reported model has ${thinkingLabel(servedVariant.effort)} effort.${requestedEffort && effortId !== servedVariant.effort ? ` Praxis requested ${requestedEffort}.` : ""}`
        : requestedEffort
        ? `Thinking level unknown: no CLI reports the level it runs at. Praxis asked for ${requestedEffort} at dispatch${effortFromName ? " (part of the model name it passed)" : ""}.`
        : "Thinking level unknown: none was recorded for this run, and a launch without one runs at the CLI's own default, which the CLI does not report.";
    return {
        model,
        ...(servedVariant && { servedEffort: thinkingLabel(servedVariant.effort) }),
        modelSource: model ? "reported" : "unknown",
        requestedModel,
        requestedEffort,
        description: `${modelSentence} ${effortSentence}`,
    };
}
