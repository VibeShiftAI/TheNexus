// useAvailableModels: one shared read of the model registry for every picker.
// A read that would put a note under a picker (missing, expired, a CLI list
// Praxis could not refresh, a list of older models alone) is not reused, a
// failed request drops an earlier 404 reason, and the window coming back into
// view reads again while a picker is mounted. Drives the real hook against
// stubbed fetches.
import test from "node:test";
import assert from "node:assert/strict";
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { useAvailableModels, loadAvailableModels, resetAvailableModels, modelCatalogStatus } from "../use-available-models";
import { MODEL_REGISTRY } from "../../../test/fixtures/model-registry.mjs";

const REGISTRY_PATH = "/api/model-control/available-models";
const HOUR = 3_600_000;

const ok = (registry) => ({ ok: true, status: 200, json: async () => registry });
const notFound = (error) => ({ ok: false, status: 404, json: async () => ({ error }) });
const staleAgy = {
    ...MODEL_REGISTRY,
    executors: { ...MODEL_REGISTRY.executors, antigravity: { ...MODEL_REGISTRY.executors.antigravity, stale: "`agy models` failed: timed out", fetchedAt: MODEL_REGISTRY.generatedAt } },
};
// Current when written, not stale, but every Antigravity model is an older one.
const olderOnlyAgy = {
    ...MODEL_REGISTRY,
    executors: {
        ...MODEL_REGISTRY.executors,
        antigravity: { ...MODEL_REGISTRY.executors.antigravity, models: MODEL_REGISTRY.executors.antigravity.models.map((m) => ({ ...m, current: false })) },
    },
};

/** Serve the registry route from `answer(n)` (n counts registry requests); returns the request count. */
function serve(answer) {
    resetAvailableModels();
    const original = globalThis.fetch;
    let count = 0;
    globalThis.fetch = async (url) => {
        if (String(url) !== REGISTRY_PATH) return { ok: false, status: 503, json: async () => ({}) };
        count += 1;
        return answer(count);
    };
    return {
        requests: () => count,
        restore() {
            globalThis.fetch = original;
            resetAvailableModels();
        },
    };
}

