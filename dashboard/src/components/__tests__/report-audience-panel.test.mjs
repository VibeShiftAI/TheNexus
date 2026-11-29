/**
 * The task screen's "Client status report" panel shows the task's recorded audience
 * (`metadata.report_audience`) and saves Robert's change through the task PATCH route, which
 * validates the marker and stamps when it was set (server/__tests__/task-report-audience.test.js).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";

import { ReportAudiencePanel } from "../task-view/report-audience-panel.tsx";

const inherited = { audience: "internal", set_by: "inherited", set_at: "2026-11-29T14:46:12.000Z", inherited_rule: "an internal word in the title" };
const task = (metadata) => ({ id: "task-7", title: "Ask Clay for ClassBento access", description: "", status: "todo", createdAt: "2026-11-20T10:00:00.000Z", metadata });
const button = (c, text) => [...c.querySelectorAll("button")].find((b) => b.textContent === text);

async function mount(props) {
  const c = document.createElement("div");
  document.body.append(c);
  const root = createRoot(c);
  await act(async () => root.render(createElement(ReportAudiencePanel, props)));
  return { c, close() { act(() => root.unmount()); c.remove(); } };
}
function mockFetch(respond) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ path: new URL(String(url), "http://localhost").pathname, method: options?.method ?? "GET", body: options?.body ? JSON.parse(options.body) : undefined });
    return respond(calls.at(-1));
  };
  return { calls, restore() { globalThis.fetch = original; } };
}

test("Robert changes a carried-over value through the task PATCH route, and the screen reloads", async () => {
  let reloads = 0;
  const net = mockFetch(() => ({ ok: true, json: async () => ({ success: true, task: task({}) }) }));
  const ui = await mount({ task: task({ report_audience: inherited }), onChanged: () => { reloads += 1; } });
  try {
    const panel = ui.c.querySelector('[aria-label="Client status report"]');
    assert.match(panel.textContent, /Internal: kept out of client reports and listed for you in Mail Drafts\./);
    assert.match(panel.textContent, /carried over on 2026-11-29 from the retired wording rules \(an internal word in the title\)/);
    await act(async () => button(panel, "Client").click());
    assert.deepEqual(net.calls, [{ path: "/api/tasks/task-7", method: "PATCH", body: { report_audience: { audience: "client", set_by: "robert" } } }]);
    assert.equal(reloads, 1);
    await act(async () => button(panel, "Not recorded").click());
    assert.deepEqual(net.calls.at(-1).body, { report_audience: null });
  } finally {
    ui.close();
    net.restore();
  }
});

test("the server's refusal is shown and nothing reloads", async () => {
  let reloads = 0;
  const net = mockFetch(() => ({ ok: false, status: 400, json: async () => ({ error: "Invalid report_audience: set_by: Required", code: "invalid_report_audience" }) }));
  const ui = await mount({ task: task({}), onChanged: () => { reloads += 1; } });
  try {
    assert.match(ui.c.textContent, /Not recorded: kept out of client reports/);
    await act(async () => button(ui.c, "Internal").click());
    assert.match(ui.c.querySelector("[role=alert]").textContent, /Invalid report_audience/);
    assert.equal(reloads, 0);
  } finally {
    ui.close();
    net.restore();
  }
});

test("a task flagged internal-only says so and offers no audience control", async () => {
  const ui = await mount({ task: task({ internal_only: true, report_audience: { audience: "client", set_by: "robert" } }), onChanged: () => {} });
  try {
    assert.match(ui.c.textContent, /the internal-only flag keeps this out of every client report/);
    assert.equal(ui.c.querySelectorAll("button").length, 0);
  } finally {
    ui.close();
  }
});

test("using the task text explicitly clears the captured summary against the version the operator saw", async () => {
  const client_excerpt = { id: "garden-copy", kind: "next", title: "Calendar" };
  const data = { ...task({ report_audience: { ...inherited, audience: "client", client_excerpt }, report_summary: "" }), version: 17 };
  const net = mockFetch(() => ({ ok: true, json: async () => ({ success: true, task: data }) }));
  const ui = await mount({ task: data, onChanged() {} });
  try {
    await act(async () => button(ui.c, "Use task text").click());
    assert.deepEqual(net.calls.at(-1).body, { report_audience: { audience: "client", set_by: "robert" }, report_summary: null, expected_version: 17 });
  } finally { ui.close(); net.restore(); }
});
