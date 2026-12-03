import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ChatSessionCore } from "../bridge/chat-session-core";
import type { ChatActivityView } from "@/lib/chat-activity";

const root = process.cwd();
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf-8");

// Task bf889b8a (2026-12-03) swapped the first two: Tactical is now on the left (above, when the stations stack),
// so a dispatch flies left to right. The assertions below are the same ones, in the new order.
test("the home stations run Tactical, Ops Dispatch, Knowledge, Power, inside the flight deck, and power up in that order", () => {
  const page = read("src/app/page.tsx");
  const deck = page.slice(page.indexOf("<DispatchFlightDeck"), page.indexOf("</DispatchFlightDeck>"));
  const ids = [...deck.matchAll(/id="(station-[a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, ["station-taskboard", "station-dispatch", "station-knowledge", "station-power"]);
  for (const [id, component] of [["station-dispatch", "<DispatchStation"], ["station-taskboard", "<TaskBoardStation"], ["station-knowledge", "<KnowledgeStation"], ["station-power", "<PowerStation"]]) {
    const at = deck.indexOf(`id="${id}"`);
    assert.ok(deck.indexOf(component, at) > at && deck.indexOf(component, at) - at < 80, `${id} wraps ${component}`);
  }
  const fx = read("src/components/bridge/bridge-fx.tsx");
  const sequence = [...fx.slice(fx.indexOf("POWER_UP_SEQUENCE = ["), fx.indexOf("];", fx.indexOf("POWER_UP_SEQUENCE = ["))).matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
  assert.deepEqual(sequence.filter((id) => id.startsWith("station-")), ["station-core", "station-taskboard", "station-dispatch", "station-knowledge", "station-power"]);
  // The KPI chips still name the same station ids.
  const strip = read("src/components/bridge/status-strip.tsx");
  for (const id of ["station-dispatch", "station-taskboard", "station-power"]) assert.ok(strip.includes(`target: "${id}"`), `a chip targets ${id}`);
});

const view = (phase: string, active: boolean): ChatActivityView =>
  ({ phase, label: phase, detail: "", turn: null, acceptedAt: undefined, available: true, active }) as unknown as ChatActivityView;
const dashPeriods = (html: string, cls: string) =>
  [...html.matchAll(new RegExp(`<path[^>]*stroke-dasharray="([^"]+)"[^>]*class="${cls}"`, "g"))].map((m) => m[1].split(" ").reduce((sum, n) => sum + Number(n), 0));

test("the heartbeat's dash pattern repeats exactly as far as one cycle moves it, in every phase that sweeps", () => {
  const css = read("src/app/globals.css");
  const travel = (name: string) => {
    const rule = css.match(new RegExp(`@keyframes ${name} \\{ from \\{ stroke-dashoffset: (-?[\\d.]+); \\} to \\{ stroke-dashoffset: (-?[\\d.]+); \\} \\}`));
    assert.ok(rule, `${name} keyframes found`);
    return Number(rule[1]) - Number(rule[2]);
  };
  const trailTravel = travel("chat-pulse-trail");
  const leadTravel = travel("chat-pulse-lead");
  assert.equal(trailTravel, leadTravel);
  for (const phase of ["idle", "sending", "received", "working", "replying"]) {
    const html = renderToStaticMarkup(createElement(ChatSessionCore, { chat: view(phase, phase !== "idle") }));
    const periods = [...dashPeriods(html, "chat-pulse-trail"), ...dashPeriods(html, "chat-pulse-lead")];
    assert.equal(periods.length, 4, `${phase}: three trail strokes and the leading point`);
    for (const period of periods) assert.equal(period, trailTravel, `${phase}: a ${period}-unit pattern moved ${trailTravel} units a cycle`);
    assert.equal((html.match(/pathLength="100"/g) ?? []).length, 4, `${phase}: every sweeping stroke measures the trace as 100 units`);
  }
});

test("the heartbeat follows the chat phase: faster and taller as the turn progresses, still when it is over", () => {
  const sweep = (phase: string) => Number(renderToStaticMarkup(createElement(ChatSessionCore, { chat: view(phase, true) })).match(/--chat-pulse-ms:(\d+)ms/)?.[1] ?? NaN);
  const rates = ["idle", "received", "working", "replying"].map(sweep);
  assert.ok(rates.every(Number.isFinite), `every live phase sweeps: ${rates.join(", ")}`);
  assert.deepEqual([...rates].sort((a, b) => b - a), rates, "each later phase sweeps at least as fast as the one before");
  assert.ok(rates[0] > rates[3]);
  for (const phase of ["completed", "failed", "delayed"]) {
    const html = renderToStaticMarkup(createElement(ChatSessionCore, { chat: view(phase, false) }));
    assert.equal(html.includes("chat-pulse-sweep"), false, `${phase}: no sweeping trace`);
    assert.ok(html.includes("chat-pulse-base"), `${phase}: the still trace is drawn`);
  }
  // The button keeps its name and state for assistive tech in every phase.
  const html = renderToStaticMarkup(createElement(ChatSessionCore, { chat: view("working", true) }));
  assert.ok(html.includes('aria-label="Inspect Praxis chat: working"') && html.includes('data-phase="working"'));
});

test("everything this task adds to globals.css is one block, and reduced motion turns each new animation off", () => {
  const css = read("src/app/globals.css");
  const start = css.indexOf("/* Tactical as the Ops map's companion");
  assert.ok(start > 0);
  const block = css.slice(start);
  for (const name of [".tactical-map", ".tactical-node", ".dispatch-flight-layer", ".chat-pulse-trail", ".chat-pulse-lead", ".chat-pulse-beat", ".chat-pulse-ring", "@keyframes tactical-arrive", "@keyframes tactical-launch", "@keyframes chat-pulse-trail"]) {
    assert.ok(block.includes(name), `${name} is in the block`);
    assert.equal(css.slice(0, start).includes(name), false, `${name} appears nowhere before the block`);
  }
  const reduced = block.slice(block.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
  for (const name of [".tactical-node[data-entering]", ".tactical-node[data-launching]", ".dispatch-flight-layer", ".chat-pulse-sweep", ".chat-pulse-trail", ".chat-pulse-lead", ".chat-pulse-beat", ".chat-pulse-ring"]) assert.ok(reduced.includes(name), `reduced motion covers ${name}`);
  // The wires' shared keyframe is untouched: it still moves a wire 60 units a cycle.
  assert.ok(css.includes("@keyframes module-flow { to { stroke-dashoffset: -60; } }"));
});

test("every flowing dash on the Ops map and Tactical divides the 60 units the shared keyframe moves it", () => {
  for (const file of ["src/components/bridge/dispatch-map.tsx", "src/components/bridge/taskboard-station.tsx"]) {
    const source = read(file);
    const flowing = source.split("\n").filter((line) => line.includes("module-flow") && line.includes("strokeDasharray"));
    assert.ok(flowing.length > 0, `${file} draws flowing wires`);
    for (const line of flowing) {
      const period = line.match(/strokeDasharray="([\d. ]+)"/)![1].split(" ").reduce((sum, n) => sum + Number(n), 0);
      assert.equal(60 % period, 0, `${file}: dash period ${period} divides 60`);
    }
  }
});
