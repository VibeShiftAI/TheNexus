// The status dock that replaced the bottom event ticker (task 488d899a),
// mounted with the real live-state and inbox providers the root layout wraps
// it in: the socket is the test loader's fake, the SSE store and the
// connection lifecycle are injected fakes, and Praxis's inbox answers through
// a fetch stub. Date and timers are mocked so the failure window runs on a
// known clock.
import test from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import { __sockets, __reset } from "socket.io-client";
import { LiveBoardStateProvider } from "../live-board-state.tsx";
import { MAX_RECENT_EVENTS } from "../live-board-state-logic.ts";
import { HitlInboxProvider } from "../../hooks/use-hitl-inbox.ts";
import { StatusDock } from "../status-dock.tsx";
import { __setConnectionLifecycleForTests, COALESCE_MS, createConnectionLifecycle, RETRY_BASE_MS } from "../../lib/connection-lifecycle.ts";
import { createPraxisStreamStore } from "../../lib/praxis-stream-store.ts";
import { __setPraxisStreamStoreForTests } from "../../hooks/use-praxis-stream.ts";
import { FAILURE_ALERT_WINDOW_MS } from "../../lib/event-log.ts";
import { measureFloatingControls } from "../../lib/floating-controls.ts";

const T0 = Date.parse("2026-12-03T15:00:00Z");
const iso = (ms) => new Date(T0 + ms).toISOString();

class FakeSource {
    constructor(url) {
        this.url = url;
        this.readyState = 0;
        this.onopen = null;
        this.onerror = null;
        this.onmessage = null;
    }
    addEventListener() {}
    close() {
        this.readyState = 2;
    }
}

const ASK = {
    id: "q1",
    question: "**Project:** TheCortex\n\n1. Option (c)?",
    reason: "explicit_request",
    requestedAt: iso(-60_000),
    metadata: { kind: "ask-robert", brief: { project: "TheCortex", situation: "The evaluation ran.", problem: "A choice was recorded as yours.", ask: "Answer the two questions below." } },
};
const CRITICAL = { id: "q-crit", question: "Service down: acknowledge?", reason: "explicit_request", priority: "critical", requestedAt: iso(-30_000), options: ["acknowledged"], metadata: { kind: "red-alert" } };

function harness(t, inbox, api = { outcome: "ok" }) {
    t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: T0 });
    const lifecycle = createConnectionLifecycle({
        probe: async () => api.outcome,
        target: window,
        isVisible: () => true,
        currentHref: () => "http://localhost/",
        storage: null,
        signInHref: () => "http://localhost/session/renewed",
        openSignIn: () => ({ closed: false, close() {}, focus() {} }),
    });
    __setConnectionLifecycleForTests(lifecycle);
    const store = createPraxisStreamStore({ createSource: (url) => new FakeSource(url), fetchSnapshot: async () => null, lifecycle });
    __setPraxisStreamStoreForTests(store);
    __reset();
    const original = globalThis.fetch;
    globalThis.fetch = async (url) => {
        if (String(url).includes("/api/praxis/hitl/pending")) {
            return inbox.fail ? new Response("down", { status: 502 }) : Response.json({ requests: inbox.requests });
        }
        return Response.json({});
    };
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const dock = () => container.querySelector("[data-status-dock]");
    return {
        lifecycle,
        dock,
        text: () => dock().textContent,
        link: (label) => [...dock().querySelectorAll("a")].find((a) => a.textContent.includes(label)) ?? null,
        socket: () => __sockets[0],
        async mount() {
            await act(async () => root.render(createElement(LiveBoardStateProvider, null, createElement(HitlInboxProvider, null, createElement(StatusDock)))));
            await this.settle();
        },
        async settle(fn) {
            await act(async () => {
                fn?.();
                for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
            });
        },
        async step(ms) {
            await act(async () => {
                t.mock.timers.tick(ms);
                for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
            });
        },
        async event(frame) {
            await this.settle(() => __sockets[0].__emit("praxis:event", frame));
        },
        async connect() {
            __sockets[0].connected = true;
            await this.settle(() => __sockets[0].__emit("connect"));
        },
        async cleanup() {
            await act(async () => root.unmount());
            container.remove();
            // The body observer in lib/floating-controls schedules a frame for that removal. jsdom runs frames on
            // whichever setInterval is current, so settle it under this test's mocked clock: a frame left for after
            // the reset would start a real interval that the next test's mocked clearInterval cannot stop.
            await new Promise((r) => setImmediate(r));
            measureFloatingControls();
            t.mock.timers.tick(6_000); // the shared socket's linger, under this test's clock
            lifecycle.dispose();
            store.dispose();
            __setConnectionLifecycleForTests(null);
            __setPraxisStreamStoreForTests(null);
            globalThis.fetch = original;
            t.mock.timers.reset();
        },
    };
}

