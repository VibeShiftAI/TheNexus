import test from "node:test";
import assert from "node:assert/strict";
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { SkillCandidatesHitlCard } from "../schedule-hitl-card.tsx";
import { SkillReviewHistory } from "../skill-proposal.tsx";

const revision = "a".repeat(64);
const row = (kind, status = "ready") => ({
  id: kind + "-test",
  kind,
  category: "operations",
  summary: "Add an observable check.",
  targetSkill: "check-outcomes",
  status,
  revision,
  recommendation: "Keep the guard.",
  rationale: "It failed twice.",
  evidence: "Two reviews",
  assessment: "Independent reviewer: 10/10 compared",
  diff: "--- live/check\n+++ proposed/check\n-old\n+new",
  measure: "Prior 5 vs next 5",
  probation: "Track repeat failures",
});
async function render(t, rows, { history = false, refuse = false } = {}) {
  const box = document.createElement("div");
  const root = createRoot(box);
  const posted = [];
  const resolved = [];
  const metadata = {
    kind: "skill-candidates",
    date: "2026-12-12",
    skillCandidates: rows.map(({ id, kind, category, summary, revision }) => ({
      id,
      kind,
      name: id,
      category,
      summary,
      revision,
    })),
  };
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    if (url === "/api/skill-candidates") return Response.json({ items: rows });
    const record = rows.find((r) => url.includes("/" + r.id + "/"));
    assert.ok(record);
    if (url.endsWith("/review")) return Response.json({ kind: record.kind, workflow: record });
    assert.equal(init.credentials, "include");
    const data = JSON.parse(init.body);
    posted.push(data);
    if (refuse) return Response.json({ error: "Review superseded" }, { status: 409 });
    const next = {
      implement: "pending",
      revise: "preparing",
      defer: "deferred",
      resume: "ready",
      "reject-reviewed": "rejected",
      rollback: "rolled-back",
    };
    record.status = next[data.decision];
    record.revision = "b".repeat(64);
    if (record.status === "pending") record.taskId = "task-1";
    return Response.json({ ok: true, workflow: record });
  });
  const mount = () =>
    act(async () =>
      root.render(
        history
          ? createElement(SkillReviewHistory)
          : createElement(SkillCandidatesHitlCard, {
              request: { id: "legacy", metadata },
              resolving: false,
              onResolve: async (...args) => resolved.push(args),
            }),
      ),
    );
  await mount();
  t.after(() => act(async () => root.unmount()));
  const button = (label) => [...box.querySelectorAll("button")].find((b) => b.textContent.trim() === label);
  const click = async (label) => {
    assert.ok(button(label), label);
    await act(async () => button(label).click());
  };
  const inspect = async () => {
    await click("See what changes");
    assert.match(box.textContent, /proposed\/check/);
    await act(async () => box.querySelector("input[type=checkbox]").click());
  };
  return { box, posted, button, click, inspect, resolved };
}

for (const kind of ["protocol-amendment", "skill-amendment", "skill-split", "skill-retirement", "new"]) {
  test(kind + " requires current diff and shows linked pending status", async (t) => {
    const ui = await render(t, [row(kind)]);
    assert.ok(ui.button("Approve & Implement").disabled);
    assert.match(ui.box.textContent, /Independent reviewer/);
    assert.doesNotMatch(ui.box.textContent, /cannot carry|by hand|Add to library/);
    await ui.inspect();
    await ui.click("Approve & Implement");
    assert.deepEqual(ui.posted, [{ decision: "implement", revision, feedback: "" }]);
    assert.ok(ui.box.querySelector('a[href="/task/task-1"]'));
    assert.match(ui.box.textContent, /Pending/);
    assert.ok(!ui.button("Reject"));
    await ui.click("Done");
    assert.deepEqual(ui.resolved, [["legacy", { choice: "done" }]]);
  });
}
test("requires and persists feedback, counts only actionable rows", async (t) => {
  const ui = await render(t, [row("protocol-amendment"), row("skill-split", "deferred"), row("new", "rejected")]);
  assert.match(ui.box.textContent, /1 awaiting decision/);
  await ui.click("Request Changes");
  assert.ok(ui.button("Send feedback").disabled);
  const input = ui.box.querySelector("textarea");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, "Preserve this rule");
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await ui.click("Send feedback");
  assert.deepEqual(ui.posted, [{ decision: "revise", revision, feedback: "Preserve this rule" }]);
  assert.match(ui.box.textContent, /Preparing/);
  assert.equal(ui.resolved.length, 0);
});
test("defer offers explicit resume in history, rejection survives refresh", async (t) => {
  const ui = await render(t, [row("skill-split")], { history: true });
  await ui.click("Defer");
  assert.ok(!ui.button("Approve & Implement"));
  await ui.click("Resume");
  await ui.click("Reject");
  assert.match(ui.box.textContent, /Rejected/);
  assert.deepEqual(
    ui.posted.map((x) => x.decision),
    ["defer", "resume", "reject-reviewed"],
  );
});
test("a conflict drops consent and keeps the decision out of local counts", async (t) => {
  const ui = await render(t, [row("new")], { refuse: true });
  await ui.inspect();
  await ui.click("Approve & Implement");
  assert.match(ui.box.textContent, /Review superseded/);
  assert.ok(!ui.button("Approve & Implement") || ui.button("Approve & Implement").disabled);
});
test("history shows recovery, QA, failure, regression and rollback", async (t) => {
  const rows = ["held", "failed", "applied", "verified"].map((status) => row(status, status));
  Object.assign(rows[0], { reason: "Worker failed", next: "Retry preparation", retryable: true });
  Object.assign(rows[3], {
    result: { state: "regression", prior: { passed: 5, total: 5 }, current: { passed: 2, total: 5 } },
  });
  const ui = await render(t, rows, { history: true });
  for (const word of ["Held", "Failed", "Applied", "Verified", "Worker failed", "regression", "Roll back"])
    assert.ok(ui.box.textContent.includes(word), word);
  assert.ok(!ui.button("Reject"));
});
