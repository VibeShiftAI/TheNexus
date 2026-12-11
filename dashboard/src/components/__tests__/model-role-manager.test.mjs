// The Call-site Roles card on Model Control, mounted against a fake
// /api/model-control. Its "Subscription CLIs" group comes from the
// cliAssignments the server builds from the model registry
// (server/services/model-registry.js cliAssignmentOptions: a bare
// `cli:<backend>` CLI default plus `cli:<backend>/<id>` for each current
// model, labelled "<label> (<CLI>)", with the model's efforts). A CLI model
// that lists efforts gets a thinking level, saved as `@<level>` on the
// assignment, which the Nexus resolver and Praxis's parseCliAssignment read.
import test from "node:test";
import assert from "node:assert/strict";
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";

import { ModelRoleManager } from "../model-role-manager.tsx";
import { resetAvailableModels } from "../../hooks/use-available-models.ts";
import { MODEL_REGISTRY } from "../../../test/fixtures/model-registry.mjs";

const option = (backend, cli, id, label, efforts) => id
    ? { value: `cli:${backend}/${id}`, label: `${label} (${cli})`, backend, efforts }
    : { value: `cli:${backend}`, label: `${cli} (CLI default)`, backend, efforts: [] };

// Efforts as the real registry lists them on 2026-12-10 (agy reports its own as high, medium, low).
const CLI_ASSIGNMENTS = [
    option("claude-code", "Claude Code"),
    option("claude-code", "Claude Code", "claude-opus-5-5", "Opus 5.5", ["low", "medium", "high", "xhigh", "max"]),
    option("codex", "Codex"),
    option("codex", "Codex", "gpt-6-astra", "GPT-6 Astra", ["low", "medium", "high", "xhigh", "max", "ultra"]),
    option("antigravity", "Antigravity"),
    option("antigravity", "Antigravity", "gemini-4-neon", "Gemini 4 Neon", ["high", "medium", "low"]),
    option("antigravity", "Antigravity", "gemini-4-neon-xhigh", "Gemini 4 Neon (XHigh)", []),
    option("antigravity", "Antigravity", "claude-opus-5-5", "Claude Opus 5.5", ["low", "medium", "high"]),
];

/** The label server/services/model-control.js resolveCliLane gives a `cli:` role. */
function cliLaneLabel(assignment) {
    const rest = assignment.slice("cli:".length);
    const at = rest.lastIndexOf("@");
    const thinking = at === -1 ? null : rest.slice(at + 1);
    const beforeAt = at === -1 ? rest : rest.slice(0, at);
    const [backend, ...model] = beforeAt.split("/");
    return ["CLI lane", backend, model.join("/") || null, thinking && `${thinking} thinking`].filter(Boolean).join(" · ");
}

function resolvedRole(role, assignment) {
    const cli = assignment.startsWith("cli:");
    return {
        role,
        assignment,
        is_active: true,
        resolvedProvider: cli ? "cli" : "local",
        resolvedModel: cli ? null : "gemma",
        resolvedLabel: cli ? cliLaneLabel(assignment) : "Gemma",
    };
}

