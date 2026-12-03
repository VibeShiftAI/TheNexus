import test from "node:test";
import assert from "node:assert/strict";

import type { AvailableModels } from "../model-control";
import { registryDisplayName, runModelLine, thinkingLabel } from "../run-model-line";
import { MODEL_REGISTRY } from "../../../test/fixtures/model-registry.mjs";

const registry = MODEL_REGISTRY as unknown as AvailableModels;

test("a model the CLI reported is shown as reported, by its registry name; the level Praxis passed at launch is shown as requested", () => {
    const line = runModelLine({ executor: "claude-code", servedModel: "claude-opus-5-5", requestedModel: "claude-fable-5-1", requestedEffort: "high" }, registry);
    assert.equal(line.model, "Claude Opus 5.5", "the CLI's own report outranks what was asked for");
    assert.equal(line.modelSource, "reported");
    assert.equal(line.effort, "High");
    assert.equal(line.effortSource, "requested");
    assert.match(line.description, /Model Claude Opus 5\.5, as Claude Code itself reported it\./);
    assert.match(line.description, /Thinking level High, as Praxis recorded it at dispatch; no CLI reports the level it runs at, so it is not confirmed\./);
});

test("a dated Claude id is the registry's model of that version", () => {
    assert.equal(runModelLine({ executor: "claude-code", servedModel: "claude-haiku-4-5-20251001" }, registry).model, "Claude Haiku 4.5");
    assert.equal(registryDisplayName(registry, "claude-opus-5-5-20261101", "claude-code"), "Claude Opus 5.5");
});

test("a model only Praxis recorded is shown as requested, never as confirmed", () => {
    const codex = runModelLine({ executor: "codex", requestedModel: "gpt-6-astra", requestedEffort: "xhigh" }, registry);
    assert.deepEqual([codex.model, codex.modelSource, codex.effort, codex.effortSource], ["GPT-6 Astra", "requested", "X-High", "requested"]);
    assert.match(codex.description, /Model GPT-6 Astra, as Praxis recorded it at dispatch; Codex does not report the model it runs, so it is not confirmed\./);

    const claude = runModelLine({ executor: "claude-code", requestedModel: "claude-sonnet-5-5" }, registry);
    assert.equal(claude.modelSource, "requested");
    assert.match(claude.description, /Claude Code has not reported its model yet/);

    // The older field Praxis fills from the same record (or the open CLI session's model) is no better than requested.
    const legacy = runModelLine({ executor: "codex", model: "gpt-5.6-sol" }, registry);
    assert.deepEqual([legacy.model, legacy.modelSource], ["GPT-5.6 Sol", "requested"]);
});

test("nothing recorded reads unknown: no default model, no default level, nothing taken from the executor's name", () => {
    for (const executor of ["claude-code", "codex", "antigravity", null]) {
        const line = runModelLine({ executor, model: "  ", requestedModel: "", servedModel: null }, registry);
        assert.equal(line.model, null, `${executor}: model`);
        assert.equal(line.modelSource, "unknown");
        assert.equal(line.effort, null, `${executor}: level`);
        assert.equal(line.effortSource, "unknown");
        assert.match(line.description, /^Model unknown: Praxis recorded none for this run\. Thinking level unknown: none was recorded for this run, and a launch without one runs at the CLI's own default, which the CLI does not report\.$/);
    }
    assert.equal(runModelLine(null, registry).modelSource, "unknown");
});

test("an id the registry does not list is shown as recorded, and no registry at all still names nothing it was not given", () => {
    assert.equal(runModelLine({ executor: "codex", requestedModel: "gpt-7-nova" }, registry).model, "gpt-7-nova");
    const bare = runModelLine({ executor: "claude-code", servedModel: "claude-opus-5-5", requestedEffort: "max" }, null);
    assert.deepEqual([bare.model, bare.effort], ["claude-opus-5-5", "Max"]);
});

test("Antigravity: the level is part of the display name Praxis passed, and the registry maps it back", () => {
    const line = runModelLine({ executor: "antigravity", requestedModel: "Gemini 4 Argon (High)" }, registry);
    assert.deepEqual([line.model, line.modelSource, line.effort, line.effortSource], ["Gemini 4 Argon", "requested", "High", "requested"]);
    assert.match(line.description, /Antigravity does not report the model it runs/);
    assert.match(line.description, /\(part of the model name it passed\)/);
    // A display name the registry does not know stays as recorded, with no level read into it.
    const unknown = runModelLine({ executor: "antigravity", requestedModel: "Gemini 9 (Turbo)" }, registry);
    assert.deepEqual([unknown.model, unknown.effort], ["Gemini 9 (Turbo)", null]);
});

test("thinking labels are the chat picker's, and an unlisted level is shown as recorded", () => {
    assert.equal(thinkingLabel("xhigh"), "X-High");
    assert.equal(thinkingLabel("ULTRA"), "Ultra");
    assert.equal(thinkingLabel("turbo"), "turbo");
});
