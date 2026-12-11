// The Model Control ladder card, mounted against a fake
// /api/praxis/models/ladder-settings. Since 2026-12-03 Praxis serves one
// position per complexity level (1 to 5), each with its own first choice and
// fallback on the other CLI ("auto" or a model), the thinking level it runs
// at, and whether it is on the starting assignment. Every position offers
// every model class (flagship, mid, light) of both CLIs, grouped by CLI;
// "auto" runs the same class on the other CLI. A Praxis that serves no
// positions (an older one, before its restart) gets a notice and no editor.
import test from "node:test";
import assert from "node:assert/strict";
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";

import { ModelLadderSettings, automaticFallbackFor, automaticOptionLabel } from "../model-ladder-settings.tsx";
import { resetAvailableModels } from "../../hooks/use-available-models.ts";
import { MODEL_REGISTRY } from "../../../test/fixtures/model-registry.mjs";

const MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra", "gpt-6-luna"];
const VIEW = {
    positions: [
        { position: 1, model: "claude-haiku-5-5", fallback: "auto", resolvedFallback: "gpt-6-luna", thinkingLevel: "medium", starting: true },
        { position: 2, model: "claude-sonnet-5-5", fallback: "auto", resolvedFallback: "gpt-6.1-terra", thinkingLevel: "medium", starting: true },
        { position: 3, model: "claude-opus-5-5", fallback: "auto", resolvedFallback: "gpt-6.2-astra", thinkingLevel: "high", starting: false },
        { position: 4, model: "claude-opus-5-5", fallback: "gpt-6.2-sol", resolvedFallback: "gpt-6.2-sol", thinkingLevel: "xhigh", starting: false },
        { position: 5, model: "gpt-6.2-astra", fallback: "auto", resolvedFallback: "claude-opus-5-5", thinkingLevel: "max", starting: false },
    ],
    models: MODELS,
    modelsByPosition: { 1: MODELS, 2: MODELS, 3: MODELS, 4: MODELS, 5: MODELS },
    labels: {
        "claude-opus-5-5": "Opus 5.5", "claude-sonnet-5-5": "Sonnet 5.5", "claude-haiku-5-5": "Haiku 5.5",
        "gpt-6.2-sol": "GPT-6.2 Sol", "gpt-6.2-astra": "GPT-6.2 Astra", "gpt-6.1-terra": "GPT-6.1 Terra", "gpt-6-luna": "GPT-6 Luna",
    },
    providers: {
        "claude-opus-5-5": "Claude Code", "claude-sonnet-5-5": "Claude Code", "claude-haiku-5-5": "Claude Code",
        "gpt-6.2-sol": "Codex", "gpt-6.2-astra": "Codex", "gpt-6.1-terra": "Codex", "gpt-6-luna": "Codex",
    },
    classes: {
        "claude-opus-5-5": "flagship", "claude-sonnet-5-5": "mid", "claude-haiku-5-5": "light",
        "gpt-6.2-sol": "flagship", "gpt-6.2-astra": "flagship", "gpt-6.1-terra": "mid", "gpt-6-luna": "light",
    },
    automaticFallbacks: {
        "claude-opus-5-5": "gpt-6.2-astra", "claude-sonnet-5-5": "gpt-6.1-terra", "claude-haiku-5-5": "gpt-6-luna",
        "gpt-6.2-sol": "claude-opus-5-5", "gpt-6.2-astra": "claude-opus-5-5", "gpt-6.1-terra": "claude-sonnet-5-5", "gpt-6-luna": "claude-haiku-5-5",
    },
    notices: [],
};

const position = (n) => `Position ${n} · complexity ${n}`;

