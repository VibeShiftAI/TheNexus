import test from "node:test";
import assert from "node:assert/strict";

import type { AvailableModels } from "../model-control";
import { registryDisplayName, runModelLine, runModelSummary, thinkingLabel } from "../run-model-line";
import { MODEL_REGISTRY } from "../../../test/fixtures/model-registry.mjs";

const registry = MODEL_REGISTRY as unknown as AvailableModels;

test("the model a CLI reported is the actual model, by its registry name; a different request is kept beside it; the level is unknown with the request beside it", () => {
    const line = runModelLine({ executor: "claude-code", servedModel: "claude-opus-5-5", requestedModel: "claude-fable-5-1", requestedEffort: "high" }, registry);
    assert.equal(line.model, "Claude Opus 5.5", "the CLI's own report is the actual model");
    assert.equal(line.modelSource, "reported");
    assert.equal(line.requestedModel, "Claude Fable 5.1", "the CLI ran another model than the one asked for, so the request is kept, apart");
    assert.equal(line.requestedEffort, "High", "the level Praxis asked for, kept apart: no CLI reports the level it runs at");
    assert.equal(line.description,
        "Model Claude Opus 5.5, as Claude Code itself reported it; Praxis asked for Claude Fable 5.1 at dispatch. "
        + "Thinking level unknown: no CLI reports the level it runs at. Praxis asked for High at dispatch.");

    // A request the report matches adds nothing, so it is not repeated.
    const same = runModelLine({ executor: "claude-code", servedModel: "claude-opus-5-5-20261101", requestedModel: "claude-opus-5-5", requestedEffort: "xhigh" }, registry);
    assert.deepEqual([same.model, same.requestedModel, same.requestedEffort], ["Claude Opus 5.5", null, "X-High"]);
    assert.match(same.description, /^Model Claude Opus 5\.5, as Claude Code itself reported it\. Thinking level unknown/);
});

test("a dated Claude id is the registry's model of that version", () => {
    assert.equal(runModelLine({ executor: "claude-code", servedModel: "claude-haiku-4-5-20251001" }, registry).model, "Claude Haiku 4.5");
    assert.equal(registryDisplayName(registry, "claude-opus-5-5-20261101", "claude-code"), "Claude Opus 5.5");
});

test("a model only Praxis recorded is never the actual model: the model reads unknown and the request is kept apart", () => {
    const codex = runModelLine({ executor: "codex", requestedModel: "gpt-6-astra", requestedEffort: "xhigh" }, registry);
    assert.deepEqual([codex.model, codex.modelSource, codex.requestedModel, codex.requestedEffort], [null, "unknown", "GPT-6 Astra", "X-High"]);
    assert.equal(codex.description,
        "Model unknown: Codex does not report the model it runs. Praxis asked for GPT-6 Astra at dispatch, which does not confirm what runs. "
        + "Thinking level unknown: no CLI reports the level it runs at. Praxis asked for X-High at dispatch.");

    const claude = runModelLine({ executor: "claude-code", requestedModel: "claude-sonnet-5-5" }, registry);
    assert.deepEqual([claude.model, claude.modelSource, claude.requestedModel], [null, "unknown", "Claude Sonnet 5.5"]);
    assert.match(claude.description, /^Model unknown: Claude Code has not reported its model yet\. Praxis asked for Claude Sonnet 5\.5 at dispatch/);

    // The older field Praxis fills from the same record stands for the request while nothing was reported.
    const legacy = runModelLine({ executor: "codex", model: "gpt-5.6-sol" }, registry);
    assert.deepEqual([legacy.model, legacy.modelSource, legacy.requestedModel], [null, "unknown", "GPT-5.6 Sol"]);
    // Once the CLI has reported, Praxis's `model` is that report, not the request.
    const reported = runModelLine({ executor: "claude-code", servedModel: "claude-opus-5-5", model: "claude-opus-5-5" }, registry);
    assert.deepEqual([reported.model, reported.requestedModel], ["Claude Opus 5.5", null]);
});

test("nothing recorded reads unknown: no default model, no default level, nothing taken from the executor's name", () => {
    const clause: Record<string, string> = {
        "claude-code": "Claude Code has not reported its model yet",
        codex: "Codex does not report the model it runs",
        antigravity: "Antigravity has not reported its model yet",
        none: "no CLI has reported a model for this run",
    };
    // Antigravity names its level inside the model name it reports, so its
    // sentence says that name is what is missing and when the level appears.
    const level: Record<string, string> = {
        antigravity: "Thinking level unknown: Antigravity puts the level in the model name it reports, and it has not reported one yet. "
            + "The level shows here once it does. Praxis recorded no level for this run.",
    };
    const cliDefault = "Thinking level unknown: none was recorded for this run, and a launch without one runs at the CLI's own default, which the CLI does not report.";
    for (const executor of ["claude-code", "codex", "antigravity", null]) {
        const line = runModelLine({ executor, model: "  ", requestedModel: "", servedModel: null }, registry);
        assert.deepEqual([line.model, line.modelSource, line.requestedModel, line.requestedEffort], [null, "unknown", null, null], `${executor}`);
        assert.equal(line.description,
            `Model unknown: ${clause[executor ?? "none"]}, and Praxis recorded no request for this run. `
            + (level[executor ?? "none"] ?? cliDefault));
    }
    assert.equal(runModelLine(null, registry).modelSource, "unknown");
});