async function settle() {
    for (let i = 0; i < 4; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

/** Mount one picker-like probe of the hook. */
async function mountProbe() {
    let latest = null;
    function Probe() { latest = useAvailableModels(); return null; }
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => { root.render(createElement(Probe)); });
    await settle();
    let mounted = true;
    return {
        get: () => latest,
        unmount() {
            if (!mounted) return;
            mounted = false;
            act(() => root.unmount());
            container.remove();
        },
    };
}

async function returnToWindow(kind = "focus") {
    await act(async () => {
        if (kind === "focus") window.dispatchEvent(new window.Event("focus"));
        else document.dispatchEvent(new window.Event("visibilitychange"));
    });
    await settle();
}

test("a registry with every list current is read once and reused, and the snapshot says when it was read", async () => {
    const api = serve(() => ok(MODEL_REGISTRY));
    const before = Date.now();
    const view = await mountProbe();
    try {
        assert.equal(api.requests(), 1);
        const { readAt } = view.get();
        assert.ok(typeof readAt === "number" && readAt >= before && readAt <= Date.now(), "readAt is the time of the read");
        await act(async () => { await loadAvailableModels(); });
        assert.equal(api.requests(), 1, "a good read younger than five minutes is reused");
        await returnToWindow();
        assert.equal(api.requests(), 1, "coming back within five minutes reuses it too");
    } finally {
        view.unmount();
        api.restore();
    }
});

test("a registry with a stale CLI list is read again at the next load, and reused once Praxis has refreshed it", async () => {
    const api = serve((n) => ok(n === 1 ? staleAgy : MODEL_REGISTRY));
    const view = await mountProbe();
    try {
        assert.equal(modelCatalogStatus(view.get(), "antigravity").kind, "stale");
        await act(async () => { await loadAvailableModels(); });
        assert.equal(api.requests(), 2, "the stale read was not reused");
        assert.equal(modelCatalogStatus(view.get(), "antigravity").kind, "fresh", "the note clears with the refreshed list");
        await act(async () => { await loadAvailableModels(); });
        assert.equal(api.requests(), 2, "the refreshed registry is reused");
    } finally {
        view.unmount();
        api.restore();
    }
});

test("an expired registry is read again at the next load", async () => {
    const expired = { ...MODEL_REGISTRY, generatedAt: new Date(Date.now() - 27 * HOUR).toISOString() };
    const api = serve(() => ok(expired));
    try {
        await loadAvailableModels();
        await loadAvailableModels();
        assert.equal(api.requests(), 2);
    } finally {
        api.restore();
    }
});

test("a failed request after a 404 says the dashboard could not load the list, not the earlier 404 reason", async () => {
    const api = serve((n) => {
        if (n === 1) return notFound("no model registry yet");
        throw new TypeError("Failed to fetch");
    });
    const view = await mountProbe();
    try {
        assert.equal(modelCatalogStatus(view.get(), "codex").cause, "no-registry");
        await act(async () => { await loadAvailableModels(); });
        assert.equal(api.requests(), 2, "a missing registry is asked for again");
        assert.equal(view.get().missingReason, null);
        assert.deepEqual(modelCatalogStatus(view.get(), "codex"), {
            kind: "missing",
            executor: "codex",
            cli: "Codex",
            cause: "load-failed",
            reason: "the dashboard could not load it (Failed to fetch)",
        });
    } finally {
        view.unmount();
        api.restore();
    }
});

test("a failed read keeps the last registry and when it was read, and the next load tries again", async () => {
    const api = serve((n) => (n === 1 ? ok(staleAgy) : { ok: false, status: 502, json: async () => ({}) }));
    const view = await mountProbe();
    try {
        const first = view.get();
        await act(async () => { await loadAvailableModels(); });
        const after = view.get();
        assert.equal(after.registry, first.registry, "the last registry stays");
        assert.equal(after.readAt, first.readAt, "its age is still judged at its own read");
        assert.equal(after.error, "the Nexus API answered 502");
        assert.equal(modelCatalogStatus(after, "antigravity").kind, "stale", "the list state still comes from the kept registry");
        await act(async () => { await loadAvailableModels(); });
        assert.equal(api.requests(), 3, "a failed read is never reused");
    } finally {
        view.unmount();
        api.restore();
    }
});

test("a 503 while Praxis rewrites the registry keeps the list on screen with the server's words, and with no list yet reads as a failed load, not a missing registry", async () => {
    const changed = "the model registry changed while the Nexus API read it; ask again";
    const rewriting = { ok: false, status: 503, json: async () => ({ error: changed }) };
    const api = serve((n) => (n === 1 ? ok(staleAgy) : rewriting));
    const view = await mountProbe();
    try {
        const first = view.get();
        await act(async () => { await loadAvailableModels(); });
        const after = view.get();
        assert.equal(after.registry, first.registry, "the list on screen stays");
        assert.equal(after.missingReason, null);
        assert.equal(after.error, `the Nexus API answered 503: ${changed}`);
    } finally {
        view.unmount();
        api.restore();
    }

    const empty = serve(() => rewriting);
    const bare = await mountProbe();
    try {
        assert.deepEqual(modelCatalogStatus(bare.get(), "antigravity"), {
            kind: "missing",
            executor: "antigravity",
            cli: "Antigravity",
            cause: "load-failed",
            reason: `the dashboard could not load it (the Nexus API answered 503: ${changed})`,
        });
    } finally {
        bare.unmount();
        empty.restore();
    }
});

test("a CLI listing only older models is read again when the window comes back, so the current-only pickers' note clears once Praxis lists current ones", async () => {
    const api = serve((n) => ok(n === 1 ? olderOnlyAgy : MODEL_REGISTRY));
    const view = await mountProbe();
    try {
        assert.equal(modelCatalogStatus(view.get(), "antigravity").kind, "fresh", "a picker that offers older models has nothing to say");
        assert.equal(modelCatalogStatus(view.get(), "antigravity", { currentOnly: true }).cause, "empty", "a current-only picker notes it");
        await returnToWindow("focus");
        assert.equal(api.requests(), 2, "that read was not reused");
        assert.equal(modelCatalogStatus(view.get(), "antigravity", { currentOnly: true }).kind, "fresh", "the note clears with the new list");
        await returnToWindow("focus");
        assert.equal(api.requests(), 2, "a registry fresh for every picker is reused");
    } finally {
        view.unmount();
        api.restore();
    }
});

test("the window coming back into view reads again while a picker is mounted, and not after", async () => {
    const api = serve(() => ok(staleAgy));
    const view = await mountProbe();
    try {
        assert.equal(api.requests(), 1);
        await returnToWindow("focus");
        assert.equal(api.requests(), 2, "window focus reads again");
        assert.equal(document.visibilityState, "visible");
        await returnToWindow("visibilitychange");
        assert.equal(api.requests(), 3, "the tab becoming visible reads again");
        view.unmount();
        await returnToWindow("focus");
        assert.equal(api.requests(), 3, "no picker mounted, no read");
    } finally {
        view.unmount();
        api.restore();
    }
});

test("a page left open past five minutes reads a current registry again when the window comes back", async () => {
    const api = serve(() => ok(MODEL_REGISTRY));
    const view = await mountProbe();
    const realNow = Date.now;
    try {
        assert.equal(api.requests(), 1);
        const shifted = realNow() + 6 * 60_000;
        Date.now = () => shifted;
        await returnToWindow("focus");
        assert.equal(api.requests(), 2);
        assert.equal(view.get().readAt, shifted, "the new read time replaces the old one");
    } finally {
        Date.now = realNow;
        view.unmount();
        api.restore();
    }
});
