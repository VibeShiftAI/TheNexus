// The per-executor model dropdowns (morning-plan card, task dispatch console)
// read the model registry, not hand-kept lists. Drives the real hook against
// stubbed fetches.
import test from "node:test";
import assert from "node:assert/strict";
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { useExecutorModelOptions } from "../use-executor-models";
import { resetAvailableModels } from "../use-available-models";
import { MODEL_REGISTRY } from "../../../test/fixtures/model-registry.mjs";

const OPTIONS_STATE = {
    models: [
        { id: "anthropic-claude-opus", provider: "anthropic", display_name: "Claude Opus 5", api_model_id: "claude-opus-5" },
        { id: "openrouter-glm", provider: "openrouter", display_name: "GLM 5.2 (free)", api_model_id: "z-ai/glm-5.2:free" },
    ],
    claudeDefault: "claude-opus-5-5",
    codexDefault: "gpt-6-astra",
    antigravityDefault: "Gemini 4 Argon (High)",
};

async function render(registry, { registryStatus } = {}) {
    resetAvailableModels();
    const original = globalThis.fetch;
    globalThis.fetch = async (url) => {
        const path = String(url);
        if (path === "/api/model-control/available-models") {
            if (registryStatus) return { ok: false, status: registryStatus, json: async () => ({}) };
            return registry
                ? { ok: true, status: 200, json: async () => registry }
                : { ok: false, status: 404, json: async () => ({ error: "no model registry yet" }) };
        }
        if (path.startsWith("/api/model-control/options")) return { ok: true, status: 200, json: async () => OPTIONS_STATE };
        return { ok: false, status: 503, json: async () => ({}) };
    };
    let latest = null;
    function Probe() { latest = useExecutorModelOptions(); return null; }
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => { root.render(createElement(Probe)); });
    for (let i = 0; i < 4; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    return {
        get: () => latest,
        cleanup() {
            act(() => root.unmount());
            container.remove();
            globalThis.fetch = original;
            resetAvailableModels();
        },
    };
}

test("Claude, Codex and Antigravity options come from the model registry", async () => {
    const view = await render(MODEL_REGISTRY);
    try {
        const claude = view.get().optionsFor("claude-code");
        assert.deepEqual(
            claude.options.map((o) => [o.id, o.label, Boolean(o.older)]),
            [
                ["claude-opus-5-5", "Claude Opus 5.5", false],
                ["claude-fable-5-1", "Claude Fable 5.1", false],
                ["claude-sonnet-5-5", "Claude Sonnet 5.5", false],
                ["claude-haiku-4-5-20251001", "Claude Haiku 4.5", true],
                ["claude-opus-5", "Claude Opus 5", true],
                ["claude-opus-4-6", "Claude Opus 4.6", true],
            ],
        );
        assert.ok(claude.options.every((o) => o.provider === "anthropic"));
        assert.equal(claude.fallback, "claude-opus-5-5");
        assert.equal(claude.listMissing, false);

        const codex = view.get().optionsFor("codex");
        assert.deepEqual(codex.options.filter((o) => !o.older).map((o) => o.id), ["gpt-6.1-sol", "gpt-6-astra", "gpt-5.6-sol", "gpt-5.6-terra"]);
        assert.ok(!codex.options.some((o) => o.id === "gpt-reserve"), "hidden models are never offered");

        const agy = view.get().optionsFor("antigravity");
        assert.ok(agy.options.some((o) => o.id === "Gemini 4 Argon (High)"), "agy options are display names");
        assert.ok(agy.options.every((o) => o.provider === undefined), "agy spends the Google subscription, not a key");
        // A fresh list carries a fresh catalog state, so the picker shows no note.
        assert.deepEqual(agy.catalog, { kind: "fresh", executor: "antigravity", cli: "Antigravity" });

        // OpenRouter is outside the registry and still reads the discovered roster.
        assert.deepEqual(view.get().optionsFor("openrouter").options.map((o) => o.id), ["z-ai/glm-5.2:free"]);
        assert.equal(view.get().optionsFor("openrouter").catalog, null, "OpenRouter has no registry list to describe");
    } finally {
        view.cleanup();
    }
});

test("a stale Antigravity list keeps its models and carries Praxis's reason and last read", async () => {
    const stale = {
        ...MODEL_REGISTRY,
        executors: {
            ...MODEL_REGISTRY.executors,
            antigravity: { ...MODEL_REGISTRY.executors.antigravity, stale: "`agy models` failed: timed out", fetchedAt: "2026-12-08T10:15:00.000Z" },
        },
    };
    const view = await render(stale);
    try {
        const agy = view.get().optionsFor("antigravity");
        assert.ok(agy.options.some((o) => o.id === "Gemini 4 Argon (High)"), "the last list stays offered");
        assert.equal(agy.listMissing, false);
        assert.deepEqual(agy.catalog, {
            kind: "stale",
            executor: "antigravity",
            cli: "Antigravity",
            reason: "`agy models` failed: timed out",
            fetchedAt: "2026-12-08T10:15:00.000Z",
        });
        assert.equal(view.get().optionsFor("codex").catalog.kind, "fresh", "only the stale CLI is flagged");
    } finally {
        view.cleanup();
    }
});

test("a failed registry request says the dashboard could not load it", async () => {
    const view = await render(null, { registryStatus: 500 });
    try {
        const agy = view.get().optionsFor("antigravity");
        assert.equal(agy.listMissing, true);
        assert.deepEqual(agy.catalog, {
            kind: "missing",
            executor: "antigravity",
            cli: "Antigravity",
            cause: "load-failed",
            reason: "the dashboard could not load it (the Nexus API answered 500)",
        });
    } finally {
        view.cleanup();
    }
});

test("a missing registry offers no invented list and says so", async () => {
    const view = await render(null);
    try {
        for (const executor of ["claude-code", "codex", "antigravity"]) {
            const choices = view.get().optionsFor(executor);
            assert.deepEqual(choices.options, [], `${executor} has no hardcoded fallback`);
            assert.equal(choices.listMissing, true);
        }
        assert.equal(view.get().optionsFor("claude-code").fallback, "claude-opus-5-5", "the saved default still shows");
        assert.equal(view.get().optionsFor("openrouter").listMissing, false);
        // The server's 404 explanation reaches the picker as the missing reason.
        assert.deepEqual(view.get().optionsFor("antigravity").catalog, {
            kind: "missing",
            executor: "antigravity",
            cli: "Antigravity",
            cause: "no-registry",
            reason: "no model registry yet",
        });
    } finally {
        view.cleanup();
    }
});