test("an id the registry does not list is shown as recorded, and no registry at all still names nothing it was not given", () => {
    assert.equal(runModelLine({ executor: "codex", requestedModel: "gpt-7-nova" }, registry).requestedModel, "gpt-7-nova");
    const bare = runModelLine({ executor: "claude-code", servedModel: "claude-opus-5-5", requestedEffort: "max" }, null);
    assert.deepEqual([bare.model, bare.requestedModel, bare.requestedEffort], ["claude-opus-5-5", null, "Max"]);
});

test("Antigravity: the model is unknown; the requested level is part of the display name Praxis passed, and the registry maps it back", () => {
    const line = runModelLine({ executor: "antigravity", requestedModel: "Gemini 4 Argon (High)" }, registry);
    assert.deepEqual([line.model, line.modelSource, line.requestedModel, line.requestedEffort], [null, "unknown", "Gemini 4 Argon", "High"]);
    assert.match(line.description, /^Model unknown: Antigravity has not reported its model yet\. Praxis asked for Gemini 4 Argon at dispatch/);
    assert.match(line.description, /Praxis asked for High at dispatch \(part of the model name it passed\)\.$/);
    // A display name the registry does not know stays as recorded, with no level read into it.
    const unknown = runModelLine({ executor: "antigravity", requestedModel: "Gemini 9 (Turbo)" }, registry);
    assert.deepEqual([unknown.requestedModel, unknown.requestedEffort], ["Gemini 9 (Turbo)", null]);
});

test("an Antigravity init ID names the served variant when the request used its display label", () => {
    const line = runModelLine({ executor: "antigravity", servedModel: "gemini-4-argon-low", requestedModel: "Gemini 4 Argon (Low)" }, registry);
    assert.deepEqual([line.model, line.modelSource, line.servedEffort, line.requestedModel], ["Gemini 4 Argon", "reported", "Low", null]);
    assert.match(line.description, /The reported model has Low effort\./);
    const changed = runModelLine({ executor: "antigravity", servedModel: "gemini-4-argon-low", requestedModel: "Gemini 4 Argon (High)" }, registry);
    assert.match(changed.description, /reported model has Low effort\. Praxis requested High\./);
});

