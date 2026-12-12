// Driven by Praxis tests/skill_proposal_cockpit.integration.ts. This process
// has no production origin, credentials, database, or worker transport.
import assert from "node:assert/strict";
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { SkillCandidatesHitlCard } from "../src/components/schedule-hitl-card.tsx";

const [origin, id] = process.argv.slice(2);
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const request = globalThis.fetch;
const pending = new Set();
globalThis.fetch = (url, init) => {
  assert.ok(url.startsWith("/api/skill-candidates/"));
  const response = request(origin + url, init);
  pending.add(response);
  response.finally(() => pending.delete(response));
  return response;
};
const box = document.createElement("div");
const root = createRoot(box);
const card = {
  id: "issued-before-upgrade",
  metadata: {
    date: "2026-12-01",
    kind: "skill-candidates",
    skillCandidates: [{ id, kind: "protocol-amendment", name: id, category: "protocols" }],
  },
};
async function settle() {
  await act(async () => {
    while (pending.size) await Promise.all([...pending]);
    await new Promise((resolve) => setImmediate(resolve));
  });
}
const button = (name) => [...box.querySelectorAll("button")].find((b) => b.textContent.trim() === name);
await act(async () =>
  root.render(createElement(SkillCandidatesHitlCard, { request: card, resolving: false, onResolve: assert.fail })),
);
await settle();
assert.equal(button("Approve & Implement")?.disabled, true, box.textContent);
await act(async () => button("See what changes").click());
await settle();
assert.match(box.querySelector("pre").textContent, /\+\+\+ proposed\/protocols\//);
await act(async () => box.querySelector("input[type=checkbox]").click());
assert.equal(button("Approve & Implement").disabled, false);
await act(async () => button("Approve & Implement").click());
await settle();
assert.match(box.textContent, /Pending implementation and QA/);
assert.equal(button("Reject"), undefined);
await act(async () => root.unmount());
console.log(id + " inspected diff, confirmed revision and observed Pending implementation and QA");
