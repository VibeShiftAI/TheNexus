// Read-only diagnostic: exercises the reviewed implementation, changes no application state.
import { slotNumbersFrom, createSlotLookup } from '../../../../dashboard/src/lib/slot-stage.ts';
import { SlotStageTag } from '../../../../dashboard/src/components/bridge/slot-stage-tag.tsx';
// React is resolved through the dashboard package (its installed dependency), not by a path into node_modules,
// so this file names nothing outside the committed tree. Run it from dashboard/ once its packages are installed.
import { createRequire } from 'node:module';
const dashboardRequire = createRequire(new URL('../../../../dashboard/package.json', import.meta.url));
const React = dashboardRequire('react');
const { renderToStaticMarkup } = dashboardRequire('react-dom/server');
const { createRoot } = dashboardRequire('react-dom/client');
import { BridgeActivityProvider } from '../../../../dashboard/src/components/bridge/activity-provider.tsx';
import { DispatchFlightDeck } from '../../../../dashboard/src/components/bridge/dispatch-flight-deck.tsx';
import { TaskBoardStation } from '../../../../dashboard/src/components/bridge/taskboard-station.tsx';
import { refreshDispatchState } from '../../../../dashboard/src/hooks/use-dispatch-state.ts';

const source = {
  slotNumbers: { day: '2026-12-04', tasks: { today: 1 } },
  executors: {
    runs: [{ taskId: 'yesterday', status: 'completed', slotDay: '2026-12-03', slotNumber: 9 }],
    cliQueue: [],
  },
};
const numbers = slotNumbersFrom(source, true);
const lookup = createSlotLookup(numbers, {
  prep: [], launching: new Set(), live: [],
  results: [{ taskId: 'yesterday', status: 'completed', at: '2026-12-04T05:00:00.000Z' }],
  lanes: new Map([['yesterday', 'complete'], ['today', 'ready']]),
});
const badge = lookup('yesterday');
console.log(JSON.stringify({
  currentLedger: source.slotNumbers,
  retainedHistoricalRun: source.executors.runs[0],
  expectedYesterdayBadge: null,
  actualYesterdayBadge: badge,
  renderedTag: badge ? renderToStaticMarkup(React.createElement(SlotStageTag, { badge })) : null,
}, null, 2));

// Mount the actual Tactical board, keeping a finished run in the fresh answer,
// as listRuns(Infinity) does after a schedule day changes.
const at = new Date(Date.now() - 30_000).toISOString();
source.executors.runs[0] = {
  ...source.executors.runs[0], executor: 'codex', kind: 'task',
  title: 'Yesterday finished task', phase: 'completed',
  startedAt: at, updatedAt: at, lastActivityAt: at,
};
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url) => new Response(JSON.stringify(
  String(url).includes('dispatch-state') ? source :
  String(url).includes('board-state') ? [{ id: 'fixture', name: 'Review fixture', tasks: [
    { id: 'yesterday', title: 'Yesterday finished task', status: 'done', updated_at: at },
    { id: 'today', title: 'Today task', status: 'todo', updated_at: at },
  ] }] : {}
), { headers: { 'content-type': 'application/json' } });
const container = document.createElement('div');
document.body.append(container);
const root = createRoot(container);
try {
  await React.act(async () => root.render(React.createElement(BridgeActivityProvider, null,
    React.createElement(DispatchFlightDeck, null, React.createElement(TaskBoardStation)))));
  await React.act(async () => { await refreshDispatchState(); });
  await React.act(async () => document.dispatchEvent(new window.Event('visibilitychange')));
  console.log(JSON.stringify({ mountedRecentResults: [...container.querySelectorAll('[data-lane="results"] [data-tactical-node]')].map(row => ({
    text: row.textContent, href: row.querySelector('a')?.getAttribute('href'),
    tag: row.querySelector('.dispatch-run-slot')?.textContent ?? null,
  })) }, null, 2));
} finally {
  await React.act(async () => root.unmount());
  container.remove();
  globalThis.fetch = originalFetch;
}
