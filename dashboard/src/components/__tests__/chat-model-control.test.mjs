// The MAIN VIEWER header's chat-model indicator + picker, mounted for real
// against a fake /api/model-control/chat-config. The point of these tests is
// the "one source of truth" contract: the header control and the settings
// modal's ChatSettingsSection are two views of one state, so a change in one
// must land in the other with no reload and no second endpoint. The model
// choices come from the model registry (/api/model-control/available-models).
import test from "node:test";
import assert from "node:assert/strict";
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";

import { ChatModelControl } from "../bridge/chat-model-control.tsx";
import { ChatSettingsSection } from "../chat-settings-section.tsx";
import { resetChatConfigStore } from "../../lib/chat-config-store.ts";
import { resetAvailableModels } from "../../hooks/use-available-models.ts";
import { MODEL_REGISTRY } from "../../../test/fixtures/model-registry.mjs";

const REGISTRY_URL = "/api/model-control/available-models";

/** Requests other than the registry read, i.e. the chat-config traffic. */
function configCalls(calls) {
    return calls.filter((c) => c.url !== REGISTRY_URL);
}

const BASE_CONFIG = {
    backend: "claude-code",
    claudeModel: "claude-opus-5",
    codexModel: "gpt-5.6-sol",
    thinkingLevel: "default",
    thinkingTiers: ["default", "low", "medium", "high"],
};

/**
 * Stands in for the chat-config route: GET returns the current server state,
 * PUT merges the patch (or fails when `failWrites` is set) and returns the new
 * config, exactly as server/routes/model-control.js does. The registry route
 * serves `registry`, or 404s when it is null (Praxis has not written one).
 */
function installChatConfigApi({ failWrites = false, registry = MODEL_REGISTRY, config = {} } = {}) {
    let server = { ...BASE_CONFIG, ...config };
    const calls = [];
    const original = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => {
        const call = {
            url: String(url),
            method: init.method ?? "GET",
            body: init.body ? JSON.parse(init.body) : undefined,
        };
        calls.push(call);
        if (call.url === REGISTRY_URL) {
            return registry
                ? { ok: true, status: 200, json: async () => registry }
                : { ok: false, status: 404, json: async () => ({ error: "no model registry yet" }) };
        }
        if (call.method === "PUT") {
            if (failWrites) return { ok: false, status: 500, json: async () => ({}) };
            server = { ...server, ...call.body };
        }
        return { ok: true, status: 200, json: async () => ({ ...server }) };
    };
    return {
        calls,
        writes: () => calls.filter((c) => c.method === "PUT"),
        server: () => server,
        restore: () => { globalThis.fetch = original; },
    };
}

function mount(element) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => root.render(element));
    return {
        container,
        unmount() {
            act(() => root.unmount());
            container.remove();
        },
    };
}

async function settle() {
    for (let i = 0; i < 5; i++) {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    }
}

function click(node) {
    assert.ok(node, "expected the element to exist before clicking it");
    act(() => node.click());
}

/** The popover is portalled to <body> (the header panel is overflow-hidden). */
function popover() {
    return document.body.querySelector('[role="dialog"][aria-label="Praxis chat model"]');
}

function indicator(container) {
    return container.querySelector('[data-testid="chat-model-indicator"]');
}

function openPicker(container) {
    click(container.querySelector('button[aria-haspopup="dialog"]'));
    const dialog = popover();
    assert.ok(dialog, "picker opened");
    return dialog;
}

function setup(options) {
    resetChatConfigStore();
    resetAvailableModels();
    return installChatConfigApi(options);
}

function teardown(api, ...mounted) {
    for (const m of mounted) m.unmount();
    api.restore();
    resetChatConfigStore();
    resetAvailableModels();
}

