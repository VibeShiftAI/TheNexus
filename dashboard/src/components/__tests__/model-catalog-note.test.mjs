// ModelCatalogNote and modelCatalogStatus: a stale or missing CLI model list
// says what is wrong (Praxis's reason, the server's 404 explanation) and the
// real next step, and a fresh list says nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { ModelCatalogNote, ModelCatalogNotes } from "../model-catalog-note.tsx";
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

test("the refresh command wraps only at its spaces and after a path slash, and copies unchanged", () => {
    const status = modelCatalogStatus(
        { registry: withAgy({ stale: "`agy models` failed: timed out", fetchedAt: "2026-12-08T10:15:00.000Z" }), loaded: true, missingReason: null, error: null },
        "antigravity",
    );
    const view = mount(status);
    try {
        const code = view.note().querySelector("code");
        // With break-all any character could end a line, so a phone-width note split "curl" and "http".
        assert.doesNotMatch(code.className, /\bbreak-all\b/);
        assert.match(code.className, /\bbreak-words\b/, "a part wider than the line still wraps rather than overflowing");
        assert.equal(code.innerHTML, "curl -X POST http://<wbr>127.0.0.1:54322/<wbr>api/<wbr>models/<wbr>available/<wbr>refresh");
        assert.equal(code.textContent, REFRESH, "the break points add no characters, so a copy of the command is unchanged");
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
                + "The dashboard asks again when a model picker next appears or this window comes back into view (reload the page to ask now); if it keeps failing, check that the Nexus API on port 4000 is running.",
        );
        assert.equal(view.note().querySelector("code")?.textContent ?? null, null, "no Praxis command for a dashboard-side failure");
    } finally {
        view.cleanup();
    }
    // A failed request keeps the last good registry, so the list state comes from it.
    assert.equal(modelCatalogStatus({ registry: MODEL_REGISTRY, loaded: true, missingReason: null, error: "the Nexus API answered 502" }, "antigravity").kind, "fresh");
});

