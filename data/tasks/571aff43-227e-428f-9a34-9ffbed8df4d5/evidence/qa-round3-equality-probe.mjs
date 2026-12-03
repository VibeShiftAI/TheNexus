// Reviewer-only evidence. Run from dashboard/ with its TypeScript loader.
import { pathToFileURL } from 'node:url';
const { buildAllowance, allowanceTone, paceLabel, WEEK_MINUTES } = await import(
  pathToFileURL(`${process.cwd()}/src/lib/allowance-tracker.ts`).href
);
const now = Date.parse('2026-12-03T17:00:00Z');
const duration = WEEK_MINUTES * 60_000;
let failures = 0;
for (const [used, elapsed] of [[10, 10], [33, 33], [40, 40], [50, 50], [50.4, 50], [99.9, 99.6]]) {
  const resetsAt = now + duration - elapsed * duration / 100;
  const elapsedMs = duration - (resetsAt - now);
  // Cross-multiplied integer quantities independently establish exact equality.
  const usedScaled = used * duration;
  const elapsedScaled = elapsedMs * 100;
  const allowanceLeftScaled = (100 - used) * duration;
  const expected = used >= 100 ? 'red' : usedScaled <= elapsedScaled ? 'brand'
    : usedScaled - elapsedScaled > allowanceLeftScaled ? 'red' : 'yellow';
  const w = buildAllowance({ families: { claude: { rateLimits: [
    { ts: now, windowMinutes: WEEK_MINUTES, usedPercent: used, resetsAt },
  ] } } }, now)[0].windows[0];
  const actual = allowanceTone(w);
  const matches = actual === expected;
  if (!matches) failures++;
  console.log(JSON.stringify({ used, elapsed, resetsAt, elapsedMs, usedScaled, elapsedScaled,
    exactEquality: Number.isSafeInteger(usedScaled) && Number.isSafeInteger(elapsedScaled) && usedScaled === elapsedScaled,
    computedElapsedPercent: w.elapsedPercent, actual, expected, paceLabel: paceLabel(w), matches }));
}
console.log(JSON.stringify({ failures }));
process.exitCode = failures ? 1 : 0;
