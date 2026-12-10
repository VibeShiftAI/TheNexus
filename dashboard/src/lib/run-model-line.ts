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
import { MODEL_NOT_REPORTED } from "./agent-run";

/** Where the model a card leads with came from: the CLI's own report, or nowhere. */
export type RunModelSource = "reported" | "unknown";

export interface RunModelFields {
    executor?: string | null;
    servedModel?: string | null;
    requestedModel?: string | null;
    requestedEffort?: string | null;
    model?: string | null;
    /**
     * Run status when the caller has it (Ops runs carry "active", "completed"
     * or "failed"). A finished run will report nothing more, so its sentences
     * say what it did not report instead of "not yet". Live cards omit it.
     */
    status?: string | null;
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
function unreportedClause(executor: string | null, finished: boolean): string {
    if (executor === "claude-code" || executor === "antigravity") {
        return finished ? `${cliName(executor)} did not report its model for this run` : `${cliName(executor)} has not reported its model yet`;
    }
    if (executor === "codex") return "Codex does not report the model it runs";
    return "no CLI has reported a model for this run";
}

/**
 * Why an Antigravity run's level is unknown and what changes that. agy puts
 * the level in the model name it reports ("Gemini 4 Argon (High)", or the
 * init id "gemini-4-argon-high"), so the level is known exactly when that
 * name matches a registry variant; each sentence says which part is missing.
 */
function antigravityLevelUnknown(served: string | null, registry: AvailableModels | null | undefined, finished: boolean): string {
    if (!served && finished) return "Thinking level unknown: Antigravity puts the level in the model name it reports, and it reported no name for this run.";
    if (!served) return "Thinking level unknown: Antigravity puts the level in the model name it reports, and it has not reported one yet. The level shows here once it does.";
    const models = registry?.executors?.antigravity?.models ?? [];
    if (!models.length) {
        return `Thinking level unknown: Antigravity reported ${served}, but there is no Antigravity model list to read its level from. Any model picker says why the list is missing and how to read it again.`;
    }
    const named = models.find(model => model.id === served || model.label === served);
    // agy lists some models with no levels to pick ("Gemini 4 Neon (XHigh)", the
    // orchestrators): the reported name is all there is to know about their level.
    if (named && !named.efforts?.length) return `Thinking level: Antigravity reported ${served}, which agy lists without separate levels, so there is no level to read apart from the model name.`;
    if (named) return `Thinking level unknown: Antigravity reported ${served}, a name without a level, so this run's level was not recorded.`;
    // The daily check's schedule, "15 5 * * *" in America/New_York (Praxis src/maintenance/executor-discovery.ts).
    return `Thinking level unknown: Antigravity reported ${served}, which the model list does not include, so its level cannot be read. Praxis reads the list again at its daily Executor CLI and model check (5:15 AM ET).`;
}

/** The model id Praxis asked for: `requestedModel`, else Praxis's `model`, which stands for the request only until a model is served. */
function requestedIdOf(run: RunModelFields | null | undefined): string | null {
    return text(run?.requestedModel) ?? (text(run?.servedModel) ? null : text(run?.model));
}

/**
 * The level an Antigravity request runs at, as the registry confirms it. agy
 * takes no effort flag: the level is part of the model name Praxis passed, so
 * it is the level of the registry variant that name is, or a level Praxis
 * stamped that the named model lists. Null otherwise: a name the registry does
 * not know is shown as recorded (it may already carry a level), and a
 * stamped "default" or an unlisted level is not one agy runs.
 */
function antigravityRequestedLevel(registry: AvailableModels | null | undefined, requestedId: string | null, stamped: string | null): string | null {
    if (!requestedId) return null;
    const variant = antigravityDisplay(registry, requestedId);
    if (variant) return variant.effort;
    const named = (registry?.executors?.antigravity?.models ?? []).find(model => model.id === requestedId || model.label === requestedId);
    const level = stamped?.toLowerCase() ?? null;
    return named && level && (named.efforts ?? []).includes(level) ? level : null;
}

export function runModelLine(run: RunModelFields | null | undefined, registry: AvailableModels | null | undefined): RunModelLine {
    const executor = text(run?.executor);
    const served = text(run?.servedModel);
    const finished = run?.status === "completed" || run?.status === "failed";
    const requestedId = requestedIdOf(run);
    const servedVariant = served && executor === "antigravity" ? antigravityDisplay(registry, served) : null;
    const model = served ? registryDisplayName(registry, served, executor) : null;
    const requestedName = requestedId ? registryDisplayName(registry, requestedId, executor) : null;
    const requestedModel = requestedName && requestedName !== model ? requestedName : null;

    // For Antigravity the level in the name Praxis passed is the one agy runs,
    // so it comes ahead of the thinking level Praxis stamped for the run.
    const requestedVariant = executor === "antigravity" && requestedId ? antigravityDisplay(registry, requestedId) : null;
    const effortId = requestedVariant?.effort ?? text(run?.requestedEffort);
    const effortFromName = Boolean(requestedVariant);
    const requestedEffort = effortId ? thinkingLabel(effortId) : null;

    const modelSentence = model
        ? `Model ${model}, as ${cliName(executor)} itself reported it${requestedModel ? `; Praxis asked for ${requestedModel} at dispatch` : ""}.`
        : `Model unknown: ${unreportedClause(executor, finished)}${requestedModel ? `. Praxis asked for ${requestedModel} at dispatch, which does not confirm what runs.` : ", and Praxis recorded no request for this run."}`;
    const askedFor = requestedEffort
        ? `Praxis asked for ${requestedEffort} at dispatch${effortFromName ? " (part of the model name it passed)" : ""}.`
        : null;
    const effortSentence = servedVariant
        ? `The reported model has ${thinkingLabel(servedVariant.effort)} effort.${requestedEffort && effortId !== servedVariant.effort ? ` Praxis requested ${requestedEffort}.` : ""}`
        : executor === "antigravity"
        ? `${antigravityLevelUnknown(served, registry, finished)} ${askedFor ?? "Praxis recorded no level for this run."}`
        : askedFor
        ? `Thinking level unknown: no CLI reports the level it runs at. ${askedFor}`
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

/** A run's model as one short label for a list row, with runModelLine's sentences as its hover title. */
export interface RunModelSummary {
    /** The reported model; else the request, marked "requested"; else "model not reported". */
    label: string;
    title: string;
}

/**
 * runModelLine for a list row (Ops runs, the executor drill-down). For
 * Antigravity the label keeps the level in the name, as agy shows it
 * ("Gemini 4 Argon (High)"), because the level is part of what agy runs. The
 * level added is only one the registry confirms (the reported or requested
 * variant); a name the registry does not know is shown as recorded.
 */
export function runModelSummary(run: RunModelFields | null | undefined, registry: AvailableModels | null | undefined): RunModelSummary {
    const line = runModelLine(run, registry);
    const agy = text(run?.executor) === "antigravity";
    const withLevel = (name: string, level: string | null | undefined) => (agy && level ? `${name} (${level})` : name);
    const requestedLevel = agy ? antigravityRequestedLevel(registry, requestedIdOf(run), text(run?.requestedEffort)) : null;
    const label = line.model
        ? withLevel(line.model, line.servedEffort)
        : line.requestedModel
        ? `${withLevel(line.requestedModel, requestedLevel && thinkingLabel(requestedLevel))}, requested`
        : MODEL_NOT_REPORTED;
    return { label, title: line.description };
}
