import test from "node:test";
import assert from "node:assert/strict";

import fs from "node:fs";
import path from "node:path";

import { MUTED_COLOR, STALE_WINDOW_SHARE, WARNING_COLORS, WEEK_MINUTES, allowanceTone, buildAllowance, formatPercent, formatSpan, overrunShare, paceLabel, roundPercent, type ReportedMeter } from "../allowance-tracker";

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
  const on = one(weekly({ usedPercent: 50 }));
  assert.deepEqual([on.pace, on.pacePoints, paceLabel(on)], ["on", 0, "on pace"]);
  // Less than half a point behind rounds to no points and reads on pace.
  const justUnder = one(weekly({ usedPercent: 49.6 }));
  assert.deepEqual([justUnder.pace, Math.abs(justUnder.pacePoints as number), paceLabel(justUnder)], ["on", 0, "on pace"]);
  // Any margin ahead is over pace, and the label says so even when it rounds to no points.
  const justOver = one(weekly({ usedPercent: 50.4 }));
  assert.deepEqual([justOver.pace, justOver.pacePoints, paceLabel(justOver)], ["over", 0, "<1 pt over pace"]);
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

test("a percentage is given to one decimal place at most", () => {
  assert.equal(roundPercent(37.91723847389221), 37.9);
  assert.equal(roundPercent(0.04), 0);
  assert.equal(roundPercent(99.96), 100);
  for (const value of [0, 2, 16, 37.91723847389221, 50.05, 91.25, 99.949, 112.4, 100 / 3]) {
    assert.match(formatPercent(value), /^\d+(\.\d)?%$/, String(value));
  }
});

test("exactly matching the elapsed share keeps the brand colour and reads on pace", () => {
  // A week has 6,048,000 ms per percentage point. Use exact clock offsets.
  for (const [elapsedMs, usedPercent] of [[60_480_000, 10], [199_584_000, 33], [301_795_200, 49.9]]) {
    const resetsAt = NOW + WEEK - elapsedMs;
    const atPace = one(weekly({ usedPercent, resetsAt }));
    assert.equal(allowanceTone(atPace), "brand");
    assert.equal(paceLabel(atPace), "on pace");

    // With one more millisecond left, the same usage is genuinely ahead.
    const ahead = one(weekly({ usedPercent, resetsAt: resetsAt + 1 }));
    assert.equal(allowanceTone(ahead), "yellow");
    assert.equal(paceLabel(ahead), "<1 pt over pace");
  }
});

test("at or under pace a window is in its provider's brand colour; over pace it is yellow, then red", () => {
  const tone = (over: Partial<ReportedMeter>) => allowanceTone(one(weekly(over)));
  // Half the week gone (the pace line is at 50%).
  assert.equal(tone({ usedPercent: 0 }), "brand");
  assert.equal(tone({ usedPercent: 16 }), "brand");
  assert.equal(tone({ usedPercent: 50 }), "brand", "exactly on pace");
  assert.equal(tone({ usedPercent: 49.6 }), "brand");
  // Over pace by a fraction of a point is already a warning: the comparison is on the unrounded shares.
  assert.equal(tone({ usedPercent: 50.4 }), "yellow");
  assert.equal(tone({ usedPercent: 50.01 }), "yellow");
  // Over pace: yellow while the lead over pace is no more than the allowance left.
  assert.equal(tone({ usedPercent: 51 }), "yellow");
  assert.equal(tone({ usedPercent: 60 }), "yellow");
  // 75% used: 25 points over pace, 25 left. Not yet more than what is left.
  assert.equal(tone({ usedPercent: 75 }), "yellow");
  assert.equal(tone({ usedPercent: 75.1 }), "red");
  assert.equal(tone({ usedPercent: 80 }), "red");
  // Spent is red, at any point of the week.
  assert.equal(tone({ usedPercent: 100 }), "red");
  assert.equal(tone({ usedPercent: 112.4 }), "red");
  assert.equal(tone({ usedPercent: 100, resetsAt: NOW + 1 }), "red", "spent as the week ends");
  // The turn to red moves with the week: it is the midpoint between the pace line and the end stop.
  const early = { resetsAt: NOW + 0.9 * WEEK };
  assert.equal(tone({ usedPercent: 55, ...early }), "yellow");
  assert.equal(tone({ usedPercent: 55.1, ...early }), "red");
  const late = { resetsAt: NOW + 0.1 * WEEK };
  assert.equal(tone({ usedPercent: 94, ...late }), "yellow");
  assert.equal(tone({ usedPercent: 96, ...late }), "red");
  // Fractional overruns near the end of the week: 99.6% of it gone, so the turn to red is at 99.8% used.
  const nearEnd = { resetsAt: NOW + 0.004 * WEEK };
  assert.equal(tone({ usedPercent: 99.5, ...nearEnd }), "brand");
  assert.equal(tone({ usedPercent: 99.7, ...nearEnd }), "yellow");
  assert.equal(tone({ usedPercent: 99.9, ...nearEnd }), "red");
  assert.equal(paceLabel(one(weekly({ usedPercent: 99.9, ...nearEnd }))), "<1 pt over pace");
});

