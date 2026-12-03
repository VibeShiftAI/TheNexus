import test from "node:test";
import assert from "node:assert/strict";
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { ReportAudienceControl } from "../report-audience-control.tsx";
import { readReportAudience, reportAudienceSummary } from "../../lib/report-audience.ts";

const inherited = { audience: "client", set_by: "inherited", set_at: "2026-11-29T14:46:12.000Z",
  internal_lines: ["summary"], inherited_rule: "shown without its summary" };
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const button = (c, text) => [...c.querySelectorAll("button")].find((b) => b.textContent === text);

function mount(props) {
  const saved = [];
  const c = document.createElement("div");
  document.body.append(c);
  const root = createRoot(c);
  const render = (marker) => act(() => root.render(createElement(ReportAudienceControl, {
    lines: ["summary", "next_step"], ...props, marker,
    onSave: async (next) => { saved.push(next); },
  })));
  render(props.marker);
  return { c, saved, render, close() { act(() => root.unmount()); c.remove(); } };
}

test("a carried-over starting value says what it is, and Confirm records the same decision as Robert's", async () => {
  const t = mount({ marker: inherited });
  try {
    assert.match(t.c.textContent, /Client: shown in client reports without its summary\./);
    assert.match(t.c.textContent, /Starting value carried over on 2026-11-29 from the retired wording rules \(shown without its summary\)\. Confirm it or change it\./);
    await act(async () => button(t.c, "Confirm").click());
    await settle();
    assert.deepEqual(t.saved, [{ audience: "client", set_by: "robert", internal_lines: ["summary"] }]);
  } finally {
    t.close();
  }
});

test("Robert switches the audience, chooses the internal lines, or clears the marker", async () => {
  const t = mount({ marker: { audience: "client", set_by: "robert", set_at: "2026-11-30T09:00:00.000Z" } });
  try {
    assert.match(t.c.textContent, /Recorded by robert on 2026-11-30\./);
    assert.equal(button(t.c, "Confirm"), undefined, "only a carried-over value needs confirming");
    await act(async () => t.c.querySelector('[aria-label="Keep the next step internal"]').click());
    await act(async () => button(t.c, "Internal").click());
    await act(async () => button(t.c, "Not recorded").click());
    await settle();
    assert.deepEqual(t.saved, [
      { audience: "client", set_by: "robert", internal_lines: ["next_step"] },
      { audience: "internal", set_by: "robert" },
      null,
    ]);
    t.render(null);
    assert.match(t.c.textContent, /Not recorded: kept out of client reports and listed for you in Mail Drafts\./);
    assert.equal(button(t.c, "Not recorded").disabled, true);
  } finally {
    t.close();
  }
});

test("the internal-only flag wins and offers no control; a malformed marker reads as none", () => {
  const t = mount({ marker: { audience: "client", set_by: "robert" }, internalOnly: true });
  try {
    assert.match(t.c.textContent, /Internal: the internal-only flag keeps this out of every client report\./);
    assert.equal(t.c.querySelectorAll("button").length, 0);
  } finally {
    t.close();
  }
  for (const value of [undefined, null, "client", { audience: "everyone", set_by: "robert" }, { audience: "client" },
    { audience: "client", set_by: "robert", internal_lines: ["title"] }]) {
    assert.equal(readReportAudience(value), null);
  }
  assert.equal(reportAudienceSummary(readReportAudience({ audience: "internal", set_by: "praxis:qa-improvement" })),
    "Internal: kept out of client reports and listed for you in Mail Drafts.");
});

test("Robert sees the public excerpt and can confirm, withhold a line or explicitly replace the excerpt", async () => {
  const client_excerpt = { id: "calendar-status", kind: "in_progress", title: "Client review", summary: "The calendar is ready." };
  const marker = readReportAudience({ audience: "client", set_by: "inherited", client_excerpt });
  const ui = mount({ marker });
  try {
    assert.match(ui.c.textContent, /Client review/);
    assert.match(ui.c.textContent, /The calendar is ready\./);
    await act(async () => button(ui.c, "Confirm").click());
    await act(async () => ui.c.querySelector('[aria-label="Keep the summary internal"]').click());
    await act(async () => button(ui.c, "Use task text").click());
    await act(async () => button(ui.c, "Internal").click());
    assert.deepEqual(ui.saved, [
      { audience: "client", set_by: "robert", client_excerpt },
      { audience: "client", set_by: "robert", client_excerpt, internal_lines: ["summary"] },
      { audience: "client", set_by: "robert" },
      { audience: "internal", set_by: "robert" },
    ]);
    assert.equal(readReportAudience({ audience: "client", set_by: "robert", client_excerpt: { ...client_excerpt, title: "" } }), null);
  } finally { ui.close(); }
});
