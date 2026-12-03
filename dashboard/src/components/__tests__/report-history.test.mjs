/**
 * A project's "Report history" keeps a report Praxis built but did not prepare for sending (status
 * `skipped`): its reason and everything it left out of the client copy, recorded decisions included
 * (rows marked internal, questions recorded as not client-facing). Nothing can send it from here.
 * Praxis stores the record (Praxis tests/stakeholder-weekly-progress.test.ts, "a skipped weekly
 * progress report is kept as a record of everything it left out").
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";

import { ReportHistorySection } from "../project-comms.tsx";

const internal = { audience: "internal", set_by: "robert", set_at: "2026-11-27T10:00:00.000Z" };
const skipped = {
  id: "sr_skipped",
  project_id: "p-1",
  project_name: "Project One",
  trigger: "weekly",
  status: "skipped",
  skipped_reason: "nothing to report this week: no open or completed work and no open question",
  generated_at: "2026-11-29T15:00:00.000Z",
  recipients: [],
  items: [],
  questions: [],
  summary: "",
  feedback: [],
  withheld: [
    { kind: "item", ref: "calendar", task_id: "calendar", title: "Confidential calendar details", reason: "internal", detail: "Marked internal by robert. Mark its task client-facing to include it.", marker: internal },
    { kind: "item", ref: "ledger", task_id: "ledger", line: "summary", title: "Reconcile the ledger", reason: "internal", detail: "Its summary is marked internal by robert.", marker: internal },
    { kind: "question", ref: "q-owner", title: "Who owns the booking calendar?", reason: "not_client_facing", detail: "Recorded as not client-facing." },
  ],
};
const draft = {
  id: "sr_draft",
  project_id: "p-1",
  project_name: "Project One",
  trigger: "manual",
  status: "draft",
  generated_at: "2026-11-28T15:00:00.000Z",
  recipients: [{ email: "client@example.com", role: "decision_maker" }],
  items: [{ id: "i-1", kind: "progress", title: "Book the venue" }],
  questions: [],
  summary: "The venue is booked.",
  feedback: [],
  withheld: [{ kind: "item", ref: "calendar", task_id: "calendar", title: "Confidential calendar details", reason: "internal", detail: "Marked internal by robert." }],
};
const tooManyAsks = {
  ...skipped,
  id: "sr_asks",
  trigger: "manual",
  generated_at: "2026-11-27T15:00:00.000Z",
  skipped_reason: "Internal prioritization required: a client report may contain at most 3 asks; this report has 4. Keep one related decision together before sending.",
  withheld: [],
};

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

async function mount(reports) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    const parsed = new URL(String(url), "http://localhost");
    calls.push({ path: parsed.pathname, project: parsed.searchParams.get("project_id"), method: options?.method ?? "GET" });
    return { ok: true, status: 200, json: async () => ({ reports }) };
  };
  const c = document.createElement("div");
  document.body.append(c);
  const root = createRoot(c);
  await act(async () => root.render(createElement(ReportHistorySection, { projectId: "p-1", refreshToken: 0 })));
  await settle();
  // The section starts folded; Robert opens it.
  const header = [...c.querySelectorAll("button")].find((b) => /Report history/.test(b.textContent));
  assert.ok(header, "the Report history header is shown");
  await act(async () => header.click());
  await settle();
  return {
    c,
    calls,
    entry: (status) => c.querySelector(`li[data-report-status="${status}"]`),
    close() {
      act(() => root.unmount());
      c.remove();
      globalThis.fetch = original;
    },
  };
}

test("a skipped report stays in the history with its reason and every entry it left out, recorded decisions included", async () => {
  const ui = await mount([draft, skipped]);
  try {
    const entry = ui.entry("skipped");
    assert.ok(entry, "the skipped report is listed");
    assert.match(entry.textContent, /skipped/);
    assert.equal(
      entry.querySelector("[data-skipped-reason]").textContent,
      "Not prepared for sending: nothing to report this week: no open or completed work and no open question. Nothing was sent; this entry is your record of what it left out.",
    );
    const list = entry.querySelector('section[aria-label="Kept out of the client copy"]');
    assert.ok(list, "the withheld list is shown for the skipped report");
    assert.match(list.textContent, /Kept out of the client copy \(3\)/);
    assert.match(list.textContent, /Nothing was sent: the report was not prepared for sending\./);
    assert.deepEqual(
      [...list.querySelectorAll("li")].map((li) => [li.dataset.withheld, li.querySelector("span").textContent]),
      [["internal", "Work item"], ["internal", "Work item, summary only"], ["not_client_facing", "Question"]],
    );
    assert.match(list.textContent, /Confidential calendar details/);
    assert.match(list.textContent, /Marked internal by robert\. Mark its task client-facing to include it\./);
    assert.match(list.textContent, /Who owns the booking calendar\?/);
    assert.match(list.textContent, /Recorded as not client-facing\./);
    assert.deepEqual(
      [...list.querySelectorAll("a")].map((a) => a.getAttribute("href")),
      ["/task/calendar", "/task/ledger"],
    );
    // Nothing can send a skipped report from here; the draft beside it keeps its Send button.
    assert.equal([...entry.querySelectorAll("button")].length, 0);
    assert.ok([...ui.entry("draft").querySelectorAll("button")].some((b) => b.textContent === "Send"));
    assert.deepEqual(ui.calls.map(({ path, project, method }) => [method, path, project]), [["GET", "/api/praxis/stakeholder-reports", "p-1"]]);
  } finally {
    ui.close();
  }
});

test("other reports keep their summary line, and a skipped report with nothing withheld shows its reason alone", async () => {
  const ui = await mount([draft, tooManyAsks]);
  try {
    const shown = ui.entry("draft");
    assert.match(shown.textContent, /The venue is booked\./);
    assert.equal(shown.querySelector("[data-skipped-reason]"), null);
    // A draft's list is shown with the draft in Mail Drafts, not here.
    assert.equal(shown.querySelector('section[aria-label="Kept out of the client copy"]'), null);

    const asks = ui.entry("skipped");
    assert.equal(
      asks.querySelector("[data-skipped-reason]").textContent,
      "Not prepared for sending: Internal prioritization required: a client report may contain at most 3 asks; this report has 4. Keep one related decision together before sending. Nothing was sent; this entry is your record of what it left out.",
    );
    assert.equal(asks.querySelector('section[aria-label="Kept out of the client copy"]'), null);
    assert.equal([...asks.querySelectorAll("button")].length, 0);
  } finally {
    ui.close();
  }
});
