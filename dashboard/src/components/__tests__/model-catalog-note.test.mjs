// ModelCatalogNote and modelCatalogStatus: a stale or missing CLI model list
// says what is wrong (Praxis's reason, the server's 404 explanation) and the
// real next step, and a fresh list says nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { ModelCatalogNote } from "../model-catalog-note.tsx";
import { modelCatalogStatus } from "../../hooks/use-available-models.ts";
import { formatWhen } from "../../lib/local-model.ts";
import { MODEL_REGISTRY } from "../../../test/fixtures/model-registry.mjs";

const REFRESH = "curl -X POST http://127.0.0.1:54322/api/models/available/refresh";

function mount(status) {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(createElement(ModelCatalogNote, { status, className: "mt-1" })));
    return {
        host,
        note: () => host.querySelector('[role="note"]'),
        cleanup() {
            act(() => root.unmount());
            host.remove();
        },
    };
}

function withAgy(entry) {
    return { ...MODEL_REGISTRY, executors: { ...MODEL_REGISTRY.executors, antigravity: { ...MODEL_REGISTRY.executors.antigravity, ...entry } } };
}

test("a fresh list, a loading registry and a non-registry executor render nothing", () => {
    for (const status of [
        modelCatalogStatus({ registry: MODEL_REGISTRY, loaded: true, missingReason: null, error: null }, "antigravity"),
        modelCatalogStatus({ registry: null, loaded: false, missingReason: null, error: null }, "antigravity"),
        modelCatalogStatus({ registry: MODEL_REGISTRY, loaded: true, missingReason: null, error: null }, "openrouter"),
        modelCatalogStatus({ registry: MODEL_REGISTRY, loaded: true, missingReason: null, error: null }, "google"),
        undefined,
    ]) {
        const view = mount(status);
        try {
            assert.equal(view.host.innerHTML, "");
        } finally {
            view.cleanup();
        }
    }
});

test("a stale Antigravity list names the CLI, Praxis's reason, the last read and the refresh path", () => {
    const status = modelCatalogStatus(
        { registry: withAgy({ stale: "`agy models` failed: timed out", fetchedAt: "2026-12-08T10:15:00.000Z" }), loaded: true, missingReason: null, error: null },
        "antigravity",
    );
    const view = mount(status);
    try {
        const note = view.note();
        assert.equal(note.getAttribute("data-model-catalog"), "stale");
        assert.equal(note.getAttribute("data-executor"), "antigravity");
        assert.equal(
            note.textContent,
            `Antigravity model list is stale: \`agy models\` failed: timed out; last read ${formatWhen("2026-12-08T10:15:00.000Z")}. `
                + `Praxis reads each CLI's list again at its daily Executor CLI and model check (5:15 AM ET); to read it now, run ${REFRESH} on the Mac running Praxis.`,
        );
        assert.equal(note.querySelector("code").textContent, REFRESH, "the command is its own copyable element");
        assert.match(note.className, /\bmt-1\b/, "the caller's placement class is applied");
    } finally {
        view.cleanup();
    }
});

test("a stale list that was never read says so instead of inventing a time", () => {
    const status = modelCatalogStatus({ registry: withAgy({ stale: "the model list has no fetch time", fetchedAt: undefined }), loaded: true, missingReason: null, error: null }, "antigravity");
    const view = mount(status);
    try {
        assert.match(view.note().textContent, /^Antigravity model list is stale: the model list has no fetch time; no successful read on record\. /);
    } finally {
        view.cleanup();
    }
});

test("a missing registry shows the server's explanation and how to build it", () => {
    const reason = "no model registry file at /Volumes/Projects/Praxis/data/model-registry.json (Praxis has not written one yet)";
    const status = modelCatalogStatus({ registry: null, loaded: true, missingReason: reason, error: null }, "codex");
    assert.deepEqual(status, { kind: "missing", executor: "codex", cli: "Codex", cause: "no-registry", reason });
    const view = mount(status);
    try {
        assert.equal(view.note().getAttribute("data-model-catalog"), "missing");
        assert.equal(
            view.note().textContent,
            `Codex model list is missing: ${reason}. Praxis builds the model registry when it starts and at its daily Executor CLI and model check (5:15 AM ET); to build it now, run ${REFRESH} on the Mac running Praxis.`,
        );
    } finally {
        view.cleanup();
    }
});