test("Antigravity: an unknown level says which part of the reported name is missing and what changes it", () => {
    // Not reported yet: the level arrives with the name.
    const waiting = runModelLine({ executor: "antigravity", requestedModel: "Gemini 4 Argon (High)" }, registry);
    assert.match(waiting.description,
        /Thinking level unknown: Antigravity puts the level in the model name it reports, and it has not reported one yet\. The level shows here once it does\. Praxis asked for High at dispatch \(part of the model name it passed\)\.$/);
    assert.doesNotMatch(waiting.description, /no CLI reports the level/, "agy does report it, inside the name");

    // A finished run will report nothing more, so it says what it did not report.
    const finished = runModelLine({ executor: "antigravity", requestedModel: "Gemini 4 Argon (High)", status: "completed" }, registry);
    assert.match(finished.description, /^Model unknown: Antigravity did not report its model for this run\. /);
    assert.match(finished.description, /and it reported no name for this run\. Praxis asked for High at dispatch/);
    assert.doesNotMatch(finished.description, /yet|once it does/);

    // A reported name the list does not include: why the level cannot be read and when the list is read again.
    const unlisted = runModelLine({ executor: "antigravity", servedModel: "Gemini 5 Neon (High)" }, registry);
    assert.equal(unlisted.description,
        "Model Gemini 5 Neon (High), as Antigravity itself reported it. "
        + "Thinking level unknown: Antigravity reported Gemini 5 Neon (High), which the model list does not include, so its level cannot be read. "
        + "Praxis reads the list again at its daily Executor CLI and model check (5:15 AM ET). Praxis recorded no level for this run.");

    // A reported base id carries no level at all.
    const bareId = runModelLine({ executor: "antigravity", servedModel: "gemini-4-argon", requestedEffort: "low" }, registry);
    assert.match(bareId.description, /Antigravity reported gemini-4-argon, a name without a level, so this run's level was not recorded\. Praxis asked for Low at dispatch\.$/);

    // A model agy lists with no levels (its XHigh variants, the orchestrators): the name is the whole story.
    const withFixed = structuredClone(MODEL_REGISTRY) as unknown as AvailableModels;
    withFixed.executors!.antigravity!.models.push({ id: "gemini-4-argon-xhigh", label: "Gemini 4 Argon (XHigh)", efforts: [] } as never);
    for (const reported of ["gemini-4-argon-xhigh", "Gemini 4 Argon (XHigh)"]) {
        const fixed = runModelLine({ executor: "antigravity", servedModel: reported }, withFixed);
        assert.equal(fixed.model, "Gemini 4 Argon (XHigh)");
        assert.equal(fixed.servedEffort, undefined, "no level is invented for it");
        assert.match(fixed.description,
            new RegExp(`Thinking level: Antigravity reported ${reported.replace(/[()]/g, "\\$&")}, which agy lists without separate levels, so there is no level to read apart from the model name\\. Praxis recorded no level for this run\\.$`));
        assert.doesNotMatch(fixed.description, /a name without a level/, "the XHigh name does carry its level");
        assert.equal(runModelSummary({ executor: "antigravity", servedModel: reported }, withFixed).label, "Gemini 4 Argon (XHigh)");
    }

    // No model list to read the level from: say so and where to find out why.
    const noList = runModelLine({ executor: "antigravity", servedModel: "Gemini 4 Argon (High)" }, null);
    assert.match(noList.description,
        /Antigravity reported Gemini 4 Argon \(High\), but there is no Antigravity model list to read its level from\. Any model picker says why the list is missing and how to read it again\./);
});

test("a run's model summary keeps the CLI's name, marks a request as requested, and says when nothing was reported", () => {
    const served = runModelSummary({ executor: "antigravity", servedModel: "gemini-4-argon-low", requestedModel: "Gemini 4 Argon (Low)" }, registry);
    assert.equal(served.label, "Gemini 4 Argon (Low)", "agy's level stays in the name, as agy shows it");
    assert.equal(served.title, runModelLine({ executor: "antigravity", servedModel: "gemini-4-argon-low", requestedModel: "Gemini 4 Argon (Low)" }, registry).description);

    assert.equal(runModelSummary({ executor: "antigravity", requestedModel: "Gemini 4 Argon (High)", status: "active" }, registry).label, "Gemini 4 Argon (High), requested");
    assert.equal(runModelSummary({ executor: "codex", requestedModel: "gpt-6-astra", requestedEffort: "xhigh" }, registry).label, "GPT-6 Astra, requested");
    assert.equal(runModelSummary({ executor: "claude-code", servedModel: "claude-opus-5-5" }, registry).label, "Claude Opus 5.5");
    const none = runModelSummary({ executor: "antigravity", status: "failed" }, registry);
    assert.equal(none.label, "model not reported");
    assert.match(none.title, /^Model unknown: Antigravity did not report its model for this run, and Praxis recorded no request for this run\./);
});

test("an Antigravity request's label adds only a level the registry confirms: never twice, never Default", () => {
    // A display name the registry does not know already carries agy's level, so the stamped level is not added again.
    assert.equal(runModelSummary({ executor: "antigravity", requestedModel: "Gemini 4 Argon (High)", requestedEffort: "high" }, null).label, "Gemini 4 Argon (High), requested");
    assert.equal(runModelSummary({ executor: "antigravity", requestedModel: "Gemini 9 (Turbo)", requestedEffort: "high" }, registry).label, "Gemini 9 (Turbo), requested");

    // A model agy lists without levels: a stamped "default" is not a level it runs.
    const withFixed = structuredClone(MODEL_REGISTRY) as unknown as AvailableModels;
    withFixed.executors!.antigravity!.models.push({ id: "gemini-4-argon-xhigh", label: "Gemini 4 Argon (XHigh)", efforts: [] } as never);
    assert.equal(runModelSummary({ executor: "antigravity", requestedModel: "Gemini 4 Argon (XHigh)", requestedEffort: "default" }, withFixed).label, "Gemini 4 Argon (XHigh), requested");

    // The level in a variant name is the one agy runs, so it wins over the stamped level, in the label and the description.
    const named = { executor: "antigravity", requestedModel: "Gemini 4 Argon (High)", requestedEffort: "default" };
    assert.equal(runModelSummary(named, registry).label, "Gemini 4 Argon (High), requested");
    assert.equal(runModelLine(named, registry).requestedEffort, "High");
    assert.match(runModelLine(named, registry).description, /Praxis asked for High at dispatch \(part of the model name it passed\)\.$/);

    // A bare model id with a stamped level the model lists reads as that variant; a level it does not list adds nothing.
    assert.equal(runModelSummary({ executor: "antigravity", requestedModel: "gemini-4-argon", requestedEffort: "high" }, registry).label, "Gemini 4 Argon (High), requested");
    assert.equal(runModelSummary({ executor: "antigravity", requestedModel: "gemini-4-argon", requestedEffort: "default" }, registry).label, "Gemini 4 Argon, requested");
    assert.equal(runModelSummary({ executor: "antigravity", requestedModel: "gemini-4-argon", requestedEffort: "xhigh" }, registry).label, "Gemini 4 Argon, requested");
});

test("thinking labels are the chat picker's, and an unlisted level is shown as recorded", () => {
    assert.equal(thinkingLabel("xhigh"), "X-High");
    assert.equal(thinkingLabel("ULTRA"), "Ultra");
    assert.equal(thinkingLabel("turbo"), "turbo");
});