test("a registry no daily check has rewritten (more than 26 hours old) reads as expired, with the next step", () => {
    // Praxis rewrites the file at its daily check (5:15 AM ET), and when it starts if the file is more
    // than a day old. The check's writes are not exactly 24 hours apart: the day clocks fall back is
    // 25 hours long, and the check waits up to 15 minutes for busy CLIs before it writes.
    const written = "2026-12-08T10:15:00.000Z";
    const registry = { ...MODEL_REGISTRY, generatedAt: written };
    const available = { registry, loaded: true, missingReason: null, error: null };
    const hour = 3_600_000;
    const at = (ms) => Date.parse(written) + ms;
    assert.equal(modelCatalogStatus(available, "antigravity", at(24 * hour + 13 * 60_000)).kind, "fresh", "the next check waited for a busy CLI");
    assert.equal(modelCatalogStatus(available, "antigravity", at(25 * hour + 15 * 60_000)).kind, "fresh", "the day clocks fall back, plus the busy wait");
    assert.equal(modelCatalogStatus(available, "antigravity", at(26 * hour)).kind, "fresh", "26 hours is the limit");

    const later = at(26 * hour + 60_000);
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

test("a registry's age is judged when it was read, so a page left open does not call this morning's file expired", () => {
    const written = "2026-12-08T10:15:00.000Z";
    const hour = 3_600_000;
    const available = { registry: { ...MODEL_REGISTRY, generatedAt: written }, loaded: true, missingReason: null, error: null, readAt: Date.parse(written) + 2 * hour };
    // No time given: the read time decides, whatever the clock says at render.
    assert.equal(modelCatalogStatus(available, "antigravity").kind, "fresh");
    assert.equal(modelCatalogStatus({ ...available, readAt: Date.parse(written) + 27 * hour }, "antigravity").kind, "stale", "a file already expired when read says so");
    assert.equal(modelCatalogStatus(available, "antigravity", { now: Date.parse(written) + 27 * hour }).kind, "stale", "a time given wins");
});

test("a picker of current models says so when its CLI lists only older ones", () => {
    const olderModels = MODEL_REGISTRY.executors.antigravity.models.map((m) => ({ ...m, current: false }));
    const available = { registry: withAgy({ models: olderModels }), loaded: true, missingReason: null, error: null };
    assert.equal(modelCatalogStatus(available, "antigravity").kind, "fresh", "pickers that offer older models still have a list");
    const status = modelCatalogStatus(available, "antigravity", { currentOnly: true });
    assert.deepEqual(status, {
        kind: "missing",
        executor: "antigravity",
        cli: "Antigravity",
        cause: "empty",
        reason: "the model registry lists only older Antigravity models, and this picker offers current ones",
    });
    const view = mount(status);
    try {
        assert.equal(
            view.note().textContent,
            "Antigravity model list is missing: the model registry lists only older Antigravity models, and this picker offers current ones. "
                + `Praxis reads each CLI's list again at its daily Executor CLI and model check (5:15 AM ET); to read it now, run ${REFRESH} on the Mac running Praxis.`,
        );
    } finally {
        view.cleanup();
    }

    const staleOlder = { ...available, registry: withAgy({ models: olderModels, stale: "`agy models` failed: timed out" }) };
    assert.equal(
        modelCatalogStatus(staleOlder, "antigravity", { currentOnly: true }).reason,
        "the model registry lists only older Antigravity models, and this picker offers current ones (Praxis could not refresh it: `agy models` failed: timed out)",
    );
    const fresh = { registry: MODEL_REGISTRY, loaded: true, missingReason: null, error: null };
    assert.equal(modelCatalogStatus(fresh, "antigravity", { currentOnly: true }).kind, "fresh", "a list with current models says nothing");
});

// ModelCatalogNotes: the pickers that offer every CLI's models at once
// (Call-site roles, the model ladder, council seats).
const CLIS = ["claude-code", "codex", "antigravity"];

function mountNotes(available, now) {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const statuses = CLIS.map((cli) => modelCatalogStatus(available, cli, now));
    act(() => root.render(createElement(ModelCatalogNotes, { statuses, className: "mb-2" })));
    return {
        host,
        notes: () => [...host.querySelectorAll('[role="note"]')],
        cleanup() {
            act(() => root.unmount());
            host.remove();
        },
    };
}

test("several CLIs' notes: fresh lists add nothing, and only the stale CLI is named", () => {
    const fresh = mountNotes({ registry: MODEL_REGISTRY, loaded: true, missingReason: null, error: null });
    try {
        assert.equal(fresh.host.innerHTML, "");
    } finally {
        fresh.cleanup();
    }

    const available = { registry: withAgy({ stale: "`agy models` failed: timed out", fetchedAt: "2026-12-08T10:15:00.000Z" }), loaded: true, missingReason: null, error: null };
    const view = mountNotes(available);
    const single = mount(modelCatalogStatus(available, "antigravity"));
    try {
        const notes = view.notes();
        assert.equal(notes.length, 1);
        assert.equal(notes[0].getAttribute("data-executor"), "antigravity");
        assert.equal(notes[0].outerHTML, single.note().outerHTML.replace(/\bmt-1\b/, "mb-2"), "the same note a single-CLI picker shows");
    } finally {
        view.cleanup();
        single.cleanup();
    }
});

test("a missing registry is one note naming every CLI, with the step to build it", () => {
    const reason = "no model registry file at /Volumes/Projects/Praxis/data/model-registry.json (Praxis has not written one yet)";
    const view = mountNotes({ registry: null, loaded: true, missingReason: reason, error: null });
    try {
        const notes = view.notes();
        assert.equal(notes.length, 1, "the same reason and step are said once");
        assert.equal(notes[0].getAttribute("data-model-catalog"), "missing");
        assert.equal(notes[0].getAttribute("data-executor"), "claude-code codex antigravity");
        assert.equal(
            notes[0].textContent,
            `Claude Code, Codex and Antigravity model lists are missing: ${reason}. Praxis builds the model registry when it starts and at its daily Executor CLI and model check (5:15 AM ET); to build it now, run ${REFRESH} on the Mac running Praxis.`,
        );
        assert.match(notes[0].className, /\bmb-2\b/);
    } finally {
        view.cleanup();
    }
});

test("a registry the dashboard could not load is one note pointing at the Nexus API", () => {
    const view = mountNotes({ registry: null, loaded: true, missingReason: null, error: "the Nexus API answered 502" });
    try {
        const notes = view.notes();
        assert.equal(notes.length, 1);
        assert.equal(
            notes[0].textContent,
            "Claude Code, Codex and Antigravity model lists are missing: the dashboard could not load it (the Nexus API answered 502). "
                + "The dashboard asks again when a model picker next appears or this window comes back into view (reload the page to ask now); if it keeps failing, check that the Nexus API on port 4000 is running.",
        );
        assert.equal(notes[0].querySelector("code"), null);
    } finally {
        view.cleanup();
    }
});

test("different problems keep one note per CLI, in the picker's order, each with its own last read", () => {
    const { codex: _codex, ...withoutCodex } = MODEL_REGISTRY.executors;
    const mixed = {
        registry: { ...MODEL_REGISTRY, executors: { ...withoutCodex, antigravity: { ...MODEL_REGISTRY.executors.antigravity, stale: "`agy models` failed: timed out" } } },
        loaded: true,
        missingReason: null,
        error: null,
    };
    const view = mountNotes(mixed);
    try {
        assert.deepEqual(view.notes().map((n) => [n.getAttribute("data-executor"), n.getAttribute("data-model-catalog")]), [["codex", "missing"], ["antigravity", "stale"]]);
    } finally {
        view.cleanup();
    }

    // An expired registry makes every list stale, but each CLI keeps its own last read, so nothing is merged.
    const written = "2026-12-08T10:15:00.000Z";
    const expired = { registry: { ...MODEL_REGISTRY, generatedAt: written }, loaded: true, missingReason: null, error: null };
    // 27 hours: past the 26-hour limit (25 hours is still on schedule on the day clocks fall back).
    const old = mountNotes(expired, Date.parse(written) + 27 * 3_600_000);
    try {
        assert.deepEqual(old.notes().map((n) => n.getAttribute("data-executor")), CLIS);
        assert.ok(old.notes().every((n) => n.getAttribute("data-model-catalog") === "stale"));
    } finally {
        old.cleanup();
    }
});
