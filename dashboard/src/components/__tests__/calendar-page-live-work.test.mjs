/**
 * /calendar shows the same chat-dispatched work as the home panel.
 *
 * Mounts the real CalendarPage against stubbed /api/calendar and
 * /api/dispatch-insight/live-work responses (same shapes as the home-panel
 * test) and asserts the runtime strip: running, queued (in order) and waiting
 * rows linking to their tasks, one row per task when the grid already has the
 * event (badge on the block instead), an explicit unavailable state, and
 * read-only behaviour (every request is a GET).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";

import CalendarPage from "../../app/calendar/page.tsx";

const HOUR = 3600_000;
const now = Date.now();
const ago = (ms) => new Date(now - ms).toISOString();

const RUNNING = {
    taskId: "dade9c64-a289-4665-9d49-0f53a74dc13c", title: "Show chat-dispatched work and its queue in Today’s Schedule",
    lane: "running", executor: "claude-code", phase: "testing", startedAt: ago(5 * 60_000), boardStatus: "in_progress",
};
const QUEUED_1 = {
    taskId: "a2553798-fbf1-4202-8eb4-c6f2947eac60", title: "Enable executor-recorded document approvals",
    lane: "queued", executor: "claude-code", enqueuedAt: ago(2 * HOUR), position: 1, queueLength: 2, correction: true, boardStatus: "todo",
};
const QUEUED_2 = {
    taskId: "9021f20d-7275-4ed8-8888-cd10077dedb0", title: "Honor Robert-originated task contract changes",
    lane: "queued", executor: "claude-code", enqueuedAt: ago(6 * 60_000), position: 2, queueLength: 2, correction: false, boardStatus: "todo",
};
const WAITING = {
    taskId: "b7708e44-7459-47db-a1b6-bcd07ab2669d", title: "Carry contract decisions through dispatch",
    lane: "waiting", boardStatus: "idea", autoStart: true,
    waitingOn: [{ taskId: QUEUED_2.taskId, title: QUEUED_2.title, lane: "queued", position: 2 }],
};

function calendarEvent(partial) {
    const start = new Date(now);
    start.setHours(10, 0, 0, 0);
    return {
        id: "evt", title: "event", start_time: start.toISOString(), end_time: null, description: null, result: null,
        status: "scheduled", event_type: "praxis_task", project_id: null, task_id: null,
        model_assignment: null, created_at: null, updated_at: null, ...partial,
    };
}

const liveResponse = (items) => ({ at: new Date().toISOString(), praxis: { reachable: true, error: null }, items });

function installFetch(plan) {
    const realFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, init) => {
        const u = String(url);
        calls.push({ url: u, method: init?.method ?? "GET" });
        if (u.includes("/api/praxis/dispatch/automatic-start") && plan.mutate) return plan.mutate(JSON.parse(init.body), init.method);
        if (u.includes("/api/calendar/follow-ups") && plan.schedule) return plan.schedule(JSON.parse(init.body), init.method);
        if (u.includes("/api/calendar")) {
            return new Response(JSON.stringify(plan.calendar), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        if (u.includes("/api/dispatch-insight/live-work")) {
            if (typeof plan.live === "number") return new Response("<!DOCTYPE html>", { status: plan.live, headers: { "Content-Type": "text/html" } });
            return new Response(JSON.stringify(plan.live), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        throw new Error(`unexpected fetch ${u}`);
    };
    return { calls, restore() { globalThis.fetch = realFetch; } };
}

async function settle() {
    for (let round = 0; round < 3; round += 1) {
        await act(async () => {
            await new Promise((resolve) => setImmediate(resolve));
        });
    }
}

async function mount(plan) {
    const fetchStub = installFetch(plan);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
        root.render(createElement(CalendarPage));
    });
    await settle();
    return {
        container,
        calls: fetchStub.calls,
        strip: () => container.querySelector("[data-live-work-strip]"),
        row: (taskId) => container.querySelector(`[data-live-row][data-task-id="${taskId}"]`),
        rows: () => [...container.querySelectorAll("[data-live-row]")].map((el) => [el.getAttribute("data-live-row"), el.getAttribute("data-task-id")]),
        cleanup() {
            act(() => root.unmount());
            container.remove();
            fetchStub.restore();
        },
    };
}

const PREPARED = { ...WAITING, taskId: "prepared-successor", title: "Prepared successor", autoStart: false };

test("calendar page: the strip lists running and queued work in queue order with chained successors under their predecessor; loose follow-ups render in their own section under the grid", async () => {
    const view = await mount({ calendar: [], live: liveResponse([RUNNING, QUEUED_1, QUEUED_2, WAITING, PREPARED]) });
    try {
        assert.ok(view.strip(), "the strip renders above the grid");
        const chainedRow = view.strip().querySelector(`[data-live-row="waiting"][data-task-id="${WAITING.taskId}"]`);
        assert.ok(chainedRow, "the automatic-start successor is in the strip");
        assert.equal(chainedRow.getAttribute("data-chained-after"), `live:${QUEUED_2.taskId}`);
        assert.equal(chainedRow.previousElementSibling.getAttribute("data-task-id"), QUEUED_2.taskId, "directly under the task it waits on");
        assert.equal(view.strip().querySelector(`[data-task-id="${PREPARED.taskId}"]`), null, "the manual-start follow-up is not in the strip");
        assert.match(view.strip().querySelector("[data-live-followups-link]").textContent, /1 follow-up below/);
        assert.equal(view.strip().querySelector("[data-live-followups-link]").getAttribute("href"), "#followups");
        const section = view.container.querySelector("#followups[data-live-followups]");
        assert.ok(section, "the follow-ups section is on the page");
        assert.ok(section.compareDocumentPosition(view.strip()) & Node.DOCUMENT_POSITION_PRECEDING, "the section comes after the strip and grid");
        assert.ok(section.querySelector(`[data-live-row="waiting"][data-task-id="${PREPARED.taskId}"]`), "the loose follow-up is in the section");
        assert.equal(section.querySelector(`[data-task-id="${WAITING.taskId}"]`), null, "the chained successor is not repeated there");
        assert.deepEqual(view.rows(), [
            ["running", RUNNING.taskId],
            ["queued", QUEUED_1.taskId],
            ["queued", QUEUED_2.taskId],
            ["waiting", WAITING.taskId],
            ["waiting", PREPARED.taskId],
        ]);
        for (const item of [RUNNING, QUEUED_1, QUEUED_2, WAITING]) {
            const link = view.row(item.taskId).querySelector(`a[href="/task/${item.taskId}"]`);
            assert.ok(link, `${item.lane} row links to its task`);
            assert.equal(link.textContent, item.title);
        }
        assert.match(view.row(QUEUED_1.taskId).textContent, /queued #1 of 2/);
        assert.match(view.row(QUEUED_1.taskId).querySelector("[data-live-clock]").textContent, /^#1$/);
        assert.match(view.row(WAITING.taskId).textContent, /waiting on “Honor Robert-originated task contract changes” \(queued #2\)/);
        assert.ok(view.row(WAITING.taskId).previousElementSibling.querySelector(`a[href="/task/${QUEUED_2.taskId}"]`), "the predecessor it hangs under links to its task");
        assert.match(view.container.querySelector("[data-live-queued-count]").textContent, /^2 queued$/);
        assert.equal(view.container.querySelector("[data-live-availability]"), null);
        assert.ok(view.calls.every((c) => c.method === "GET"), "display never writes");
    } finally {
        view.cleanup();
    }
});

test("calendar page: a task on the grid and in the queue is badged on its block, not listed twice", async () => {
    const slot = calendarEvent({ id: "slot-contract", title: "Slot: contract fix", task_id: QUEUED_2.taskId });
    const view = await mount({ calendar: [slot], live: liveResponse([RUNNING, QUEUED_1, QUEUED_2]) });
    try {
        assert.equal(view.row(QUEUED_2.taskId), null, "no second row for the queued task that has a calendar block");
        const badge = view.container.querySelector('[data-live-badge="queued"]');
        assert.ok(badge, "the grid block carries the badge");
        assert.match(badge.textContent, /queued #2 of 2/);
        assert.deepEqual(view.rows(), [["running", RUNNING.taskId], ["queued", QUEUED_1.taskId]]);
        assert.match(view.container.textContent, /Slot: contract fix/);
    } finally {
        view.cleanup();
    }
});

test("calendar page: runtime read unavailable keeps the grid and says the queue cannot be shown", async () => {
    const llm = calendarEvent({ id: "llm", title: "Local LLM Nightly Synthesis", event_type: "local_llm:synthesis" });
    const view = await mount({ calendar: [llm], live: 404 });
    try {
        assert.match(view.container.textContent, /Local LLM Nightly Synthesis/);
        const note = view.container.querySelector('[data-live-availability="unavailable"]');
        assert.ok(note, "an explicit unavailable note");
        assert.match(note.textContent, /Runtime queue unavailable/);
        assert.deepEqual(view.rows(), []);
        assert.doesNotMatch(view.container.textContent, /Nothing running or queued/);
    } finally {
        view.cleanup();
    }
});

test("calendar page: a live read with nothing in flight says so, instead of staying silent", async () => {
    const view = await mount({ calendar: [], live: liveResponse([]) });
    try {
        assert.match(view.container.textContent, /Nothing running or queued in the runtime right now/);
        assert.match(view.container.querySelector("[data-live-queued-count]").textContent, /^0 queued$/);
    } finally {
        view.cleanup();
    }
});

test("calendar page: queued work shown only as a badge is still reported as work, and the block title links to the task", async () => {
    const slot = calendarEvent({ id: "slot-head", title: "Slot: approvals", task_id: QUEUED_1.taskId });
    const view = await mount({ calendar: [slot], live: liveResponse([{ ...QUEUED_1, queueLength: 1 }]) });
    try {
        assert.deepEqual(view.rows(), [], "no standalone row: the slot carries the badge");
        assert.match(view.container.querySelector("[data-live-queued-count]").textContent, /^1 queued$/);
        assert.doesNotMatch(view.container.textContent, /Nothing running or queued/);
        assert.ok(view.container.querySelector("[data-live-badged-only]"), "the strip points at the badged slot instead");
        const link = view.container.querySelector(`a[href="/task/${QUEUED_1.taskId}"]`);
        assert.ok(link, "the grid block's title links to the task");
        assert.equal(link.textContent, "Slot: approvals");
        assert.ok(view.container.querySelector('[data-live-badge="queued"]'));

        // The title link opens the task, not the editor: its click must not
        // bubble into the block's edit handler. The rest of the block still
        // opens the editor. (jsdom has no navigation; preventDefault keeps the
        // anchor's default action quiet without touching React's propagation.)
        const click = (el) => act(() => {
            el.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
        });
        view.container.addEventListener("click", (e) => e.preventDefault());
        const editorOpen = () => /Edit Schedule Event/.test(view.container.textContent);
        assert.equal(editorOpen(), false, "no editor before any click");
        click(link);
        assert.equal(editorOpen(), false, "clicking the task title leaves the calendar editor closed");
        const block = link.closest(".cursor-pointer");
        assert.ok(block, "the title sits inside the clickable grid block");
        click(block);
        assert.equal(editorOpen(), true, "clicking the block itself opens the editor for that event");
        assert.equal(view.container.querySelector('input[value="Slot: approvals"]') !== null, true, "the editor is for the clicked event");
    } finally {
        view.cleanup();
    }
});


test("prepared Canva follow-up stays distinct and the calendar button explicitly saves automatic start", async () => {
    const prepared = { taskId:"canva",title:"Canva export",taskVersion:7,lane:"waiting",boardStatus:"planning",autoStart:false,waitingOn:[] };
    const plan = { calendar:[],live:liveResponse([prepared]),mutate(body,method) {
        assert.equal(method,"POST"); assert.deepEqual(body,{taskId:"canva",expectedVersion:7});
        const request = {taskId:"canva",state:"waiting",requestedAt:new Date().toISOString(),detail:"Predecessors complete; checking dispatch readiness."};
        plan.live = liveResponse([{...prepared,autoStart:true,automaticStart:request}]);
        return new Response(JSON.stringify({request}),{status:200});
    }};
    const view = await mount(plan);
    try {
        assert.match(view.container.textContent,/prepared · not scheduled/);
        assert.match(view.container.querySelector("[data-live-queued-count]").textContent,/0 queued/);
        const button = [...view.container.querySelectorAll("button")].find(b=>b.textContent==="Queue to start now");
        assert.ok(button);
        await act(async()=>button.click()); await settle();
        assert.match(view.container.textContent,/Cancel automatic start/);
        assert.doesNotMatch(view.container.textContent,/prepared · not scheduled/);
    } finally { view.cleanup(); }
});

test("calendar page: adding a prepared follow-up to the calendar posts once, then the refetch shows it as a slot", async () => {
    const prepared = { taskId:"canva",title:"Canva export",taskVersion:7,lane:"waiting",boardStatus:"planning",autoStart:false,waitingOn:[] };
    const posts = [];
    const plan = { calendar:[calendarEvent({ id:"last", task_id:"final", title:"[Slot 6] Final planned task" })], live:liveResponse([prepared]), schedule(body, method) {
        posts.push({ body, method });
        const event = { ...calendarEvent({ id:"followup-1", task_id:"canva", title:"Follow-up: Canva export" }), start_time: new Date(now + 2 * HOUR).toISOString() };
        plan.calendar = [...plan.calendar, event];
        plan.live = liveResponse([]);
        return new Response(JSON.stringify({ event, after:{ id:"last", title:"[Slot 6] Final planned task" } }), { status: 201 });
    } };
    const view = await mount(plan);
    try {
        const button = [...view.container.querySelectorAll("button")].find((b) => /Add to calendar after today’s last task/.test(b.textContent));
        assert.ok(button, "the prepared follow-up offers the calendar slot");
        await act(async () => button.click()); await settle();
        assert.deepEqual(posts, [{ method:"POST", body:{ taskId:"canva" } }]);
        assert.equal(view.row("canva"), null, "the task left the follow-ups once it had a slot");
        assert.ok([...view.container.querySelectorAll("a")].some((a) => a.textContent === "Follow-up: Canva export"), "the new slot is on the grid");
    } finally { view.cleanup(); }
});

test("calendar page: a successor with automatic start is drawn right under its predecessor's grid block", async () => {
    const slot = calendarEvent({ id: "slot-contract", title: "Slot: contract fix", task_id: QUEUED_2.taskId });
    const view = await mount({ calendar: [slot], live: liveResponse([RUNNING, QUEUED_1, QUEUED_2, WAITING]) });
    try {
        const chainedRow = view.row(WAITING.taskId);
        assert.equal(chainedRow.getAttribute("data-chained-after"), "slot-contract");
        assert.equal(chainedRow.closest("[data-live-work-strip]"), null, "it is on the grid, not in the strip");
        const block = view.container.querySelector('input, [data-live-badge="queued"]').closest(".cursor-pointer");
        assert.ok(block, "the predecessor block is on the grid");
        assert.equal(block.nextElementSibling, chainedRow, "the successor strip is the element right after the block");
        const blockBottom = parseFloat(block.style.top) + parseFloat(block.style.height);
        assert.ok(parseFloat(chainedRow.style.top) >= blockBottom, "it sits below the block, not over it");
        assert.ok(chainedRow.querySelector(`a[href="/task/${WAITING.taskId}"]`), "and links to its task");
        assert.equal(view.container.querySelector("[data-live-followups]"), null, "nothing loose remains for the section");
    } finally { view.cleanup(); }
});

test("calendar grid and open details follow the persisted task state through refetch", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const event = calendarEvent({
        id: "praxis-task-flow", task_id: "flow", title: "S14 · Deliver report",
        status: "in_review", updated_at: ago(HOUR),
    });
    const plan = { calendar: [event], live: liveResponse([{ ...RUNNING, taskId: "flow" }]) };
    const view = await mount(plan);
    try {
        const block = view.container.querySelector('a[href="/task/flow"]').closest(".cursor-pointer");
        assert.match(block.textContent, /In review/);
        assert.doesNotMatch(block.textContent, /running/i);
        await act(async () => block.click());
        const dialog = view.container.querySelector('[role="dialog"]');
        assert.match(dialog.textContent, /In review/);
        assert.match(dialog.textContent, /S14 · Deliver report/);
        assert.doesNotMatch(dialog.textContent, /Save Event/);
        plan.calendar = [{ ...event, status: "waiting_on_robert" }];
        await act(async () => { t.mock.timers.tick(60_000); });
        await settle();
        assert.match(dialog.textContent, /Waiting on Robert/);
        assert.doesNotMatch(dialog.textContent, /In review/);
    } finally { view.cleanup(); t.mock.timers.reset(); }
});

test("overlapping tasks started on earlier days each keep a visible row and their original clock", async () => {
    const previous = new Date(now);
    previous.setDate(previous.getDate() - 1);
    previous.setHours(23, 45, 0, 0);
    const previousStart = previous.toISOString();
    const events = ["one", "two"].map((task_id, i) => calendarEvent({
        id: `praxis-task-${task_id}`, task_id, title: `S${i + 1} · Carry-over ${task_id}`,
        start_time: previousStart, status: i ? "in_review" : "running",
    }));
    const view = await mount({ calendar: events, live: liveResponse([]) });
    try {
        for (const event of events) {
            const row = view.container.querySelector(`a[href="/task/${event.task_id}"]`).closest(".cursor-pointer");
            assert.equal(row.style.position, "", "each carried event occupies its own row in normal flow");
            const time = row.querySelector("time");
            assert.equal(time.dateTime, previousStart);
            assert.match(time.textContent, new RegExp(previous.toLocaleDateString([], { month: "short", day: "numeric" })));
            assert.equal(view.container.querySelectorAll(`a[href="/task/${event.task_id}"]`).length, 1);
        }
    } finally { view.cleanup(); }
});

test("a task adopted in place labels fallback clocks by their recorded source", async () => {
    const events = [["board", "Board updated"], ["completion", "Completed"], ["queue", "Queued"], ["dispatch", "Started"]]
        .map(([source, label]) => ({
            event: calendarEvent({ id: `old-${source}`, task_id: source, task_start_source: source, status: source === "queue" ? "queued" : "completed" }),
            label,
        }));
    const view = await mount({ calendar: events.map(({ event }) => event), live: liveResponse([]) });
    try {
        for (const { event, label } of events) {
            const row = view.container.querySelector(`a[href="/task/${event.task_id}"]`).closest(".cursor-pointer");
            await act(async () => row.click());
            const dialog = view.container.querySelector('[role="dialog"]');
            assert.ok([...dialog.querySelectorAll("dt")].some(field => field.textContent === label), label);
            await act(async () => dialog.querySelector('[aria-label="Close event"]').click());
        }
    } finally { view.cleanup(); }
});

test("concurrent dispatches have separate chronological rows while the planned slot keeps its hour", async () => {
    const at = (hour, minute = 0) => {
        const time = new Date(now);
        time.setHours(hour, minute, 0, 0);
        return time.toISOString();
    };
    const dispatched = (slot, start) => calendarEvent({
        id: `praxis-task-t${slot}`, task_id: `t${slot}`, title: `S${slot} · Work ${slot}`,
        status: "running", task_start_source: "dispatch", start_time: start,
    });
    const first = dispatched(5, at(10)), second = dispatched(6, at(10)), third = dispatched(7, at(10, 15));
    const plan = calendarEvent({ id: "plan", task_id: "planned", start_time: at(10) });
    const later = dispatched(8, at(12));
    const view = await mount({ calendar: [third, first, second, plan, later], live: liveResponse([]) });
    try {
        const row = event => view.container.querySelector(`a[href="/task/${event.task_id}"]`).closest(".cursor-pointer");
        for (const event of [first, second, third]) {
            const block = row(event);
            assert.equal(block.style.position, "", "each overlapping task occupies a separate row");
            assert.equal(block.querySelector("a").textContent, event.title);
            assert.equal(block.querySelector("time").dateTime, event.start_time);
            assert.match(block.textContent, /Running/);
            assert.equal(view.container.querySelectorAll(`a[href="/task/${event.task_id}"]`).length, 1);
        }
        assert.ok(row(second).compareDocumentPosition(row(third)) & Node.DOCUMENT_POSITION_FOLLOWING);
        assert.equal(row(plan).style.top, "800px");
        assert.equal(row(later).style.top, "960px");
    } finally { view.cleanup(); }
});