test("the header shows which model is answering as Praxis without a click", async () => {
    const api = setup();
    const view = mount(createElement(ChatModelControl));
    try {
        await settle();

        assert.equal(indicator(view.container).textContent, "Opus 5", "short readable form, not the raw slug");
        assert.equal(popover(), null, "the readout needs no interaction");
        const trigger = view.container.querySelector('button[aria-haspopup="dialog"]');
        assert.match(trigger.getAttribute("aria-label"), /Praxis chat model: Opus 5/);
        assert.equal(trigger.getAttribute("aria-expanded"), "false");
        assert.deepEqual(configCalls(api.calls).map((c) => c.url), ["/api/model-control/chat-config"]);
    } finally {
        teardown(api, view);
    }
});

test("picking a model saves through the shared chat-config helpers and repaints both surfaces", async () => {
    const api = setup();
    const header = mount(createElement(ChatModelControl));
    const settings = mount(createElement(ChatSettingsSection, { reloadKey: true }));
    try {
        await settle();
        assert.equal(settings.container.querySelector('input[list="chat-model-suggestions"]').value, "claude-opus-5");

        const dialog = openPicker(header.container);
        click(dialog.querySelector('[data-model="claude-fable-5-1"]'));
        await settle();

        const writes = api.writes();
        assert.equal(writes.length, 1, "exactly one save");
        assert.equal(writes[0].url, "/api/model-control/chat-config", "no new endpoint");
        assert.deepEqual(writes[0].body, { claudeModel: "claude-fable-5-1" });
        assert.deepEqual(
            [...new Set(configCalls(api.calls).map((c) => c.url))],
            ["/api/model-control/chat-config"],
            "every config request went to the one chat-config route",
        );

        assert.equal(indicator(header.container).textContent, "Fable 5.1");
        assert.equal(
            settings.container.querySelector('input[list="chat-model-suggestions"]').value,
            "claude-fable-5-1",
            "the settings modal reflects the header's change without a reload",
        );
    } finally {
        teardown(api, header, settings);
    }
});