test("the overrun is the share taken of the room left at the pace line: nothing on pace, all of it when spent", () => {
  const share = (over: Partial<ReportedMeter>) => overrunShare(one(weekly(over)));
  assert.equal(share({ usedPercent: 16 }), 0);
  assert.equal(share({ usedPercent: 50 }), 0);
  assert.equal(share({ usedPercent: 60 }), 0.2);
  assert.equal(share({ usedPercent: 75 }), 0.5);
  assert.equal(share({ usedPercent: 100 }), 1);
  assert.equal(share({ usedPercent: 112.4 }), 1);
  assert.equal(share({ usedPercent: 40, resetsAt: null }), null);
  assert.equal(share({ usedPercent: 91, resetsAt: NOW - 60_000 }), null);
  // Red is exactly the overrun passing one half, for any week share and any use short of spent. (Quarter points, so
  // no sample sits on the turn itself, where the two ways of writing the rule could round apart.)
  for (const elapsed of [0, 10, 33, 50, 90, 99]) {
    for (let used = 0.25; used < 100; used += 0.5) {
      const w = one(weekly({ usedPercent: used, resetsAt: NOW + (1 - elapsed / 100) * WEEK }));
      const wanted = used <= (w.elapsedPercent as number) ? "brand" : (overrunShare(w) as number) > 1 / 2 ? "red" : "yellow";
      assert.equal(allowanceTone(w), wanted, `${used}% used, ${elapsed}% of week`);
    }
  }
});

test("a stale reading, a window with no reset time and a window that has reset are muted, never a warning colour", () => {
  const tone = (over: Partial<ReportedMeter>) => allowanceTone(one(weekly(over)));
  for (const usedPercent of [0, 16, 60, 80, 100, 112.4]) {
    assert.equal(tone({ usedPercent, ts: NOW - 5 * HOUR }), "muted", `stale at ${usedPercent}%`);
    assert.equal(tone({ usedPercent, resetsAt: null }), "muted", `no reset time at ${usedPercent}%`);
    assert.equal(tone({ usedPercent, resetsAt: NOW - 60_000 }), "muted", `reset passed at ${usedPercent}%`);
  }
});

test("each provider carries its brand colour, from its mark in public/brand, and no warning colour is one of them", () => {
  const brand = Object.fromEntries(buildAllowance(null, NOW).map((p) => [p.id, p.brand]));
  const fills = (file: string) => [...fs.readFileSync(path.join(process.cwd(), "public/brand", file), "utf8").matchAll(/fill="(#[0-9a-fA-F]{6})"/g)].map((m) => m[1].toUpperCase());
  assert.deepEqual(fills("claude-color.svg"), [brand.claude], "Claude's is the one fill of its mark");
  assert.ok(fills("antigravity-color.svg").includes(brand.antigravity), "Antigravity's is one of the fills of its mark");
  // codex.svg has no colour of its own; the dashboard gives the mark this one.
  assert.deepEqual(fills("codex.svg"), []);
  const css = fs.readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");
  assert.match(css, new RegExp(`\\.allowance-logo \\.dispatch-logo-mask \\{ color: ${brand.codex}; \\}`, "i"));
  const taken = [...Object.values(brand), MUTED_COLOR].map((c) => c.toUpperCase());
  assert.equal(new Set(taken).size, taken.length);
  for (const warning of Object.values(WARNING_COLORS)) assert.ok(!taken.includes(warning.toUpperCase()), warning);
  // The pace colours this replaces (green under pace, cyan on pace) are gone from the tracker's styles.
  const block = css.slice(css.indexOf("Weekly allowance tracker"), css.indexOf("On a phone, put the stat tiles"));
  assert.ok(block.length > 0);
  assert.doesNotMatch(block, /#34d399|#22d3ee|--allowance-fill/i);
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