test("a registry without an Antigravity entry, or with an empty one, says which and how to read it again", () => {
    const { antigravity: _agy, ...withoutAgy } = MODEL_REGISTRY.executors;
    const noEntry = modelCatalogStatus({ registry: { ...MODEL_REGISTRY, executors: withoutAgy }, loaded: true, missingReason: null, error: null }, "antigravity");
    assert.deepEqual(noEntry, { kind: "missing", executor: "antigravity", cli: "Antigravity", cause: "no-entry", reason: "the model registry Praxis wrote has no Antigravity entry" });

    const neverRead = modelCatalogStatus({ registry: withAgy({ models: [], stale: "`agy models` returned no models (exit 1)" }), loaded: true, missingReason: null, error: null }, "antigravity");
    assert.equal(neverRead.cause, "empty");
    const view = mount(neverRead);
    try {
        assert.equal(
            view.note().textContent,
            "Antigravity model list is missing: Praxis could not read it (`agy models` returned no models (exit 1)) and has no earlier list to keep. "
                + `Praxis reads each CLI's list again at its daily Executor CLI and model check (5:15 AM ET); to read it now, run ${REFRESH} on the Mac running Praxis.`,
        );
    } finally {
        view.cleanup();
    }

    const emptyFresh = modelCatalogStatus({ registry: withAgy({ models: [] }), loaded: true, missingReason: null, error: null }, "antigravity");
    assert.equal(emptyFresh.reason, "the model registry lists no Antigravity models");
});

test("a failed request says the dashboard could not load the list and points at the Nexus API", () => {
    const status = modelCatalogStatus({ registry: null, loaded: true, missingReason: null, error: "the Nexus API answered 502" }, "antigravity");
    const view = mount(status);
    try {
        assert.equal(
            view.note().textContent,
            "Antigravity model list is missing: the dashboard could not load it (the Nexus API answered 502). "
                + "The dashboard asks again when a model picker next appears (reload the page to ask now); if it keeps failing, check that the Nexus API on port 4000 is running.",
        );
        assert.equal(view.note().querySelector("code")?.textContent ?? null, null, "no Praxis command for a dashboard-side failure");
    } finally {
        view.cleanup();
    }
    // A failed request keeps the last good registry, so the list state comes from it.
    assert.equal(modelCatalogStatus({ registry: MODEL_REGISTRY, loaded: true, missingReason: null, error: "the Nexus API answered 502" }, "antigravity").kind, "fresh");
});

test("a registry Praxis has not rewritten for more than a day reads as expired, with the next step", () => {
    // Praxis rewrites the file at its daily check, and when it starts if the file is more than a day old.
    const written = "2026-12-08T10:15:00.000Z";
    const registry = { ...MODEL_REGISTRY, generatedAt: written };
    const available = { registry, loaded: true, missingReason: null, error: null };
    const day = 24 * 3_600_000;
    assert.equal(modelCatalogStatus(available, "antigravity", Date.parse(written) + day).kind, "fresh", "a day old is still within Praxis's own limit");

    const later = Date.parse(written) + day + 60_000;
    const status = modelCatalogStatus(available, "antigravity", later);
    assert.deepEqual(status, {
        kind: "stale",
        executor: "antigravity",
        cli: "Antigravity",
        reason: "Praxis last wrote the model registry more than a day ago, so its daily check has not refreshed it since",
        fetchedAt: written,
    });
    for (const cli of ["claude-code", "codex"]) {
        assert.equal(modelCatalogStatus(available, cli, later).kind, "stale", `${cli}'s list in the same file is expired too`);
    }
    const view = mount(status);
    try {
        assert.equal(
            view.note().textContent,
            `Antigravity model list is stale: Praxis last wrote the model registry more than a day ago, so its daily check has not refreshed it since; last read ${formatWhen(written)}. `
                + `Praxis reads each CLI's list again at its daily Executor CLI and model check (5:15 AM ET); to read it now, run ${REFRESH} on the Mac running Praxis.`,
        );
    } finally {
        view.cleanup();
    }

    // The reason Praxis recorded for a stale entry is the more specific one, so it wins over age.
    const marked = { ...available, registry: { ...registry, executors: { ...registry.executors, antigravity: { ...registry.executors.antigravity, stale: "`agy models` failed: timed out" } } } };
    assert.equal(modelCatalogStatus(marked, "antigravity", later).reason, "`agy models` failed: timed out");
});
