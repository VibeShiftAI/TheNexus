// Run history on the task screen shows which CLI and model ran, says when no
// model was recorded, never offers an Antigravity session as resumable, and
// the model picker explains a missing or stale model list with a next step.
import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { TaskDispatchConsole } from "../task-view/dispatch-console.tsx";
import { resetAvailableModels } from "../../hooks/use-available-models.ts";
import { MODEL_REGISTRY } from "../../../test/fixtures/model-registry.mjs";

const base = {
    task_id: "t1", project_id: null, kind: "dispatch", parent_id: null, tokens: null, tokens_estimated: 0,
    prompt: null, instructions: null, output: "Done.", error: null, outcome: "success", log_path: "/tmp/run.log",
    workspace: "/Volumes/Projects/Example", started_at: "2026-12-10T14:00:00.000Z", completed_at: "2026-12-10T14:05:00.000Z",
};
const agyRun = { ...base, id: "d-agy", executor: "antigravity", model: "Gemini 4 Argon (High)", session_id: "agy-session-0001" };
const codexRun = { ...base, id: "d-codex", executor: "codex", model: null, session_id: "codex-session-0002" };

const MISSING_REASON = "no model registry file at /Volumes/Projects/Praxis/data/model-registry.json (Praxis has not written one yet)";

async function mountConsole({ dispatches, registry }) {
    resetAvailableModels();
    const oldFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.includes("/api/model-control/available-models")) {
            return registry
                ? new Response(JSON.stringify(registry), { status: 200 })
                : new Response(JSON.stringify({ error: MISSING_REASON }), { status: 404 });
        }
        if (u.includes("/api/dispatches")) return new Response(JSON.stringify({ dispatches }), { status: 200 });
        if (u.includes("/api/dispatch-insight/")) return new Response("{}", { status: 503 });
        return new Response(JSON.stringify({}), { status: 200 });
    };
    const node = document.createElement("div");
    document.body.append(node);
    const root = createRoot(node);
    await act(async () => {
        root.render(React.createElement(TaskDispatchConsole, { taskId: "t1", projectId: null, defaultExecutor: "antigravity" }));
    });
    for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    return {
        node,
        article: (id) => node.querySelector(`#dispatch-${id}`),
        async cleanup() {
            await act(async () => root.unmount());
            node.remove();
            globalThis.fetch = oldFetch;
            resetAvailableModels();
        },
    };
}

test("history rows show the CLI and model, or say the model was not recorded", async () => {
    const view = await mountConsole({ dispatches: [agyRun, codexRun], registry: MODEL_REGISTRY });
    try {
        const agy = view.article("d-agy");
        assert.match(agy.textContent, /antigravity\s*Gemini 4 Argon \(High\)/, "the executor sits next to the display name that carries the level");
        const codex = view.article("d-codex");
        const chip = [...codex.querySelectorAll("span")].find((s) => s.textContent === "model not recorded");
        assert.ok(chip, "a run without a model says so");
        assert.equal(
            chip.getAttribute("title"),
            "Praxis recorded no model for this Codex run. Open the run and read its transcript for the model the CLI reported.",
        );
    } finally {
        await view.cleanup();
    }
});

test("an Antigravity session is never offered as resumable; a Codex one still is", async () => {
    const view = await mountConsole({ dispatches: [agyRun, codexRun], registry: MODEL_REGISTRY });
    try {
        // Praxis takes follow-ups only for Claude Code and Codex runs (FOLLOW_UP_EXECUTORS, Praxis src/executors/follow-up.ts).
        const unavailable = "A follow-up reply is not available for Antigravity runs: Praxis takes follow-up replies only for Claude Code and Codex runs. To continue this work, dispatch the task again from the bar above.";
        const agy = view.article("d-agy");
        const agySession = [...agy.querySelectorAll("span[title]")].find((s) => s.textContent.includes("agy-sess"));
        assert.equal(agySession.getAttribute("title"), `Antigravity session agy-session-0001. ${unavailable}`);
        assert.doesNotMatch(agySession.getAttribute("title"), /resumable/);
        // The newest run opens by default: no reply box, and the reason plus the next step instead.
        assert.equal(agy.querySelector("textarea")?.outerHTML ?? null, null);
        assert.equal(agy.querySelector("[data-follow-up-unavailable]")?.textContent ?? null, unavailable);

        const codex = view.article("d-codex");
        const codexSession = [...codex.querySelectorAll("span[title]")].find((s) => s.textContent.includes("codex-se"));
        assert.equal(codexSession.getAttribute("title"), "CLI session codex-session-0002: resumable with a follow-up");
        await act(async () => { codex.querySelector('[role="button"]').click(); });
        assert.ok(codex.querySelector("textarea"), "a Codex run with a session keeps its reply box");
        assert.equal(codex.querySelector("[data-follow-up-unavailable]")?.textContent ?? null, null);
    } finally {
        await view.cleanup();
    }
});

test("the model picker explains a missing model list with the server's reason and the next step", async () => {
    const view = await mountConsole({ dispatches: [], registry: null });
    try {
        const disabled = [...view.node.querySelectorAll("option")].find((o) => o.value === "__model-list-missing");
        assert.equal(disabled.textContent, "No model list: see the note below");
        const note = view.node.querySelector('[role="note"][data-model-catalog]');
        assert.equal(note.getAttribute("data-executor"), "antigravity");
        assert.match(note.textContent, new RegExp(`^Antigravity model list is missing: ${MISSING_REASON.replace(/[()./]/g, "\\$&")}\\. Praxis builds the model registry when it starts`));
        assert.match(note.textContent, /run curl -X POST http:\/\/127\.0\.0\.1:54322\/api\/models\/available\/refresh on the Mac running Praxis\.$/);
    } finally {
        await view.cleanup();
    }
});

test("the model picker flags a stale Antigravity list but keeps offering it", async () => {
    const stale = {
        ...MODEL_REGISTRY,
        executors: {
            ...MODEL_REGISTRY.executors,
            antigravity: { ...MODEL_REGISTRY.executors.antigravity, stale: "`agy models` failed: timed out", fetchedAt: "2026-12-08T10:15:00.000Z" },
        },
    };
    const view = await mountConsole({ dispatches: [], registry: stale });
    try {
        assert.ok([...view.node.querySelectorAll("option")].some((o) => o.value === "Gemini 4 Argon (High)"), "the last list stays offered");
        const note = view.node.querySelector('[role="note"][data-model-catalog]');
        assert.equal(note.getAttribute("data-model-catalog"), "stale");
        assert.match(note.textContent, /^Antigravity model list is stale: `agy models` failed: timed out; last read /);
    } finally {
        await view.cleanup();
    }
});