test("a change made in the settings modal repaints the header control", async () => {
    const api = setup();
    const header = mount(createElement(ChatModelControl));
    const settings = mount(createElement(ChatSettingsSection, { reloadKey: true }));
    try {
        await settle();

        const input = settings.container.querySelector('input[list="chat-model-suggestions"]');
        const setValue = Object.getOwnPropertyDescriptor(
            globalThis.window.HTMLInputElement.prototype, "value").set;
        act(() => {
            setValue.call(input, "claude-sonnet-5");
            input.dispatchEvent(new globalThis.window.Event("input", { bubbles: true }));
        });
        act(() => {
            input.dispatchEvent(new globalThis.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        });
        await settle();

        assert.deepEqual(api.writes().map((w) => w.body), [{ claudeModel: "claude-sonnet-5" }]);
        assert.equal(indicator(header.container).textContent, "Sonnet 5");
    } finally {
        teardown(api, header, settings);
    }
});

test("the header selects Antigravity and saves the chosen CLI display model", async () => {
    const api = setup();
    const header = mount(createElement(ChatModelControl));
    try {
        await settle();
        click(openPicker(header.container).querySelector('[data-backend="antigravity"]'));
        assert.match(popover().textContent, /resumes its own history/);
        click([...popover().querySelectorAll("button")].find(button => button.textContent.includes("Switch anyway")));
        await settle();
        const model = "Gemini 4 Argon (Low)";
        click([...popover().querySelectorAll("[data-model]")].find(button => button.getAttribute("data-model") === model));
        await settle();
        assert.deepEqual(api.writes().map(write => write.body), [{ backend: "antigravity" }, { antigravityModel: model }]);
        assert.equal(indicator(header.container).textContent, model);
    } finally {
        teardown(api, header);
    }
});

test("a backend switch is confirmed first; a model switch inside the backend is not", async () => {
    const api = setup();
    const header = mount(createElement(ChatModelControl));
    try {
        await settle();
        const dialog = openPicker(header.container);

        click(dialog.querySelector('[data-backend="codex"]'));
        await settle();

        assert.equal(api.writes().length, 0, "no write until the switch is confirmed");
        assert.match(
            popover().textContent,
            /FRESH CLI session/,
            "the warning names the lost conversation continuity",
        );
        assert.match(popover().textContent, /continuity is lost/);

        const buttons = [...popover().querySelectorAll("button")];
        click(buttons.find((b) => b.textContent.includes("Switch anyway")));
        await settle();

        assert.deepEqual(api.writes().map((w) => w.body), [{ backend: "codex" }]);
        assert.equal(indicator(header.container).textContent, "gpt-5.6-sol");

        // Same backend, same CLI session: a model pick saves straight away.
        click(popover().querySelector('[data-model="gpt-5.6-terra"]'));
        await settle();
        assert.deepEqual(api.writes().map((w) => w.body), [{ backend: "codex" }, { codexModel: "gpt-5.6-terra" }]);
    } finally {
        teardown(api, header);
    }
});

test("cancelling a backend switch leaves the executor alone", async () => {
    const api = setup();
    const header = mount(createElement(ChatModelControl));
    try {
        await settle();
        const dialog = openPicker(header.container);
        click(dialog.querySelector('[data-backend="off"]'));
        await settle();

        const buttons = [...popover().querySelectorAll("button")];
        click(buttons.find((b) => b.textContent.includes("Keep")));
        await settle();

        assert.equal(api.writes().length, 0);
        assert.equal(indicator(header.container).textContent, "Opus 5");
        assert.equal(popover().querySelector('[data-backend="claude-code"]').getAttribute("aria-pressed"), "true");
    } finally {
        teardown(api, header);
    }
});

test("a failed save shows an error and never presents the un-saved model as active", async () => {
    const api = setup({ failWrites: true });
    const header = mount(createElement(ChatModelControl));
    try {
        await settle();
        const dialog = openPicker(header.container);
        click(dialog.querySelector('[data-model="claude-fable-5-1"]'));
        await settle();

        const alert = popover().querySelector('[role="alert"]');
        assert.ok(alert, "the failure is visible, not swallowed");
        assert.match(alert.textContent, /500/);
        assert.equal(indicator(header.container).textContent, "Opus 5", "the indicator still names the model that is really answering");
        assert.equal(popover().querySelector('[data-model="claude-fable-5-1"]').getAttribute("aria-pressed"), "false");
        assert.equal(popover().querySelector('[data-model="claude-opus-5"]').getAttribute("aria-pressed"), "true");
    } finally {
        teardown(api, header);
    }
});

test("a rejected free-text save restores the settings field to the confirmed model", async () => {
    // QA round 1 caught this: the settings input kept the rejected slug while
    // the header (same store) still showed the confirmed one, so the two
    // surfaces disagreed about which model was actually answering.
    const api = setup({ failWrites: true });
    const header = mount(createElement(ChatModelControl));
    const settings = mount(createElement(ChatSettingsSection, { reloadKey: true }));
    try {
        await settle();
        const input = settings.container.querySelector('input[list="chat-model-suggestions"]');
        const setValue = Object.getOwnPropertyDescriptor(
            globalThis.window.HTMLInputElement.prototype, "value").set;
        act(() => {
            setValue.call(input, "claude-fable-5-1");
            input.dispatchEvent(new globalThis.window.Event("input", { bubbles: true }));
        });
        act(() => {
            input.dispatchEvent(new globalThis.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        });
        await settle();

        assert.equal(api.writes().length, 1, "it did attempt the save");
        assert.equal(
            settings.container.querySelector('input[list="chat-model-suggestions"]').value,
            "claude-opus-5",
            "the rejected slug is rolled back to the confirmed model",
        );
        assert.equal(
            indicator(header.container).textContent,
            "Opus 5",
            "and the header agrees — the two surfaces never disagree",
        );
        assert.match(
            settings.container.textContent,
            /500/,
            "the failure is shown, not swallowed",
        );
    } finally {
        teardown(api, header, settings);
    }
});

test("the picker stops taking clicks while a save is in flight", async () => {
    const api = setup();
    const header = mount(createElement(ChatModelControl));
    try {
        await settle();
        const dialog = openPicker(header.container);

        // Hold the PUT open so the in-flight state is observable: rapid second
        // choices must not stack up behind a write whose response could then
        // land out of order.
        let release;
        const held = new Promise((resolve) => { release = resolve; });
        const passthrough = globalThis.fetch;
        globalThis.fetch = async (url, init = {}) => {
            if ((init.method ?? "GET") === "PUT") await held;
            return passthrough(url, init);
        };

        click(dialog.querySelector('[data-model="claude-fable-5-1"]'));
        await settle();

        assert.equal(popover().querySelector('[data-thinking="high"]').disabled, true, "thinking tiers locked while saving");
        assert.equal(popover().querySelector('[data-backend="codex"]').disabled, true, "executor locked while saving");
        assert.equal(popover().querySelector('[data-model="claude-opus-5"]').disabled, true, "models locked while saving");

        await act(async () => { release(); });
        await settle();

        assert.equal(popover().querySelector('[data-thinking="high"]').disabled, false, "controls come back after the save lands");
        assert.deepEqual(api.writes().map((w) => w.body), [{ claudeModel: "claude-fable-5-1" }], "the held save was the only write");
        assert.equal(indicator(header.container).textContent, "Fable 5.1");
    } finally {
        teardown(api, header);
    }
});

test("clicking the trigger after a failed load actually retries, as its tooltip promises", async () => {
    resetChatConfigStore();
    resetAvailableModels();
    // First GET fails, so the control sits on "Chat model unavailable — click
    // to retry". That tooltip has to be true: opening the picker must re-fetch.
    let failNextLoad = true;
    const original = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
        calls.push({ url: String(url), method: init.method ?? "GET" });
        if (failNextLoad) return { ok: false, status: 503, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => ({ ...BASE_CONFIG }) };
    };
    const header = mount(createElement(ChatModelControl));
    try {
        await settle();
        assert.equal(configCalls(calls).length, 1, "the initial load was attempted");
        const trigger = header.container.querySelector('button[aria-haspopup="dialog"]');
        assert.equal(trigger.getAttribute("title"), "Chat model unavailable — click to retry");

        failNextLoad = false;
        click(trigger);
        await settle();

        assert.equal(configCalls(calls).length, 2, "opening the picker re-fetched the config");
        assert.equal(configCalls(calls)[1].method, "GET");
        assert.equal(
            indicator(header.container).textContent,
            "Opus 5",
            "the retry recovered the readout without a page reload",
        );
    } finally {
        header.unmount();
        globalThis.fetch = original;
        resetChatConfigStore();
        resetAvailableModels();
    }
});

test("the picker is keyboard-dismissable with Escape", async () => {
    const api = setup();
    const header = mount(createElement(ChatModelControl));
    try {
        await settle();
        openPicker(header.container);

        act(() => {
            document.dispatchEvent(new globalThis.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        });

        assert.equal(popover(), null, "Escape closes the popover");
    } finally {
        teardown(api, header);
    }
});

test("the model choices are the registry's current models plus the configured slug", async () => {
    const api = setup();
    const header = mount(createElement(ChatModelControl));
    const settings = mount(createElement(ChatSettingsSection, { reloadKey: true }));
    try {
        await settle();
        const dialog = openPicker(header.container);
        const offered = [...dialog.querySelectorAll("[data-model]")].map((b) => b.getAttribute("data-model"));
        assert.deepEqual(offered, ["claude-opus-5", "claude-opus-5-5", "claude-fable-5-1", "claude-sonnet-5-5"]);
        // A fresh list carries no catalog note in either surface.
        assert.equal(dialog.querySelector("[data-model-catalog]")?.textContent ?? null, null);
        assert.equal(settings.container.querySelector("[data-model-catalog]")?.textContent ?? null, null);
        assert.doesNotMatch(dialog.textContent, /model list is (missing|stale)/);

        const datalist = [...settings.container.querySelectorAll("#chat-model-suggestions option")].map((o) => o.value);
        assert.deepEqual(datalist, offered, "the settings modal suggests the same list");
        assert.equal(api.calls.filter((c) => c.url === REGISTRY_URL).length, 1, "both surfaces share one registry read");
    } finally {
        teardown(api, header, settings);
    }
});

test("without a registry the picker keeps the configured slug and says the list is missing", async () => {
    const api = setup({ registry: null });
    const header = mount(createElement(ChatModelControl));
    const settings = mount(createElement(ChatSettingsSection, { reloadKey: true }));
    try {
        await settle();
        const dialog = openPicker(header.container);
        const offered = [...dialog.querySelectorAll("[data-model]")].map((b) => b.getAttribute("data-model"));
        assert.deepEqual(offered, ["claude-opus-5"], "no invented list, only the saved value");
        // Both surfaces say what is missing (the server's 404 reason) and how to build the registry now.
        const missing = "Claude Code model list is missing: no model registry yet. Praxis builds the model registry when it starts and at its daily Executor CLI and model check (5:15 AM ET); to build it now, run curl -X POST http://127.0.0.1:54322/api/models/available/refresh on the Mac running Praxis.";
        assert.equal(dialog.querySelector('[data-model-catalog="missing"]')?.textContent ?? null, missing);
        assert.equal(settings.container.querySelector('[data-model-catalog="missing"]')?.textContent ?? null, missing);
    } finally {
        teardown(api, header, settings);
    }
});

test("an Antigravity chat with a stale model list says why and when it was last read, in both surfaces", async () => {
    const stale = {
        ...MODEL_REGISTRY,
        executors: {
            ...MODEL_REGISTRY.executors,
            antigravity: { ...MODEL_REGISTRY.executors.antigravity, stale: "`agy models` failed: timed out", fetchedAt: "2026-12-08T10:15:00.000Z" },
        },
    };
    const api = setup({ registry: stale, config: { backend: "antigravity", antigravityModel: "Gemini 4 Argon (High)" } });
    const header = mount(createElement(ChatModelControl));
    const settings = mount(createElement(ChatSettingsSection, { reloadKey: true }));
    try {
        await settle();
        const dialog = openPicker(header.container);
        for (const [where, root] of [["header", dialog], ["settings", settings.container]]) {
            const note = root.querySelector("[data-model-catalog]");
            assert.equal(note?.dataset.modelCatalog ?? null, "stale", where);
            assert.equal(note.dataset.executor, "antigravity", where);
            assert.match(note.textContent, /^Antigravity model list is stale: `agy models` failed: timed out; last read .+\. Praxis reads each CLI's list again at its daily Executor CLI and model check \(5:15 AM ET\); to read it now, run curl -X POST http:\/\/127\.0\.0\.1:54322\/api\/models\/available\/refresh on the Mac running Praxis\.$/, where);
        }
        // The stale list still offers its models.
        assert.ok(dialog.querySelectorAll("[data-model]").length > 1);
    } finally {
        teardown(api, header, settings);
    }
});

test("a chat CLI that lists only older models says so in both surfaces, since both offer current models", async () => {
    const olderOnly = {
        ...MODEL_REGISTRY,
        executors: {
            ...MODEL_REGISTRY.executors,
            antigravity: { ...MODEL_REGISTRY.executors.antigravity, models: MODEL_REGISTRY.executors.antigravity.models.map((m) => ({ ...m, current: false })) },
        },
    };
    const api = setup({ registry: olderOnly, config: { backend: "antigravity", antigravityModel: "Gemini 4 Argon (High)" } });
    const header = mount(createElement(ChatModelControl));
    const settings = mount(createElement(ChatSettingsSection, { reloadKey: true }));
    try {
        await settle();
        const dialog = openPicker(header.container);
        assert.deepEqual([...dialog.querySelectorAll("[data-model]")].map((b) => b.getAttribute("data-model")), ["Gemini 4 Argon (High)"], "only the saved value is offered");
        for (const [where, root] of [["header", dialog], ["settings", settings.container]]) {
            const note = root.querySelector("[data-model-catalog]");
            assert.equal(note?.dataset.modelCatalog ?? null, "missing", where);
            assert.ok(note.textContent.startsWith("Antigravity model list is missing: the model registry lists only older Antigravity models, and this picker offers current ones. "), where);
        }
    } finally {
        teardown(api, header, settings);
    }
});

test("the settings thinking note says where agy's level lives when Antigravity fronts the chat, with a variant agy lists today", async () => {
    const api = setup({ config: { backend: "antigravity", antigravityModel: "gemini-4-argon", thinkingTiers: ["default", "medium", "high", "low"] } });
    const settings = mount(createElement(ChatSettingsSection, { reloadKey: true }));
    try {
        await settle();
        const note = settings.container.querySelector('[data-thinking-note="antigravity"]');
        // The example is the fixture registry's first agy variant name, not a name kept in the component.
        assert.equal(note?.textContent.replace(/\s+/g, " ").trim() ?? null,
            "Antigravity: agy lists each level as its own model, so the level picks which one runs. Default runs the model at Medium, "
            + "or the nearest lower level it lists, or else its lowest level. A model chosen with its level (for example “Gemini 4 Argon (Medium)”) offers only Default, "
            + "because it already sets the level.");
        assert.doesNotMatch(settings.container.textContent, /Codex: reasoning effort/, "the Claude and Codex note is not shown for agy");
    } finally {
        teardown(api, settings);
    }

    // Claude Code (and Codex) keep their own note.
    const claude = setup();
    const view = mount(createElement(ChatSettingsSection, { reloadKey: true }));
    try {
        await settle();
        assert.equal(view.container.querySelector("[data-thinking-note]"), null);
        assert.match(view.container.textContent, /Claude: --effort · Codex: reasoning effort\. Only tiers the selected model supports are shown\./);
    } finally {
        teardown(claude, view);
    }
});

test("the header popover stays inside the window: off the left edge on a phone, narrower than its width allows, and following a resize", async () => {
    const api = setup();
    const header = mount(createElement(ChatModelControl));
    const before = { width: window.innerWidth, height: window.innerHeight };
    const setWindow = (width, height) => {
        window.innerWidth = width;
        window.innerHeight = height;
    };
    try {
        await settle();
        const trigger = header.container.querySelector('button[aria-haspopup="dialog"]');
        // The trigger as the browser check measured it on a 390x844 phone: its right edge at 174px.
        let box = { left: 28, right: 174, top: 92, bottom: 116, width: 146, height: 24, x: 28, y: 92 };
        trigger.getBoundingClientRect = () => box;

        setWindow(390, 844);
        const phone = openPicker(header.container);
        assert.equal(phone.style.left, "8px", "held 8px inside the left edge, where aligning to the trigger alone put it at -74px");
        assert.equal(phone.style.width, "248px");
        assert.equal(phone.style.top, "122px");
        assert.equal(phone.style.maxHeight, `${844 - 122 - 8}px`, "no taller than the room below the trigger; the list scrolls inside");
        assert.equal(phone.style.right, "", "placed by its left edge only");
        click(trigger);
        assert.equal(popover(), null, "the trigger closes it again");

        // A window narrower than the panel: the panel narrows to keep 8px on each side.
        setWindow(240, 600);
        const narrow = openPicker(header.container);
        assert.equal(narrow.style.left, "8px");
        assert.equal(narrow.style.width, "224px");

        // Resized while open (a phone turned on its side): the panel follows the trigger.
        box = { ...box, left: 600, right: 788, x: 600 };
        setWindow(1440, 900);
        act(() => { window.dispatchEvent(new window.Event("resize")); });
        assert.equal(popover().style.left, `${788 - 248}px`, "right-aligned to the trigger where the window has room");
        assert.equal(popover().style.width, "248px");
        assert.equal(popover().style.maxHeight, `${900 - 122 - 8}px`);
    } finally {
        setWindow(before.width, before.height);
        teardown(api, header);
    }
});