// The card also reads the model registry (/api/model-control/available-models)
// for its stale or missing list notes; `registry` is what that request returns.
// `ladder`, when given, answers the ladder read in place of `view`.
async function mount(view, { registry = MODEL_REGISTRY, ladder } = {}) {
    const original = globalThis.fetch;
    const puts = [];
    resetAvailableModels();
    globalThis.fetch = async (url, init = {}) => {
        if (String(url) === "/api/model-control/available-models") {
            return registry
                ? { ok: true, status: 200, json: async () => registry }
                : { ok: false, status: 404, json: async () => ({ error: "no model registry file yet" }) };
        }
        if (init.method === "PUT") {
            const body = JSON.parse(init.body);
            puts.push(body);
            const positions = view.positions.map((p) => ({ ...p, ...body.positions[String(p.position)], starting: false }));
            return { ok: true, status: 200, json: async () => ({ ...view, positions }) };
        }
        if (ladder) return ladder();
        return { ok: true, status: 200, json: async () => view };
    };
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => { root.render(createElement(ModelLadderSettings)); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    return {
        host,
        puts,
        select: (name) => host.querySelector(`select[aria-label="${name}"]`),
        group: (name) => host.querySelector(`[role="group"][aria-label="${name}"]`),
        cleanup: () => { act(() => root.unmount()); host.remove(); globalThis.fetch = original; resetAvailableModels(); },
    };
}

const groupsOf = (select) => [...select.querySelectorAll("optgroup")].map((g) => [g.label, [...g.querySelectorAll("option")].map((o) => o.textContent)]);

async function choose(select, value) {
    await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(select), "value").set;
        setter.call(select, value);
        select.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
}