// The card also reads the model registry (/api/model-control/available-models)
// for its stale or missing list notes; `registry` is what that request returns.
async function mount(assignments, { registry = MODEL_REGISTRY } = {}) {
    const original = globalThis.fetch;
    const saved = new Map(Object.entries(assignments));
    const puts = [];
    resetAvailableModels();
    globalThis.fetch = async (url, init = {}) => {
        const path = String(url);
        if (path === "/api/model-control/available-models") {
            return { ok: true, status: 200, json: async () => registry };
        }
        if (init.method === "PUT") {
            const role = decodeURIComponent(path.split("/roles/")[1]);
            const body = JSON.parse(init.body);
            puts.push({ role, ...body });
            saved.set(role, body.assignment);
            return { ok: true, status: 200, json: async () => resolvedRole(role, body.assignment) };
        }
        if (path.startsWith("/api/model-control/roles")) {
            return { ok: true, status: 200, json: async () => ({ roles: [...saved].map(([role, value]) => resolvedRole(role, value)) }) };
        }
        if (path.startsWith("/api/model-control/options")) {
            return {
                ok: true,
                status: 200,
                json: async () => ({ cliAssignments: CLI_ASSIGNMENTS, models: [{ id: "gemma", name: "Gemma", provider: "local" }], aliases: [] }),
            };
        }
        throw new Error(`unexpected fetch ${path}`);
    };
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => { root.render(createElement(ModelRoleManager)); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    return {
        host,
        puts,
        select: (name) => host.querySelector(`select[aria-label="${name}"]`),
        resolved: () => [...host.querySelectorAll("[data-role-resolved]")].map((n) => n.textContent),
        cleanup: () => { act(() => root.unmount()); host.remove(); globalThis.fetch = original; resetAvailableModels(); },
    };
}

async function choose(select, value) {
    await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(select), "value").set;
        setter.call(select, value);
        select.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

const optionTexts = (select) => [...select.querySelectorAll("option")].map((o) => o.textContent);
const selectedText = (select) => select.selectedOptions[0]?.textContent;

test("the role picker offers Antigravity's models beside Claude Code's and Codex's", async () => {
    const view = await mount({ "ingestion.summary": "cli:claude-code" });
    try {
        const group = view.select("ingestion.summary model").querySelector('optgroup[label="Subscription CLIs"]');
        assert.deepEqual([...group.querySelectorAll("option")].map((o) => o.textContent), [
            "Claude Code (CLI default)",
            "Opus 5.5 (Claude Code)",
            "Codex (CLI default)",
            "GPT-6 Astra (Codex)",
            "Antigravity (CLI default)",
            "Gemini 4 Neon (Antigravity)",
            "Gemini 4 Neon (XHigh) (Antigravity)",
            "Claude Opus 5.5 (Antigravity)",
        ]);
        // The bare CLI default lists no efforts, so it has no level control.
        assert.equal(view.select("ingestion.summary thinking level"), null);
    } finally {
        view.cleanup();
    }
});

test("a role saved on an Antigravity model and level reopens as that model and level, and names the CLI", async () => {
    const view = await mount({ "ingestion.summary": "cli:antigravity/gemini-4-neon@high" });
    try {
        const model = view.select("ingestion.summary model");
        assert.equal(model.value, "cli:antigravity/gemini-4-neon");
        assert.equal(selectedText(model), "Gemini 4 Neon (Antigravity)");
        // No raw "as saved" entry: the saved value is a model the picker offers.
        assert.equal(optionTexts(model).includes("cli:antigravity/gemini-4-neon@high"), false);
        const level = view.select("ingestion.summary thinking level");
        assert.equal(level.value, "high");
        assert.deepEqual(optionTexts(level), ["Default", "Low", "Medium", "High"]);
        assert.deepEqual(view.resolved(), ["→ CLI lane · antigravity · gemini-4-neon · high thinking"]);
    } finally {
        view.cleanup();
    }
});

test("a level change saves it on the assignment, and Default saves the bare model", async () => {
    const view = await mount({ "ingestion.summary": "cli:antigravity/gemini-4-neon@high" });
    try {
        await choose(view.select("ingestion.summary thinking level"), "low");
        assert.deepEqual(view.puts.at(-1), { role: "ingestion.summary", assignment: "cli:antigravity/gemini-4-neon@low", is_active: true });
        assert.equal(view.select("ingestion.summary thinking level").value, "low");

        await choose(view.select("ingestion.summary thinking level"), "");
        assert.deepEqual(view.puts.at(-1), { role: "ingestion.summary", assignment: "cli:antigravity/gemini-4-neon", is_active: true });
        assert.equal(view.select("ingestion.summary model").value, "cli:antigravity/gemini-4-neon");
        assert.equal(view.select("ingestion.summary thinking level").value, "");
        assert.deepEqual(view.resolved(), ["→ CLI lane · antigravity · gemini-4-neon"]);
    } finally {
        view.cleanup();
    }
});

test("moving to another model keeps a level it lists and drops one it does not", async () => {
    const view = await mount({ "ingestion.summary": "cli:antigravity/gemini-4-neon@high" });
    try {
        await choose(view.select("ingestion.summary model"), "cli:antigravity/claude-opus-5-5");
        assert.equal(view.puts.at(-1).assignment, "cli:antigravity/claude-opus-5-5@high");
        assert.equal(view.select("ingestion.summary thinking level").value, "high");

        // agy's XHigh variant is its own model with no efforts: no level to keep or pick.
        await choose(view.select("ingestion.summary model"), "cli:antigravity/gemini-4-neon-xhigh");
        assert.equal(view.puts.at(-1).assignment, "cli:antigravity/gemini-4-neon-xhigh");
        assert.equal(view.select("ingestion.summary thinking level"), null);

        // The same rule across CLIs: ultra is a Codex level, so it drops on the move to agy.
        await choose(view.select("ingestion.summary model"), "cli:codex/gpt-6-astra");
        await choose(view.select("ingestion.summary thinking level"), "ultra");
        assert.equal(view.puts.at(-1).assignment, "cli:codex/gpt-6-astra@ultra");
        await choose(view.select("ingestion.summary model"), "cli:antigravity/gemini-4-neon");
        assert.equal(view.puts.at(-1).assignment, "cli:antigravity/gemini-4-neon", "agy's Gemini 4 Neon lists no ultra");
    } finally {
        view.cleanup();
    }
});

test("a saved level the model does not list stays selected and says so", async () => {
    const view = await mount({ "ingestion.summary": "cli:antigravity/gemini-4-neon@xhigh" });
    try {
        const level = view.select("ingestion.summary thinking level");
        assert.equal(level.value, "xhigh");
        assert.equal(selectedText(level), "X-High (model does not list it)");
        assert.deepEqual(optionTexts(level), ["Default", "X-High (model does not list it)", "Low", "Medium", "High"]);
    } finally {
        view.cleanup();
    }
});

test("a saved assignment the picker does not offer stays visible as saved, with no level control", async () => {
    const view = await mount({ "ingestion.summary": "cli:antigravity/Gemini 4 Neon (High)", "brain.chat": "alias:local_default" });
    try {
        const agy = view.select("ingestion.summary model");
        assert.equal(agy.value, "cli:antigravity/Gemini 4 Neon (High)");
        assert.equal(selectedText(agy), "cli:antigravity/Gemini 4 Neon (High)");
        assert.equal(view.select("ingestion.summary thinking level"), null);
        assert.equal(view.select("brain.chat model").value, "alias:local_default");
        assert.equal(view.select("brain.chat thinking level"), null);
    } finally {
        view.cleanup();
    }
});

// The Subscription CLIs group comes from the model registry, so a stale or
// missing CLI list is said on the card, with the next step.
test("a stale Antigravity list is named on the roles card; fresh lists add nothing", async () => {
    const fresh = await mount({ "ingestion.summary": "cli:antigravity/gemini-4-neon@high" });
    try {
        assert.equal(fresh.host.querySelectorAll("[data-model-catalog]").length, 0);
    } finally {
        fresh.cleanup();
    }

    const agy = { ...MODEL_REGISTRY.executors.antigravity, stale: "`agy models` failed: timed out", fetchedAt: "2026-12-08T10:15:00.000Z" };
    const view = await mount(
        { "ingestion.summary": "cli:antigravity/gemini-4-neon@high" },
        { registry: { ...MODEL_REGISTRY, executors: { ...MODEL_REGISTRY.executors, antigravity: agy } } },
    );
    try {
        const notes = [...view.host.querySelectorAll("[data-model-catalog]")];
        assert.deepEqual(notes.map((n) => [n.getAttribute("data-model-catalog"), n.getAttribute("data-executor")]), [["stale", "antigravity"]]);
        assert.ok(notes[0].textContent.startsWith("Antigravity model list is stale: `agy models` failed: timed out; last read "));
        assert.ok(notes[0].textContent.endsWith("to read it now, run curl -X POST http://127.0.0.1:54322/api/models/available/refresh on the Mac running Praxis."));
        // The saved role still reopens as its model and level beside the note.
        assert.equal(view.select("ingestion.summary model").value, "cli:antigravity/gemini-4-neon");
        assert.equal(view.select("ingestion.summary thinking level").value, "high");
    } finally {
        view.cleanup();
    }
});

// The card lists current models only (cliAssignmentOptions), so a CLI whose
// list holds older models alone has nothing to offer and says so.
test("a CLI that lists only older models is named on the roles card", async () => {
    const olderOnly = { ...MODEL_REGISTRY.executors.codex, models: MODEL_REGISTRY.executors.codex.models.map((m) => ({ ...m, current: false })) };
    const view = await mount(
        { "ingestion.summary": "cli:antigravity/gemini-4-neon@high" },
        { registry: { ...MODEL_REGISTRY, executors: { ...MODEL_REGISTRY.executors, codex: olderOnly } } },
    );
    try {
        const notes = [...view.host.querySelectorAll("[data-model-catalog]")];
        assert.deepEqual(notes.map((n) => [n.getAttribute("data-model-catalog"), n.getAttribute("data-executor")]), [["missing", "codex"]]);
        assert.ok(notes[0].textContent.startsWith("Codex model list is missing: the model registry lists only older Codex models, and this picker offers current ones. "));
    } finally {
        view.cleanup();
    }
});
