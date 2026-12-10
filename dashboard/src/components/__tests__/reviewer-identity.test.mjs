// The task screen names who reviewed a completion: the reviewer's CLI and the
// model its run recorded, or "model not recorded", in the QA review panel and
// the completion evidence dossier; each linked run log names its model too.
import test from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { QaReviewPanel } from "../task-view/qa-review-panel.tsx";
import { EvidenceDossierPanel } from "../task-view/evidence-dossier-panel.tsx";

const review = {
    task_id: "qa--t1", project_id: null, kind: "dispatch", parent_id: null, prompt: null, instructions: null,
    error: null, outcome: "success", session_id: null, workspace: null, log_path: null, completed_at: null,
};

async function mount(element, routes) {
    const oldFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
        const u = String(url);
        for (const [match, body] of routes) if (u.includes(match)) return new Response(JSON.stringify(body), { status: 200 });
        return new Response("{}", { status: 404 });
    };
    const node = document.createElement("div");
    document.body.append(node);
    const root = createRoot(node);
    await act(async () => root.render(element));
    for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    return {
        node,
        async cleanup() {
            await act(async () => root.unmount());
            node.remove();
            globalThis.fetch = oldFetch;
        },
    };
}

test("QA reviews name the reviewer's CLI and model, or say the model was not recorded", async () => {
    const view = await mount(createElement(QaReviewPanel, { taskId: "t1" }), [
        ["/api/dispatches?task_id=qa--t1", {
            dispatches: [
                { ...review, id: "q-agy", executor: "antigravity", model: "Claude Opus 5.5 (High)", output: "QA pass", started_at: "2026-12-10T14:00:00.000Z" },
                { ...review, id: "q-codex", executor: "codex", model: null, output: "QA failed: corrections required", started_at: "2026-12-10T12:00:00.000Z" },
            ],
        }],
    ]);
    try {
        const rows = [...view.node.querySelectorAll("article")].map((a) => a.querySelector("button").textContent);
        assert.match(rows[0], /^Codex\s*reviewer\s*model not recorded/);
        assert.match(rows[1], /^Antigravity\s*reviewer\s*Claude Opus 5\.5 \(High\)/);
        const missing = [...view.node.querySelectorAll("span")].find((s) => s.textContent === "model not recorded");
        assert.equal(missing.getAttribute("title"), "Praxis recorded no model for this review run. Open it and read the transcript for the model the CLI reported.");
    } finally {
        await view.cleanup();
    }
});

test("the evidence dossier names the reviewer CLI and model, and each log's run model", async () => {
    const dossier = {
        taskId: "t1", taskStatus: "completed", completed: true, state: "verified", missing: [], summary: "Verified.",
        predatesEvidenceCapture: false, verification: null,
        sources: { spine: { available: true, reason: null, path: null, staleRecord: null } },
        pieces: [
            {
                key: "verify", label: "Verify gate", status: "present", at: "2026-12-10T14:10:00.000Z", source: "praxis-verification",
                detail: "verify=npm test", reason: null,
                log: { dispatchId: "d-build-0001", taskId: "t1", executor: "antigravity", model: null, path: "/logs/t1.log", startedAt: null, completedAt: null, href: null },
            },
            {
                key: "qa", label: "QA verdict", status: "present", at: "2026-12-10T14:20:00.000Z", source: "praxis-verification",
                detail: "QA passed", reason: null, verdict: "pass", reviewer: "codex", reviewerModel: "gpt-6-astra",
                log: { dispatchId: "q-review-0001", taskId: "qa--t1", executor: "codex", model: "gpt-6-astra", path: "/logs/qa--t1.log", startedAt: null, completedAt: null, href: null },
            },
        ],
    };
    const view = await mount(createElement(EvidenceDossierPanel, { taskId: "t1" }), [["/api/task-evidence/t1", dossier]]);
    try {
        const open = async (key) => {
            await act(async () => view.node.querySelector(`#evidence-${key} button`).click());
            return view.node.querySelector(`#evidence-${key}`).textContent;
        };
        const qa = await open("qa");
        assert.match(qa, /reviewer Codex \(model gpt-6-astra\)/);
        assert.match(qa, /Log: codex dispatch q-review · model gpt-6-astra · \/logs\/qa--t1\.log/);
        const verify = await open("verify");
        assert.match(verify, /Log: antigravity dispatch d-build- · model not recorded · \/logs\/t1\.log/);

        // A reviewer whose run recorded no model says so.
        dossier.pieces[1] = { ...dossier.pieces[1], reviewer: "antigravity", reviewerModel: null };
    } finally {
        await view.cleanup();
    }
    const again = await mount(createElement(EvidenceDossierPanel, { taskId: "t1" }), [["/api/task-evidence/t1", dossier]]);
    try {
        await act(async () => again.node.querySelector("#evidence-qa button").click());
        assert.match(again.node.querySelector("#evidence-qa").textContent, /reviewer Antigravity \(model not recorded\)/);
    } finally {
        await again.cleanup();
    }

    // A Nexus API from before the model fields sends neither: the dossier claims nothing about the record.
    const withoutModel = ({ model: _model, ...log }) => log;
    const { reviewerModel: _reviewerModel, ...olderQa } = dossier.pieces[1];
    dossier.pieces = [
        { ...dossier.pieces[0], log: withoutModel(dossier.pieces[0].log) },
        { ...olderQa, log: withoutModel(olderQa.log) },
    ];
    const older = await mount(createElement(EvidenceDossierPanel, { taskId: "t1" }), [["/api/task-evidence/t1", dossier]]);
    try {
        await act(async () => older.node.querySelector("#evidence-qa button").click());
        await act(async () => older.node.querySelector("#evidence-verify button").click());
        const qa = older.node.querySelector("#evidence-qa").textContent;
        assert.match(qa, /reviewer Antigravity(?! \()/, "no model clause after the reviewer");
        assert.doesNotMatch(qa, /model not recorded/);
        assert.match(qa, /Log: codex dispatch q-review · \/logs\/qa--t1\.log/);
        assert.match(older.node.querySelector("#evidence-verify").textContent, /Log: antigravity dispatch d-build- · \/logs\/t1\.log/);
    } finally {
        await older.cleanup();
    }
});
