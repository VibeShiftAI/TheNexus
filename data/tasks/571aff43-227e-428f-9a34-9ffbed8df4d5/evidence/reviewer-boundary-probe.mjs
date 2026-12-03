// Read-only QA probe: exercise the shipped model, without changing application code.
import { pathToFileURL } from 'node:url';
const { buildAllowance, allowanceTone, WEEK_MINUTES, formatPercent } = await import(
  pathToFileURL(`${process.cwd()}/src/lib/allowance-tracker.ts`).href
);
const now = Date.parse('2026-12-03T17:00:00Z');
for (const [used, elapsed] of [[50.4, 50], [99.9, 99.6], [50, 50], [75, 50], [75.1, 50], [100, 50]]) {
  const meter = { ts: now, windowMinutes: WEEK_MINUTES, usedPercent: used, resetsAt: now + (100 - elapsed) / 100 * WEEK_MINUTES * 60000 };
  const window = buildAllowance({ families: { claude: { rateLimits: [meter] } } }, now)[0].windows[0];
  const expected = used >= 100 ? 'red' : used <= elapsed ? 'brand' : used - elapsed > 100 - used ? 'red' : 'yellow';
  console.log(JSON.stringify({ used: formatPercent(used), weekGone: formatPercent(window.elapsedPercent), pace: window.pace, actual: allowanceTone(window), expected, matchesCriterion8: allowanceTone(window) === expected }));
}
