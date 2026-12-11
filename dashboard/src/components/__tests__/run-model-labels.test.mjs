// Builder and QA runs on the Ops console and in the executor drill-down show
// the model beside the executor: the CLI's report (agy's level kept in the
// name), else the request marked "requested", else "model not reported", with
// the reason in the hover title.
import test from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import OpsPage from "../../app/ops/page.tsx";
import { RunRow } from "../bridge/executor-detail.tsx";
import { LiveBoardStateProvider } from "../live-board-state.tsx";
import { __setConnectionLifecycleForTests, createConnectionLifecycle } from "../../lib/connection-lifecycle.ts";
import { resetAvailableModels } from "../../hooks/use-available-models.ts";
import { MODEL_REGISTRY } from "../../../test/fixtures/model-registry.mjs";

const T0 = Date.parse("2026-12-10T15:00:00Z");
const at = new Date(T0).toISOString();
const AGY_RUN = {
    taskId: "agy-build", title: "AGY BUILD", executor: "antigravity", kind: "task", phase: "building", status: "active",
    requestedModel: "Gemini 4 Argon (High)", servedModel: "gemini-4-argon-high", startedAt: at, updatedAt: at,
};
const QA_RUN = { taskId: "qa--agy-build", title: "QA REVIEW", executor: "codex", kind: "qa", phase: "testing", status: "completed", startedAt: at, updatedAt: at };
const AGY_WAITING = { ...AGY_RUN, taskId: "agy-wait", title: "AGY WAIT", servedModel: undefined };

const response = (body, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => body,
});

test("the executor drill-down shows a builder run's model with agy's level, and says when a QA run reported none", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
        await act(async () => root.render(createElement("div", null,
            createElement(RunRow, { key: "a", run: AGY_RUN, registry: MODEL_REGISTRY }),
            createElement(RunRow, { key: "w", run: AGY_WAITING, registry: MODEL_REGISTRY }),
            createElement(RunRow, { key: "q", run: QA_RUN, registry: MODEL_REGISTRY }),
        )));
        const [agy, waiting, qa] = [...container.querySelectorAll("[data-run-model]")];
        assert.equal(agy.textContent, "model Gemini 4 Argon (High)");
        assert.match(agy.getAttribute("title"), /^Model Gemini 4 Argon, as Antigravity itself reported it\. The reported model has High effort\.$/);
        assert.equal(waiting.textContent, "model Gemini 4 Argon (High), requested");
        assert.match(waiting.getAttribute("title"), /The level shows here once it does\. Praxis asked for High at dispatch \(part of the model name it passed\)\.$/);
        assert.equal(qa.textContent, "model not reported");
        assert.match(qa.getAttribute("title"), /^Model unknown: Codex does not report the model it runs, and Praxis recorded no request for this run\./);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

test("the Ops run list shows the model beside the executor", async (t) => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: T0 });
    resetAvailableModels();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (url) => {
        const path = String(url);
        if (path.includes("/api/model-control/available-models")) return Promise.resolve(response(MODEL_REGISTRY));
        if (path.includes("dispatch-state")) return Promise.resolve(response({ executors: { runs: [AGY_RUN, QA_RUN], sessions: [] } }));
        if (path.includes("/autonomy")) return Promise.resolve(response({ paused: false, flag: null, inFlight: [] }));
        if (path.includes("/council/sessions")) return Promise.resolve(response({ sessions: [] }));
        if (path.includes("/council/benches")) return Promise.resolve(response({ benches: [] }));
        if (path.includes("/local-queue/work")) {
            return Promise.resolve(response({ lmStudio: { available: false, models: [] }, background: { available: false, jobs: [], counts: {}, worker: null } }));
        }
        if (path.includes("/board")) return Promise.resolve(response([]));
        return Promise.resolve(response({}));
    };
    const lifecycle = createConnectionLifecycle({ probe: async () => "ok", target: window, isVisible: () => true, storage: null });
    __setConnectionLifecycleForTests(lifecycle);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
        await act(async () => root.render(createElement(LiveBoardStateProvider, null, createElement(OpsPage))));
        for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setImmediate(r)); });
        const rows = [...container.querySelectorAll("[data-run-model]")].map((el) => [el.previousElementSibling?.textContent, el.textContent]);
        assert.deepEqual(rows, [["antigravity", "Gemini 4 Argon (High)"], ["codex", "model not reported"]]);
        const agy = container.querySelector("[data-run-model]");
        assert.match(agy.getAttribute("title"), /as Antigravity itself reported it\. The reported model has High effort\./);
    } finally {
        act(() => root.unmount());
        // Drain the shared socket's and stream store's linger under this test's clock.
        t.mock.timers.tick(6_000);
        container.remove();
        lifecycle.dispose();
        __setConnectionLifecycleForTests(null);
        t.mock.timers.reset();
        globalThis.fetch = originalFetch;
        resetAvailableModels();
    }
});