test("the dock shows the connection, an ordinary request as input needed with its link, and a recent failure that outranks it for ten minutes", async (t) => {
    const inbox = { requests: [ASK] };
    const h = harness(t, inbox);
    try {
        await h.mount();
        assert.equal(h.dock().querySelector("[data-status-connection]").textContent, "Offline", "no transport yet: offline, said plainly");
        assert.equal(h.dock().dataset.alert, "amber");
        assert.match(h.text(), /input needed/);
        const askText = h.dock().querySelector("[data-status-alert-text]");
        assert.equal(askText.textContent, "TheCortex: Answer the two questions below.");
        assert.equal(askText.getAttribute("title"), askText.textContent, "the whole line is kept in the title when the dock clamps it");
        assert.equal(h.link("Answer in Inbox").getAttribute("href"), "/inbox#q1");

        await h.connect();
        assert.equal(h.dock().querySelector("[data-status-connection]").textContent, "Live");

        // Events about a task no longer run along the bottom: the dock shows none of them.
        await h.event({ type: "task.started", eventId: "e1", at: iso(1_000), taskId: "t-9", executor: "codex" });
        assert.doesNotMatch(h.text(), /started on/);

        await h.event({ type: "task.failed", eventId: "e2", at: iso(2_000), taskId: "t-9", error: "Build broke" });
        assert.equal(h.dock().dataset.alert, "red");
        assert.match(h.text(), /recent failure/);
        assert.equal(h.dock().querySelector("[data-status-alert-text]").textContent, "task t-9 FAILED: Build broke");
        assert.equal(h.link("Review current task status").getAttribute("href"), "/task/t-9");
        assert.equal(h.link("Review pending input").getAttribute("href"), "/inbox#q1", "the request the failure outranks stays one tap away");
        assert.equal(h.dock().querySelector('[data-status-alert="red"]').className.includes("motion-safe:animate-pulse"), true, "the red chip pulses only for people who allow motion");

        await h.step(FAILURE_ALERT_WINDOW_MS + 30_000);
        assert.equal(h.dock().dataset.alert, "amber", "ten minutes on, the failure alert ends without a new event");
        assert.equal(h.link("Review pending input"), null);
        assert.equal(h.link("Answer in Inbox").getAttribute("href"), "/inbox#q1");
    } finally {
        await h.cleanup();
    }
});

test("a critical request outranks a failure as request pending; an inbox that cannot be read says so and raises no request alert", async (t) => {
    const inbox = { requests: [CRITICAL] };
    const h = harness(t, inbox);
    try {
        await h.mount();
        await h.connect();
        await h.event({ type: "task.failed", eventId: "f1", at: iso(1_000), taskId: "t-2", error: "Timed out" });
        assert.equal(h.dock().dataset.alert, "red");
        assert.match(h.text(), /request pending/);
        assert.equal(h.link("Acknowledge in Inbox").getAttribute("href"), "/inbox#q-crit");

        inbox.fail = true;
        await h.step(60_000); // the inbox's slow drift poll reads again and fails
        assert.match(h.text(), /recent failure/, "with the inbox unreadable only the failure is certain");
        assert.equal(h.link("Request status unavailable").getAttribute("href"), "/inbox");
        assert.equal(h.link("Acknowledge in Inbox"), null);
    } finally {
        await h.cleanup();
    }
});