async function clickSave(view) {
    const button = [...view.host.querySelectorAll("button")].find((b) => b.textContent === "Save ladder");
    await act(async () => { button.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

test("five positions, one per complexity level, each with its own first choice and fallback; the three groups are gone", async () => {
    const view = await mount(VIEW);
    try {
        const groups = [...view.host.querySelectorAll('[role="group"]')].map((g) => g.getAttribute("aria-label"));
        assert.deepEqual(groups, [1, 2, 3, 4, 5].map(position));
        assert.deepEqual([1, 2, 3, 4, 5].map((n) => view.select(`${position(n)}: first choice`).value),
            ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5", "claude-opus-5-5", "gpt-6.2-astra"]);
        assert.deepEqual([1, 2, 3, 4, 5].map((n) => view.select(`${position(n)}: fallback`).value), ["auto", "auto", "auto", "gpt-6.2-sol", "auto"]);
        assert.doesNotMatch(view.host.textContent, /routine|Bulk of the work|Top tier|Advanced work|complexity 1–3/i);
        assert.match(view.host.textContent, /the higher of its complexity and risk scores/);
    } finally { view.cleanup(); }
});

test("every position offers every class of both CLIs, grouped by CLI and named by class", async () => {
    const view = await mount(VIEW);
    try {
        const expected = [
            ["Claude Code", ["Opus 5.5 · flagship", "Sonnet 5.5 · mid", "Haiku 5.5 · light"]],
            ["Codex", ["GPT-6.2 Sol · flagship", "GPT-6.2 Astra · flagship", "GPT-6.1 Terra · mid", "GPT-6 Luna · light"]],
        ];
        for (const n of [1, 2, 3, 4, 5]) assert.deepEqual(groupsOf(view.select(`${position(n)}: first choice`)), expected, `position ${n}`);
        assert.match(view.host.textContent, /Fable is never on the ladder/);
    } finally { view.cleanup(); }
});

test("Automatic names the same class on the other CLI, and the fallback menu offers only that CLI's models", async () => {
    const view = await mount(VIEW);
    try {
        const autoText = (n) => view.select(`${position(n)}: fallback`).querySelector('option[value="auto"]').textContent;
        assert.deepEqual([1, 2, 3, 5].map(autoText), ["Automatic · GPT-6 Luna", "Automatic · GPT-6.1 Terra", "Automatic · GPT-6.2 Astra", "Automatic · Opus 5.5"]);
        const one = view.select(`${position(1)}: fallback`);
        assert.equal(one.closest("label").textContent.startsWith("If Claude Code can't take it"), true);
        assert.deepEqual(groupsOf(one), [["Codex", ["GPT-6.2 Sol · flagship", "GPT-6.2 Astra · flagship", "GPT-6.1 Terra · mid", "GPT-6 Luna · light"]]]);
    } finally { view.cleanup(); }
});

test("each position shows its thinking level and whether it runs the starting assignment", async () => {
    const view = await mount(VIEW);
    try {
        assert.match(view.group(position(1)).textContent, /Thinks at medium · starting assignment/);
        assert.match(view.group(position(4)).textContent, /Thinks at xhigh/);
        assert.doesNotMatch(view.group(position(4)).textContent, /starting assignment/);
        await choose(view.select(`${position(3)}: first choice`), "claude-sonnet-5-5");
        assert.match(view.group(position(3)).textContent, /Thinking level set on save/);
    } finally { view.cleanup(); }
});

test("moving a position's first choice to the other CLI resets its fallback, and Save sends all five positions", async () => {
    const view = await mount(VIEW);
    try {
        await choose(view.select(`${position(4)}: first choice`), "gpt-6.1-terra");
        const four = view.select(`${position(4)}: fallback`);
        assert.equal(four.value, "auto");
        assert.equal(four.querySelector('option[value="auto"]').textContent, "Automatic · Sonnet 5.5");
        await choose(view.select(`${position(1)}: fallback`), "gpt-6.1-terra");
        await clickSave(view);
        assert.deepEqual(view.puts, [{
            positions: {
                1: { model: "claude-haiku-5-5", fallback: "gpt-6.1-terra" },
                2: { model: "claude-sonnet-5-5", fallback: "auto" },
                3: { model: "claude-opus-5-5", fallback: "auto" },
                4: { model: "gpt-6.1-terra", fallback: "auto" },
                5: { model: "gpt-6.2-astra", fallback: "auto" },
            },
        }]);
        assert.ok(view.host.querySelector('[role="status"]'), "Ladder saved");
        assert.equal(view.select(`${position(4)}: first choice`).value, "gpt-6.1-terra");
    } finally { view.cleanup(); }
});

test("a refused save shows Praxis's reason", async () => {
    const original = globalThis.fetch;
    const view = await mount(VIEW);
    try {
        globalThis.fetch = async () => ({ ok: false, status: 400, json: async () => ({ error: "Not allowed: position 1 claude-fable-5-2." }) });
        await clickSave(view);
        assert.equal(view.host.querySelector('[role="alert"]').textContent, "Not allowed: position 1 claude-fable-5-2.");
    } finally { view.cleanup(); globalThis.fetch = original; }
});

test("Praxis's notices about the saved file are shown", async () => {
    const notice = "This ladder was saved as three groups (complexity 1 to 3, 4 and 5) before each level had its own position. Positions 3, 4 and 5 carry those picks; positions 1 and 2 run the starting assignment. Save in Model Control to keep the five positions.";
    const view = await mount({ ...VIEW, notices: [notice] });
    try {
        assert.deepEqual([...view.host.querySelectorAll('[role="note"]')].map((n) => n.textContent), [notice]);
    } finally { view.cleanup(); }
});

test("a Praxis that serves no positions (an older one, before its restart) gets a notice and nothing to save", async () => {
    const view = await mount({ models: MODELS, labels: VIEW.labels, providers: VIEW.providers });
    try {
        assert.equal(view.host.querySelectorAll("select").length, 0);
        assert.equal([...view.host.querySelectorAll("button")].some((b) => b.textContent === "Save ladder"), false);
        assert.match(view.host.querySelector('[role="note"]').textContent, /older version without a position per complexity level/);
    } finally { view.cleanup(); }
});

// "auto" never moves a task to another class: when the other CLI offers no
// model of the first choice's class, Praxis serves null with the reason, and
// the card says "none" and that the task waits, instead of naming a heavier
// model (2026-12-03 QA repair).
test("Automatic behind a class the other CLI lacks says none and why, and never names a heavier model", async () => {
    const models = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "gpt-6.2-astra"];
    const view = await mount({
        ...VIEW,
        positions: [
            { position: 1, model: "claude-haiku-5-5", fallback: "auto", resolvedFallback: null, fallbackGap: "Codex lists no light model", thinkingLevel: "medium", starting: true },
            { position: 2, model: "claude-sonnet-5-5", fallback: "auto", resolvedFallback: null, fallbackGap: "Codex lists no mid model", thinkingLevel: "medium", starting: true },
            { position: 3, model: "claude-opus-5-5", fallback: "auto", resolvedFallback: "gpt-6.2-astra", thinkingLevel: "high", starting: false },
            { position: 4, model: "claude-opus-5-5", fallback: "auto", resolvedFallback: "gpt-6.2-astra", thinkingLevel: "xhigh", starting: false },
            { position: 5, model: "claude-opus-5-5", fallback: "auto", resolvedFallback: "gpt-6.2-astra", thinkingLevel: "max", starting: false },
        ],
        models,
        modelsByPosition: { 1: models, 2: models, 3: models, 4: models, 5: models },
        automaticFallbacks: { "claude-opus-5-5": "gpt-6.2-astra", "claude-sonnet-5-5": null, "claude-haiku-5-5": null, "gpt-6.2-astra": "claude-opus-5-5" },
        automaticFallbackGaps: { "claude-sonnet-5-5": "Codex lists no mid model", "claude-haiku-5-5": "Codex lists no light model" },
    });
    try {
        const autoText = (n) => view.select(`${position(n)}: fallback`).querySelector('option[value="auto"]').textContent;
        assert.deepEqual([1, 2, 3].map(autoText), ["Automatic · none (Codex lists no light model)", "Automatic · none (Codex lists no mid model)", "Automatic · GPT-6.2 Astra"]);
        assert.match(view.group(position(1)).textContent, /No fallback: when Claude Code can't take it, the task waits\./);
        assert.doesNotMatch(view.group(position(3)).textContent, /No fallback/);
        assert.match(view.host.textContent, /it never moves a task to another class/);
        // A first choice moved to the light class shows the gap before it is saved.
        await choose(view.select(`${position(3)}: first choice`), "claude-haiku-5-5");
        assert.equal(autoText(3), "Automatic · none (Codex lists no light model)");
        // A chosen fallback model replaces the note.
        await choose(view.select(`${position(1)}: fallback`), "gpt-6.2-astra");
        assert.doesNotMatch(view.group(position(1)).textContent, /No fallback/);
    } finally { view.cleanup(); }
});

test("the Automatic label: the model it runs, none with the reason in either CLI direction, or plain when Praxis did not say", () => {
    const labels = VIEW.labels;
    assert.equal(automaticOptionLabel("gpt-6-luna", undefined, labels), "Automatic · GPT-6 Luna");
    assert.equal(automaticOptionLabel(null, "Codex lists no light model", labels), "Automatic · none (Codex lists no light model)");
    assert.equal(automaticOptionLabel(null, "Claude Code lists no mid model", labels), "Automatic · none (Claude Code lists no mid model)");
    assert.equal(automaticOptionLabel(null, undefined, labels), "Automatic · none (the other CLI offers no model of this class)");
    assert.equal(automaticOptionLabel(undefined, undefined, labels), "Automatic");
});

// VIEW has the shape Praxis main serves before task f7c2a738 (src/routes/ops.ts
// ladderView at Praxis 3a07bf6a4): Claude Code and Codex models only, and no
// per-position map for Antigravity, because that Praxis offers no agy model on
// the ladder. The card then says nothing about Antigravity.
test("a Praxis that offers no Antigravity model gets no Antigravity paragraph", async () => {
    const view = await mount(VIEW);
    try {
        assert.ok(view.select(`${position(1)}: first choice`), "the ladder is loaded");
        assert.match(view.host.textContent, /Every position offers the newest version of every Claude Code and Codex model line/);
        assert.doesNotMatch(view.host.textContent, /Antigravity/);
        assert.deepEqual(groupsOf(view.select(`${position(1)}: first choice`)).map(([g]) => g), ["Claude Code", "Codex"]);
    } finally { view.cleanup(); }
});

// With task f7c2a738 every position also offers every model the Antigravity
// CLI lists, saved as cli:antigravity/<agy id> because agy lists Claude models
// under Claude Code's ids. Praxis names the CLI per model, so the card groups
// them under Antigravity and keeps a fallback off its first choice's CLI.
// AGY_VIEW is what that task's Praxis commits from 6125fff63 to before
// a761104ca serve: "auto" behind each agy model is listed per model, by the agy
// model's class, and no per-position map comes with it.
const AGY ={ "cli:antigravity/gemini-4-neon": "Gemini 4 Neon", "cli:antigravity/gemini-4-neon-xhigh": "Gemini 4 Neon (XHigh)", "cli:antigravity/claude-opus-5-5": "Claude Opus 5.5" };
const AGY_MODELS = [...MODELS, ...Object.keys(AGY)];
const AGY_VIEW = {
    ...VIEW,
    positions: [
        ...VIEW.positions.slice(0, 3),
        { position: 4, model: "cli:antigravity/gemini-4-neon", fallback: "gpt-6.2-astra", resolvedFallback: "gpt-6.2-astra", thinkingLevel: "high", starting: false },
        { position: 5, model: "cli:antigravity/gemini-4-neon-xhigh", fallback: "auto", resolvedFallback: "claude-opus-5-5", thinkingLevel: "default", starting: false },
    ],
    models: AGY_MODELS,
    modelsByPosition: { 1: AGY_MODELS, 2: AGY_MODELS, 3: AGY_MODELS, 4: AGY_MODELS, 5: AGY_MODELS },
    labels: { ...VIEW.labels, ...AGY },
    providers: { ...VIEW.providers, ...Object.fromEntries(Object.keys(AGY).map((m) => [m, "Antigravity"])) },
    classes: { ...VIEW.classes, ...Object.fromEntries(Object.keys(AGY).map((m) => [m, "flagship"])) },
    automaticFallbacks: { ...VIEW.automaticFallbacks, ...Object.fromEntries(Object.keys(AGY).map((m) => [m, "claude-opus-5-5"])) },
};

test("Antigravity's models are offered under their own CLI, as a first choice and as a fallback behind Claude Code or Codex", async () => {
    const view = await mount(AGY_VIEW);
    try {
        const agyGroup = ["Antigravity", ["Gemini 4 Neon · flagship", "Gemini 4 Neon (XHigh) · flagship", "Claude Opus 5.5 · flagship"]];
        assert.deepEqual(groupsOf(view.select(`${position(1)}: first choice`)).map(([g]) => g), ["Claude Code", "Codex", "Antigravity"]);
        assert.deepEqual(groupsOf(view.select(`${position(1)}: first choice`))[2], agyGroup);
        assert.equal(view.select(`${position(4)}: first choice`).value, "cli:antigravity/gemini-4-neon");
        // Behind a Claude Code first choice the fallback offers Codex and Antigravity; behind an Antigravity one, Claude Code and Codex.
        assert.deepEqual(groupsOf(view.select(`${position(1)}: fallback`)).map(([g]) => g), ["Codex", "Antigravity"]);
        const four = view.select(`${position(4)}: fallback`);
        assert.equal(four.closest("label").textContent.startsWith("If Antigravity can't take it"), true);
        assert.deepEqual(groupsOf(four).map(([g]) => g), ["Claude Code", "Codex"]);
        assert.equal(four.value, "gpt-6.2-astra");
        assert.equal(view.select(`${position(5)}: fallback`).querySelector('option[value="auto"]').textContent, "Automatic · Opus 5.5");
        assert.match(view.group(position(4)).textContent, /Thinks at high/);
        // An agy variant that carries its effort takes no thinking level, and the card says so instead of "Thinks at default".
        assert.match(view.group(position(5)).textContent, /Takes no thinking level: its CLI lists none for this model/);
        assert.doesNotMatch(view.host.textContent, /Thinks at default/);
        assert.match(view.host.textContent, /Every model the Antigravity CLI lists is offered too/);
        assert.match(view.host.textContent, /Behind an Antigravity first choice, Automatic looks on Claude Code, then Codex\./);
    } finally { view.cleanup(); }
});

test("an Antigravity pick saves as its cli:antigravity value and reloads in place", async () => {
    const view = await mount(AGY_VIEW);
    try {
        await choose(view.select(`${position(3)}: first choice`), "cli:antigravity/claude-opus-5-5");
        assert.equal(view.select(`${position(3)}: fallback`).value, "auto", "an Automatic fallback stays Automatic");
        await choose(view.select(`${position(2)}: fallback`), "cli:antigravity/gemini-4-neon");
        await clickSave(view);
        assert.deepEqual(view.puts, [{
            positions: {
                1: { model: "claude-haiku-5-5", fallback: "auto" },
                2: { model: "claude-sonnet-5-5", fallback: "cli:antigravity/gemini-4-neon" },
                3: { model: "cli:antigravity/claude-opus-5-5", fallback: "auto" },
                4: { model: "cli:antigravity/gemini-4-neon", fallback: "gpt-6.2-astra" },
                5: { model: "cli:antigravity/gemini-4-neon-xhigh", fallback: "auto" },
            },
        }]);
        // The saved ladder reloads with the picks in place.
        assert.equal(view.select(`${position(3)}: first choice`).value, "cli:antigravity/claude-opus-5-5");
        assert.equal(view.select(`${position(2)}: fallback`).value, "cli:antigravity/gemini-4-neon");
    } finally { view.cleanup(); }
});

test("a first choice moved onto a third CLI keeps its chosen fallback; one moved onto the fallback's CLI resets it", async () => {
    const view = await mount(AGY_VIEW);
    try {
        // Position 4 runs Antigravity first with a Codex fallback: Claude Code first leaves that fallback valid.
        await choose(view.select(`${position(4)}: first choice`), "claude-opus-5-5");
        const four = view.select(`${position(4)}: fallback`);
        assert.equal(four.value, "gpt-6.2-astra");
        assert.ok(four.closest("label").textContent.startsWith("If Claude Code can't take it"));
        // Codex first would put the fallback on the same CLI, so it goes back to Automatic.
        await choose(view.select(`${position(4)}: first choice`), "gpt-6.2-sol");
        assert.equal(view.select(`${position(4)}: fallback`).value, "auto");

        // Position 1: Claude Code first with a Codex fallback, then Antigravity first keeps the Codex fallback.
        await choose(view.select(`${position(1)}: fallback`), "gpt-6-luna");
        await choose(view.select(`${position(1)}: first choice`), "cli:antigravity/gemini-4-neon");
        assert.equal(view.select(`${position(1)}: fallback`).value, "gpt-6-luna");

        await clickSave(view);
        assert.deepEqual(view.puts[0].positions[1], { model: "cli:antigravity/gemini-4-neon", fallback: "gpt-6-luna" });
        assert.deepEqual(view.puts[0].positions[4], { model: "gpt-6.2-sol", fallback: "auto" });
    } finally { view.cleanup(); }
});

// From Praxis a761104ca "auto" behind an Antigravity first choice is the
// newest version of the model the position starts on (Praxis
// src/routing/ladder-settings.ts automaticLadderFallback): a Gemini id reads as
// a flagship, so "by class" put Opus behind an agy pick at position 1. Position
// 5 starts on GPT-6 Astra, so behind an agy pick there it is the newest Astra
// these menus list, GPT-6.2 Astra. Praxis serves it per position as
// antigravityAutomaticFallbacks and leaves agy models out of automaticFallbacks.
const BEHIND_AGY = { 1: "claude-haiku-5-5", 2: "claude-sonnet-5-5", 3: "claude-opus-5-5", 4: "claude-opus-5-5", 5: "gpt-6.2-astra" };
const AGY_BY_POSITION_VIEW = {
    ...AGY_VIEW,
    automaticFallbacks: VIEW.automaticFallbacks,
    antigravityAutomaticFallbacks: BEHIND_AGY,
};

test("Automatic behind an Antigravity first choice names the newest version of the model the position starts on, read per position", async () => {
    const view = await mount(AGY_BY_POSITION_VIEW);
    try {
        const autoText = (n) => view.select(`${position(n)}: fallback`).querySelector('option[value="auto"]').textContent;
        assert.equal(autoText(5), "Automatic · GPT-6.2 Astra");
        // Light at position 1 and mid at 2, where reading the agy model's class named a flagship.
        await choose(view.select(`${position(1)}: first choice`), "cli:antigravity/gemini-4-neon");
        await choose(view.select(`${position(2)}: first choice`), "cli:antigravity/gemini-4-neon");
        assert.deepEqual([1, 2].map(autoText), ["Automatic · Haiku 5.5", "Automatic · Sonnet 5.5"]);
        assert.doesNotMatch(view.group(position(1)).textContent, /No fallback/);
        // Back on Claude Code, position 1's Automatic is the same class on Codex again.
        await choose(view.select(`${position(1)}: first choice`), "claude-haiku-5-5");
        assert.equal(autoText(1), "Automatic · GPT-6 Luna");
        assert.match(view.host.textContent, /Behind an Antigravity first choice, Automatic runs the newest version of the model the position starts on, so the fallback keeps the position's class\./);
        assert.doesNotMatch(view.host.textContent, /looks on Claude Code, then Codex/);
    } finally { view.cleanup(); }
});

test("automaticFallbackFor: per position behind an Antigravity model, per model otherwise and from a Praxis without the map", () => {
    assert.equal(automaticFallbackFor(AGY_BY_POSITION_VIEW, 1, "cli:antigravity/gemini-4-neon"), "claude-haiku-5-5");
    assert.equal(automaticFallbackFor(AGY_BY_POSITION_VIEW, 5, "cli:antigravity/gemini-4-neon"), "gpt-6.2-astra");
    assert.equal(automaticFallbackFor(AGY_BY_POSITION_VIEW, 1, "claude-haiku-5-5"), "gpt-6-luna");
    assert.equal(automaticFallbackFor(AGY_BY_POSITION_VIEW, 1, "gpt-6.2-astra"), "claude-opus-5-5");
    // A Praxis without the map (6125fff63 to before a761104ca): the per-model value, whatever the position.
    assert.equal(automaticFallbackFor(AGY_VIEW, 1, "cli:antigravity/gemini-4-neon"), "claude-opus-5-5");
    assert.equal(automaticFallbackFor({ ...AGY_VIEW, automaticFallbacks: {} }, 1, "cli:antigravity/gemini-4-neon"), undefined);
    assert.equal(automaticFallbackFor(null, 1, "cli:antigravity/gemini-4-neon"), undefined);
});

// Praxis builds each position's menu from the model registry it writes, so a
// stale or missing list is said on the card, with the next step.
const REFRESH = "curl -X POST http://127.0.0.1:54322/api/models/available/refresh";

// The Antigravity note follows what the ladder can offer. Praxis main before
// task f7c2a738 (VIEW's shape) puts no agy model on the ladder, so agy's list
// changes nothing on this card and is not said there. A Praxis from a761104ca
// serves antigravityAutomaticFallbacks whatever agy lists, and offers no agy
// model while agy's list is empty: there the note is what says why.
const AGY_STALE = { ...MODEL_REGISTRY.executors.antigravity, stale: "`agy models` failed: timed out", fetchedAt: "2026-12-08T10:15:00.000Z" };
const AGY_EMPTY = { ...MODEL_REGISTRY.executors.antigravity, models: [], stale: "`agy models` failed: agy: command not found", fetchedAt: null };
const withAgy = (agy) => ({ ...MODEL_REGISTRY, executors: { ...MODEL_REGISTRY.executors, antigravity: agy } });
const AGY_LIST_EMPTY_VIEW = { ...VIEW, antigravityAutomaticFallbacks: BEHIND_AGY };

test("a stale Antigravity list is named on the ladder card with its next step; fresh lists add nothing", async () => {
    const fresh = await mount(AGY_BY_POSITION_VIEW);
    try {
        assert.equal(fresh.host.querySelectorAll("[data-model-catalog]").length, 0);
    } finally { fresh.cleanup(); }

    const view = await mount(AGY_BY_POSITION_VIEW, { registry: withAgy(AGY_STALE) });
    try {
        const notes = [...view.host.querySelectorAll("[data-model-catalog]")];
        assert.deepEqual(notes.map((n) => [n.getAttribute("data-model-catalog"), n.getAttribute("data-executor")]), [["stale", "antigravity"]]);
        assert.ok(notes[0].textContent.startsWith("Antigravity model list is stale: `agy models` failed: timed out; last read "));
        assert.ok(notes[0].textContent.endsWith(`to read it now, run ${REFRESH} on the Mac running Praxis.`));
        assert.ok(view.select(`${position(1)}: first choice`), "the positions stay editable beside the note");
    } finally { view.cleanup(); }
});

test("a Praxis that takes agy on the ladder but has no agy list to offer says why no agy model is offered", async () => {
    // What such a Praxis serves while agy's list is empty: no agy model at any position (the card offers what it is sent).
    assert.ok(![...AGY_LIST_EMPTY_VIEW.models, ...Object.values(AGY_LIST_EMPTY_VIEW.modelsByPosition).flat()].some((m) => m.startsWith("cli:antigravity/")),
        "fixture: the view offers no agy model");
    const view = await mount(AGY_LIST_EMPTY_VIEW, { registry: withAgy(AGY_EMPTY) });
    try {
        const notes = [...view.host.querySelectorAll("[data-model-catalog]")];
        assert.deepEqual(notes.map((n) => [n.getAttribute("data-model-catalog"), n.getAttribute("data-executor")]), [["missing", "antigravity"]]);
        assert.ok(notes[0].textContent.startsWith("Antigravity model list is missing: Praxis could not read it (`agy models` failed: agy: command not found) and has no earlier list to keep. "));
        assert.ok(notes[0].textContent.endsWith(`to read it now, run ${REFRESH} on the Mac running Praxis.`));
    } finally { view.cleanup(); }
});

test("against Praxis main a stale or empty Antigravity list is not said on the ladder card", async () => {
    for (const agy of [AGY_STALE, AGY_EMPTY]) {
        const view = await mount(VIEW, { registry: withAgy(agy) });
        try {
            assert.ok(view.select(`${position(1)}: first choice`), "the ladder is loaded");
            assert.equal(view.host.querySelectorAll("[data-model-catalog]").length, 0, agy.stale);
            assert.doesNotMatch(view.host.textContent, /Antigravity/);
        } finally { view.cleanup(); }
    }
});

test("with no registry the ladder card says so once for every CLI it can offer, with the step to build it", async () => {
    for (const [shape, ladder, executors, names] of [
        ["Praxis main", VIEW, "claude-code codex", "Claude Code and Codex"],
        ["a Praxis that takes agy on the ladder", AGY_LIST_EMPTY_VIEW, "claude-code codex antigravity", "Claude Code, Codex and Antigravity"],
    ]) {
        const view = await mount(ladder, { registry: null });
        try {
            const notes = [...view.host.querySelectorAll("[data-model-catalog]")];
            assert.equal(notes.length, 1, shape);
            assert.equal(notes[0].getAttribute("data-executor"), executors, shape);
            assert.ok(notes[0].textContent.startsWith(`${names} model lists are missing: no model registry file yet. Praxis builds the model registry when it starts`), shape);
        } finally { view.cleanup(); }
    }
});

test("the ladder card says nothing of the model lists until its ladder is in, and nothing when the ladder cannot load", async () => {
    // Which CLIs the menus hold is known only from the ladder, so no note names two CLIs first and three once it is in.
    let arrive;
    const loading = await mount(AGY_LIST_EMPTY_VIEW, { registry: null, ladder: () => new Promise((resolve) => { arrive = resolve; }) });
    try {
        assert.match(loading.host.textContent, /Loading ladder/);
        assert.equal(loading.host.querySelectorAll("[data-model-catalog]").length, 0, "no note while the ladder loads");
        await act(async () => { arrive({ ok: true, status: 200, json: async () => AGY_LIST_EMPTY_VIEW }); await new Promise((r) => setTimeout(r, 0)); });
        assert.ok(loading.select(`${position(1)}: first choice`), "the ladder is in");
        assert.deepEqual([...loading.host.querySelectorAll("[data-model-catalog]")].map((n) => n.getAttribute("data-executor")), ["claude-code codex antigravity"]);
    } finally { loading.cleanup(); }

    // A ladder that cannot load leaves no menus, so there is nothing for a note on their lists to explain.
    const failed = await mount(AGY_LIST_EMPTY_VIEW, { registry: null, ladder: async () => ({ ok: false, status: 502, json: async () => ({ error: "Praxis is not reachable" }) }) });
    try {
        assert.equal(failed.host.querySelector('[role="alert"]')?.textContent, "Praxis is not reachable");
        assert.equal(failed.select(`${position(1)}: first choice`), null);
        assert.equal(failed.host.querySelectorAll("[data-model-catalog]").length, 0);
    } finally { failed.cleanup(); }
});
