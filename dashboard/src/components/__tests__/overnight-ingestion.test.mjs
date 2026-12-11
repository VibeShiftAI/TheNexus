import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IngestionReadout } from "../bridge/overnight-ingestion.tsx";
import { createOvernightReader, itemProgress } from "../../lib/overnight-ingestion.ts";

const hour = 60 * 60 * 1000;
const start = Date.parse("2026-12-11T03:00Z");
const stamp = offset => new Date(start + offset * hour).toISOString();
const at = start + 3 * hour;
const item = (hash, status, jobStatus, completedAt, skip_reason) => ({ hash, title: hash, outcome: { status, skip_reason },
  job: { id: hash, status: jobStatus, completedAt } });
const run = { run_id: "tonight", created_at: stamp(0), updated_at: stamp(0), status: "enqueued", items: [
  item("Read A", "succeeded", "succeeded", stamp(1)),
  item("Dropped B", "skipped", "succeeded", stamp(2), "salience-triage (0.2 < 0.4)"),
  item("Exhausted", "pending", "failed", stamp(3)),
  item("Cancelled", "pending", "cancelled", stamp(2)),
  item("Retry", "failed", "queued"),
  { ...item("Reading C", "succeeded", "running"), job: { id: "c", status: "running", step: "Refine" } },
], evidence: { sources_total: 5, sources_outstanding: 2 }, evidence_titles: ["Evidence source"] };
const group = { id: "ingest_item:tonight", runId: "tonight", type: "ingest_item", running: 1, queued: 2,
  total: 6, finished: 4, items: [{ id: "c", type: "ingest_item", sourceTitle: "Reading C" }] };
const maintenance = { type: "nightly_synthesis", name: "Nightly synthesis", running: 0, queued: 1, items: [] };
const queue = { overnightProgressAvailable: true, runs: [group, maintenance] };
const role = { role: "ingestion.refine", is_active: true, assignment: "cli:test-executor/route-A", resolvedModel: "route-A", cli: { backend: "test-executor" } };
function render(props) {
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(createElement(IngestionReadout, { run, queue, roles: [role], at, fresh: true, ...props }));
  return root;
}

test("source progress partitions retries, unfinished refinement, triage, terminal failures and cancellations", () => {
  const view = render();
  assert.equal(view.querySelector("progress").value, 4);
  assert.equal(view.querySelector("progress").max, 6);
  for (const words of ["2 left", "1 processed", "1 skipped at triage", "1 cancelled", "1 waiting", "1 failed", "Refine Reading C",
    "Evidence Evidence source", "3 of 5 sources done", "2 outstanding", "test-executor / route-A", "Nightly synthesis 1 queued"]) {
    assert.ok(view.textContent.includes(words), words);
  }
  assert.deepEqual([...view.querySelectorAll("a")].map(a => a.getAttribute("href")), ["/knowledge-ingestion", "/local-queue"]);
  assert.equal(itemProgress(run, at).perHour, 1);
  assert.equal(itemProgress(run, at).estimateAt, at + 2 * hour);
  assert.match(view.textContent, /Estimated item finish/);
});

test("projection requires timed terminal sources from this run and a moving queue", () => {
  const empty = { ...run, items: [item("old", "succeeded", "succeeded", stamp(-1)),
    item("future", "succeeded", "succeeded", stamp(8)), item("pending", "pending", "queued")] };
  assert.doesNotMatch(render({ run: empty }).textContent, /items\/hour|Estimated/);
  const paused = render({ queue: { ...queue, worker: { paused: true, pauseSource: "governor", pauseReason: "Waiting for memory" } } });
  assert.match(paused.textContent, /paused by resource governor · Waiting for memory/i);
  assert.doesNotMatch(paused.textContent, /Estimated/);
  const only = { ...run, items: [item("first", "succeeded", "succeeded", stamp(2)), item("next", "pending", "queued")], evidence_titles: [] };
  assert.equal(itemProgress(only, at).perHour, 0.5);
  const held = render({ run: only, queue: { runs: [{ ...group, running: 0, items: [], allowedNow: false, waitReason: "Local lane closed" }] } });
  assert.match(held.textContent, /Local lane closed/);
  assert.doesNotMatch(held.textContent, /Estimated/);
});

test("last run stays compact while maintenance takes the worker", () => {
  const view = render({ queue: { runs: [{ ...maintenance, running: 1, queued: 0 }] }, run: { ...run, status: "finalized",
    updated_at: stamp(3), items: run.items.slice(0, 4), evidence_titles: [] } });
  assert.match(view.textContent, /Last run finished.+1 processed.+2 evidence sources outstanding/);
  assert.match(view.textContent, /Nightly synthesis 1 running/);
  assert.equal(view.querySelector("progress"), null);
});

test("legacy API joins only the scheduled run and its item clocks, reusing unchanged queue history", async t => {
  const prior = { ...run, trigger: "ingestion_cron" };
  const latest = { ...prior, run_id: "manual", trigger: "manual" };
  const calls = [];
  t.mock.method(globalThis, "fetch", async path => {
    calls.push(path);
    const response = path.endsWith("limit=1") ? { runs: [latest] }
      : path.endsWith("limit=60") ? { runs: [latest, prior] }
      : path.endsWith("/tonight") ? { ...prior, items: prior.items.map(({ job, ...item }) => item) }
      : path === "/api/local-queue" ? { jobs: [
        { type: "ingest_item", status: "succeeded", payload: { run_id: "tonight", item_hash: "Read A" }, completedAt: stamp(2) },
        { id: "c", type: "ingest_item", status: "running", payload: { run_id: "tonight", item_hash: "Reading C" } },
        { type: "ingest_item", status: "succeeded", payload: { run_id: "manual", item_hash: "Read A" }, completedAt: stamp(1) },
        { type: "ingestion_finalize_run", status: "succeeded", payload: { run_id: "tonight" }, completedAt: stamp(3) },
      ] } : null;
    assert.ok(response, path);
    return Response.json(response);
  });
  const read = createOvernightReader();
  const legacy = { runs: [group] };
  const first = await read(legacy);
  assert.equal(itemProgress(first, at).perHour, 0.5);
  assert.equal(await read(legacy), first);
  assert.equal(calls.filter(path => path === "/api/local-queue").length, 1);
  const view = render({ queue: legacy, run: first });
  assert.match(view.textContent, /Working on Reading C/);
  assert.match(view.textContent, /Progress unreported/);
});