test("the dock says Offline once the API stops answering, even while a transport still reads open, and Live again when it answers", async (t) => {
    const api = { outcome: "ok" };
    const h = harness(t, { requests: [] }, api);
    try {
        await h.mount();
        await h.connect();
        const chip = () => h.dock().querySelector("[data-status-connection]");
        assert.equal(chip().textContent, "Live");

        // The socket stays connected here, as the SSE stream through next dev's /api proxy does when the API process dies.
        api.outcome = "unreachable";
        await h.settle(() => h.lifecycle.signal("manual"));
        await h.step(COALESCE_MS);
        assert.equal(h.socket().connected, true, "the transport still reads open");
        assert.equal(h.lifecycle.getState().phase, "offline");
        assert.equal(chip().textContent, "Offline", "the lifecycle's probe has the last word, as in the connection banner");
        assert.equal(chip().dataset.statusConnection, "offline");

        api.outcome = "ok";
        await h.step(RETRY_BASE_MS); // the lifecycle's own retry probes again
        assert.equal(h.lifecycle.getState().phase, "live");
        assert.equal(chip().textContent, "Live", "Live again once the API answers");
    } finally {
        await h.cleanup();
    }
});

test("the event log lists every event in the live buffer, each linked to where it is followed up, and the display size control stays on the dock", async (t) => {
    const h = harness(t, { requests: [] });
    try {
        await h.mount();
        await h.connect();
        assert.equal(h.dock().dataset.alert, "none");
        assert.ok(h.dock().querySelector('[aria-label="Text and display size"]'), "the display size control moved with the dock");
        assert.doesNotMatch(h.dock().className, /inset-x-0/, "a corner dock, not a strip across the page");

        const open = h.dock().querySelector('[aria-label="Open full event log"]');
        assert.equal(open.textContent.trim(), "Event log");
        await h.settle(() => open.click());
        let dialog = document.querySelector('[role="dialog"][aria-label="Event log"]');
        assert.ok(dialog, "the log opens");
        assert.match(dialog.textContent, new RegExp(`0 events in the live buffer, which keeps the latest ${MAX_RECENT_EVENTS}`));
        assert.match(dialog.textContent, /Awaiting telemetry/);
        assert.ok([...dialog.querySelectorAll("a")].some((a) => a.getAttribute("href") === "/activity"), "the Activity page is one tap away");
        await h.settle(() => window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" })));
        assert.equal(document.querySelector('[role="dialog"][aria-label="Event log"]'), null);

        await h.event({ type: "task.completed", eventId: "g1", at: iso(1_000), taskId: "t1", result: { outcome: "success", summary: "Shipped the dock" } });
        await h.event({ type: "council.update", eventId: "g2", at: iso(2_000), council: { sessionId: "c1", topic: "Morning plan", phase: "deliberation", seats: [], convenedAt: T0, thesisCount: 0 } });
        await h.event({ type: "something.new", eventId: "g3", at: iso(3_000) });
        await h.event({ type: "hitl.created", eventId: "g4", at: iso(4_000), request: { id: "q7", question: "Which port?", reason: "explicit_request", requestedAt: iso(4_000) } });

        await h.settle(() => h.dock().querySelector('[aria-label="Open full event log"]').click());
        dialog = document.querySelector('[role="dialog"][aria-label="Event log"]');
        assert.match(dialog.textContent, /4 events in the live buffer/);
        const rows = [...dialog.querySelectorAll("li[data-event-type]")].map((li) => ({
            type: li.dataset.eventType,
            text: li.querySelector("a").textContent,
            href: li.querySelector("a").getAttribute("href"),
        }));
        assert.deepEqual(rows, [
            { type: "hitl.created", text: "Input requested: Which port?", href: "/inbox#q7" },
            { type: "something.new", text: "something.new", href: "/activity" },
            { type: "council.update", text: "council deliberation: Morning plan", href: "/council?session=c1" },
            { type: "task.completed", text: "task t1 success: Shipped the dock", href: "/task/t1" },
        ], "newest first; an event with no task still links somewhere; a type the log does not know yet shows its name");
    } finally {
        await h.cleanup();
    }
});
