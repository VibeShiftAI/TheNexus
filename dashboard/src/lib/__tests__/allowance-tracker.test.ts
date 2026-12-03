import test from "node:test";
import assert from "node:assert/strict";

import { STALE_WINDOW_SHARE, WEEK_MINUTES, buildAllowance, formatPercent, formatSpan, paceLabel, type ReportedMeter } from "../allowance-tracker";

const NOW = Date.parse("2026-12-03T17:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WEEK = WEEK_MINUTES * 60_000;
const weekly = (over: Partial<ReportedMeter>): ReportedMeter => ({ ts: NOW - 20_000, windowMinutes: WEEK_MINUTES, usedPercent: 10, resetsAt: NOW + 3.5 * DAY, ...over });
const one = (meter: ReportedMeter) => buildAllowance({ families: { codex: { rateLimits: [meter] } } }, NOW)[1].windows[0];

test("always one entry each for Claude, Codex and Antigravity, in that order", () => {
  for (const state of [null, {}, { families: {} }, { families: { codex: { rateLimits: [weekly({})] } } }]) {
    assert.deepEqual(buildAllowance(state, NOW).map((p) => [p.id, p.name]), [["claude", "Claude"], ["codex", "Codex"], ["antigravity", "Antigravity"]]);
  }
});

test("pace is the provider's used share against the share of the week elapsed", () => {
  // Half the week left: 50% elapsed.
  const under = one(weekly({ usedPercent: 16 }));
  assert.equal(under.elapsedPercent, 50);
  assert.equal(under.msLeft, 3.5 * DAY);
  assert.deepEqual([under.pace, under.pacePoints, paceLabel(under)], ["under", -34, "34 pts under pace"]);
  const over = one(weekly({ usedPercent: 80 }));
  assert.deepEqual([over.pace, over.pacePoints, paceLabel(over)], ["over", 30, "30 pts over pace"]);
  const on = one(weekly({ usedPercent: 50.4 }));
  assert.deepEqual([on.pace, on.pacePoints, paceLabel(on)], ["on", 0, "on pace"]);
  assert.equal(paceLabel(one(weekly({ usedPercent: 51 }))), "1 pt over pace");
});

test("the provider's percentage is kept as reported, past 100 included", () => {
  const w = one(weekly({ usedPercent: 112.4 }));
  assert.equal(w.usedPercent, 112.4);
  assert.equal(formatPercent(w.usedPercent), "112.4%");
  assert.equal(formatPercent(37.91723847389221), "37.9%");
  assert.equal(formatPercent(2), "2%");
  assert.equal(formatPercent(0), "0%");
});

test("a window with no reported reset time has no elapsed share, no time left and no pace", () => {
  const w = one(weekly({ usedPercent: 0, resetsAt: null }));
  assert.deepEqual([w.resetsAt, w.elapsedPercent, w.msLeft, w.pacePoints, w.pace, w.expired], [null, null, null, null, "unknown", false]);
  assert.equal(paceLabel(w), "pace unknown");
  // The provider did report the 0%: that figure stays.
  assert.equal(w.usedPercent, 0);
});

test("a reading whose reset time has passed describes the previous window", () => {
  const w = one(weekly({ usedPercent: 91, resetsAt: NOW - 60_000 }));
  assert.deepEqual([w.expired, w.elapsedPercent, w.msLeft, w.pace], [true, null, null, "unknown"]);
  // At the reset instant itself the window has rolled.
  assert.equal(one(weekly({ resetsAt: NOW })).expired, true);
  assert.equal(one(weekly({ resetsAt: NOW + 1 })).expired, false);
});

test("a reading is stale once it is older than one percent of the week", () => {
  const edge = WEEK * STALE_WINDOW_SHARE;
  assert.equal(edge, 100.8 * 60_000);
  assert.equal(one(weekly({ ts: NOW - edge })).stale, false);
  assert.equal(one(weekly({ ts: NOW - edge - 1 })).stale, true);
  // A stale reading keeps its figure and its pace; only the flag changes.
  const old = one(weekly({ ts: NOW - 5 * HOUR, usedPercent: 16 }));
  assert.deepEqual([old.stale, old.usedPercent, old.pace], [true, 16, "under"]);
});

test("a provider with no weekly reading is unreported, never a zero", () => {
  const state = { families: {
    // Only a 5-hour window: not a weekly reading.
    codex: { rateLimits: [{ ts: NOW, windowMinutes: 300, usedPercent: 12, resetsAt: NOW + HOUR }] },
    antigravity: { rateLimits: [], lastObservedAt: NOW - 30_000 },
  } };
  const [claude, codex, antigravity] = buildAllowance(state, NOW);
  assert.deepEqual([claude.meter, claude.windows.length], ["unreported", 0]);
  assert.deepEqual([codex.meter, codex.windows.length], ["unreported", 0]);
  assert.deepEqual([antigravity.meter, antigravity.windows.length, antigravity.lastObservedAt], ["unreported", 0, NOW - 30_000]);
  // Usage state itself missing is a different answer from a provider not reporting.
  assert.deepEqual(buildAllowance(null, NOW).map((p) => p.meter), ["unknown", "unknown", "unknown"]);
});

test("a reading without a usable percentage is not a reading", () => {
  const bad = [NaN, -1, undefined as unknown as number].map((usedPercent) => weekly({ usedPercent }));
  const [, codex] = buildAllowance({ families: { codex: { rateLimits: bad } } }, NOW);
  assert.deepEqual([codex.meter, codex.windows.length], ["unreported", 0]);
});

test("every weekly window a provider reports is listed, its main week first, under its own label", () => {
  const state = { families: {
    claude: { rateLimits: [
      weekly({ windowId: "seven_day_fable", windowLabel: "fable weekly", usedPercent: 0 }),
      weekly({ windowId: "seven_day", windowLabel: "weekly", usedPercent: 2 }),
    ] },
    codex: { rateLimits: [weekly({})] },
    antigravity: { rateLimits: [
      weekly({ windowId: "3p-weekly", windowLabel: "Claude and GPT models weekly", resetsAt: null }),
      { ts: NOW, windowId: "3p-5h", windowLabel: "Claude and GPT models 5h", windowMinutes: 300, usedPercent: 0, resetsAt: null },
      weekly({ windowId: "gemini-weekly", windowLabel: "Gemini Models weekly" }),
      { ts: NOW, windowId: "gemini-5h", windowLabel: "Gemini Models 5h", windowMinutes: 300, usedPercent: 17, resetsAt: NOW + HOUR },
    ] },
  } };
  const [claude, codex, antigravity] = buildAllowance(state, NOW);
  assert.deepEqual(claude.windows.map((w) => [w.key, w.label]), [["seven_day", "Weekly"], ["seven_day_fable", "Fable weekly"]]);
  // Codex names no window: it is keyed by its length and labelled plainly.
  assert.deepEqual(codex.windows.map((w) => [w.key, w.label]), [[String(WEEK_MINUTES), "Weekly"]]);
  assert.deepEqual(antigravity.windows.map((w) => [w.key, w.label]), [["gemini-weekly", "Gemini Models weekly"], ["3p-weekly", "Claude and GPT models weekly"]]);
});

test("time left reads as its two largest units", () => {
  assert.equal(formatSpan(6 * DAY + 22 * HOUR + 59 * 60_000), "6d 22h");
  assert.equal(formatSpan(DAY), "1d 0h");
  assert.equal(formatSpan(5 * HOUR + 12 * 60_000 + 59_000), "5h 12m");
  assert.equal(formatSpan(HOUR), "1h 0m");
  assert.equal(formatSpan(42 * 60_000), "42m");
  assert.equal(formatSpan(59_000), "<1m");
});
