import test from 'node:test';
import assert from 'node:assert/strict';
import { describeLocalActivity, type LocalActivityRun } from '../local-model';
import { deriveLocalRows, localRowsNeedProgress, type LocalActivityQueue, type LocalStudioState, type OvernightProgress } from '../local-activity';
import { deriveCurrentFocus } from '../current-focus';

const now = Date.parse('2026-11-25T04:16:00Z');
const lm = { reachable: true, models: [
  { id: 'embed', type: 'embeddings', state: 'loaded' },
  { id: 'gemma', type: 'llm', state: 'loaded' },
], lastActivityAt: new Date(now).toISOString() };
const item = { id: 'local', type: 'ingest_item', name: 'Knowledge ingestion',
  sourceTitle: 'An article', executionLane: 'local', startedAt: new Date(now - 24_000).toISOString(), localCallInFlight: true };
const run: LocalActivityRun = { id: 'ingest:overnight', type: item.type, name: item.name,
  finished: 90, total: 396, running: 2, queued: 305, allowedNow: true, waitReason: null,
  items: [item, { ...item, id: 'cli', executionLane: 'spillover', sourceTitle: null }] };
const worker = { paused: false };

test('a named run shows progress and attributes concurrent items to their own lanes', () => {
  const view = describeLocalActivity({ worker, runs: [run] }, lm, now);
  assert.match(view.summary, /Knowledge ingestion.*90 of 396 finished/);
  assert.equal(view.busy, true);
  assert.match(view.runs[0].items[0].description, /An article.*gemma.*24s/);
  assert.match(view.runs[0].items[1].description, /title not reported.*CLI spillover.*24s/i);
  assert.doesNotMatch(view.runs[0].items[1].description, /gemma/i);
  assert.match(view.runs[0].counts, /2 running.*1 local.*1 CLI spillover.*305 queued/);
});

test('a spillover item alone does not light up the local model', () => {
  const spill = { ...run, items: [run.items[1]], running: 1 };
  const view = describeLocalActivity({ worker, runs: [spill] }, lm, now);
  assert.equal(view.busy, false);
  assert.match(view.summary, /CLI spillover/);
  assert.equal(view.direct, null);
});

test('between items only an affirmative producer decision marks work in progress', () => {
  const gap = { ...run, items: [], running: 0 };
  const describe = (r: LocalActivityRun, w = worker) => describeLocalActivity({ worker: w, runs: [r] }, lm, now);
  assert.match(describe(gap).summary, /Knowledge ingestion.*90 of 396 finished.*between items/i);
  assert.equal(describe(gap).runs[0].status, 'draining');
  assert.equal(describe(gap).direct, null);
  const closed = describe({ ...gap, allowedNow: false, waitReason: 'overnight window closed' });
  assert.equal(closed.runs[0].status, 'waiting');
  assert.match(closed.summary, /waiting.*overnight window closed/i);
  assert.equal(closed.busy, false);
  const paused = describeLocalActivity({ worker: { paused: true, pauseReason: 'memory pressure' }, runs: [gap] }, undefined, now);
  assert.match(paused.summary, /paused.*memory pressure/i);
  assert.equal(paused.busy, false);
});

test('shared model residency is ambiguous and a daytime local worker may be rerouted', () => {
  const queuedRun = { ...run, running: 1, items: [item] };
  const queue = { worker, runs: [queuedRun] };
  const ambiguous = { ...lm, models: [...lm.models, { id: 'second chat model', state: 'loaded', type: 'llm' }] };
  assert.match(describeLocalActivity(queue, ambiguous, now).runs[0].items[0].description, /name not reported/);
  const nonlocalCall = { ...queuedRun, items: [{ ...item, localCallInFlight: false }] };
  assert.match(describeLocalActivity({ worker, runs: [nonlocalCall] }, lm, now).runs[0].items[0].description,
    /gemma resident.*serving model unconfirmed/i);
  const day = describeLocalActivity({ ...queue, runs: [nonlocalCall], localWindowOpen: false }, lm, now);
  assert.equal(day.busy, false);
  assert.match(day.runs[0].items[0].description, /serving model unconfirmed/i);
});

test('legacy jobs group by identity with explicit unknown progress, titles, eligibility and lane', () => {
  const jobs = ['running', 'queued', 'queued'].map((status, i) => ({
    id: String(i), type: 'future_work_item', status, payload: { run_id: 'r' },
  }));
  const view = describeLocalActivity({ worker, jobs }, undefined, now);
  assert.equal(view.runs.length, 1);
  assert.match(view.summary, /Future work item.*total not reported/i);
  assert.match(view.runs[0].items[0].description, /title not reported.*lane not reported.*start time not reported/i);
  assert.equal(view.busy, false);
  const gap = describeLocalActivity({ worker, jobs: jobs.slice(1) }, undefined, now);
  assert.match(gap.summary, /eligibility not reported/i);
  assert.equal(gap.busy, false);
  assert.match(describeLocalActivity(undefined, lm, now).summary, /queue unavailable/i);
});

test('direct traffic carries only the callers actually reported', () => {
  assert.match(describeLocalActivity({ worker, runs: [], directCallers: ['gateway.reader'] }, lm, now).summary, /direct traffic.*gateway.reader/i);
  const live = { ...lm, instances: [{ id: 'gemma', type: 'llm', status: 'generating', queued: 0 }] };
  assert.match(describeLocalActivity({ worker, runs: [] }, live, now).summary, /direct traffic, caller not reported/i);
  assert.match(describeLocalActivity({ worker, runs: [], directCallsInFlight: 1 }, lm, now).summary, /direct traffic, caller not reported/i);
  assert.equal(describeLocalActivity({ worker, runs: [] }, lm, now).direct, null, 'the last request can belong to a finished job');
});

test('pausing between claims leaves an already running item visible', () => {
  const view = describeLocalActivity({ worker: { paused: true, pauseReason: 'Operator hold' }, runs: [run] }, lm, now);
  assert.equal(view.runs[0].status, 'running');
  assert.match(view.summary, /current work continues.*worker paused.*Operator hold/i);
});

test('only a started batch with the next claim drains between items', () => {
  const gap = { ...run, running: 0, items: [] };
  const first = { ...gap, id: 'first', started: false, finished: 0 };
  const queue = { worker, nextLocalRunId: gap.id, runs: [first, gap] };
  const view = describeLocalActivity(queue);
  assert.equal(view.runs[0].status, 'waiting');
  assert.equal(view.runs[1].status, 'draining');
  assert.equal(describeLocalActivity({ ...queue, nextLocalRunId: first.id }).runs[1].status, 'waiting');
});

test('an independent job eligible for its first claim waits for the worker', () => {
  const standalone = { ...run, id: 'job:single', runId: null, running: 0, items: [], queued: 1, finished: null, total: null };
  const view = describeLocalActivity({ worker, runs: [standalone] }, undefined, now);
  assert.equal(view.busy, false);
  assert.match(view.summary, /Waiting for worker/);
});

test('current focus keeps distinct runs and retains full counts even when dispatch jobs are sampled', () => {
  const other = { ...run, id: 'ingest:other', allowedNow: false, waitReason: 'outside window', items: [], running: 0 };
  const view = deriveCurrentFocus({ projects: [], state: { localLlm: { worker, runs: [run, other], jobs: [] }, lmStudio: lm }, now });
  const rows = view.groups.find(g => g.name === 'Background activity')!.items;
  assert.equal(rows.length, 2);
  assert.equal(new Set(rows.map(row => row.id)).size, 2);
  assert.ok(rows.every(row => row.title === 'Knowledge ingestion'));
  assert.match(rows[0].action!, /2 running.*305 queued/);
  assert.equal(rows[1].status, 'queued');
});

test('current focus stops advancing the last observed item when the queue feed fails', () => {
  const view = deriveCurrentFocus({ projects: [], state: { localLlm: { worker, runs: [run] } },
    now: now + 300_000, feed: { available: false, snapshotAt: new Date(now).toISOString() } });
  const row = view.groups[0].items[0];
  assert.equal(view.running, 0);
  assert.equal(row.stage, 'Queue signal delayed');
  assert.match(row.action!, /24s elapsed/);
});

// Task 2ef98fde (2026-12-12): the rows under the Local node in the dispatch graph.
const rowsOf = (queue: LocalActivityQueue, studio: LocalStudioState = lm, progress?: OvernightProgress) =>
  deriveLocalRows(queue, studio, describeLocalActivity(queue, studio, now), now, progress);
const only = (over: object, rest: object = {}): LocalActivityRun => ({ ...run, runId: 'tonight', running: 1, items: [{ ...item, ...over }], ...rest });

test('local rows name the job, source, step, serving model and elapsed time, and leave CLI spillover out', () => {
  const progress = { runId: 'tonight', steps: new Map([['local', 'Triage']]), evidenceTitles: [] };
  const rows = rowsOf({ worker, runs: [{ ...run, runId: 'tonight' }] }, lm, progress);
  assert.deepEqual(rows.map(({ detail, ...row }) => row), [{ key: 'job:local', name: 'Overnight ingestion', source: 'An article',
    step: 'Triage', live: true, model: 'gemma', status: null, workerPaused: false, elapsedMs: 24_000 }]);
  assert.match(rows[0].detail.join(' '), /An article.*Step: Triage.*model gemma.*90 of 396 finished/);
  // Without the overnight projection the job keeps the name Praxis gave it, and no step is guessed.
  const plain = rowsOf({ worker, runs: [run] })[0];
  assert.deepEqual([plain.name, plain.step], ['Knowledge ingestion', null]);
});

test('a job with no local call in flight is not shown as local inference', () => {
  const [still] = rowsOf({ worker, runs: [only({ localCallInFlight: false })] });
  assert.deepEqual([still.live, still.model, still.status], [false, null, 'no local call now']);
  const [unreported] = rowsOf({ worker, runs: [only({ localCallInFlight: undefined, startedAt: null, sourceTitle: null })] });
  assert.deepEqual([unreported.live, unreported.model, unreported.status, unreported.elapsedMs, unreported.source],
    [false, null, 'local call not reported', null, null]);
  assert.match(unreported.detail.join(' '), /Source title not reported.*Start time not reported/);
  // Outside the window the worker's calls route elsewhere; an observed call still counts.
  assert.deepEqual(rowsOf({ worker, localWindowOpen: false, runs: [only({ localCallInFlight: false })] }), []);
  assert.equal(rowsOf({ worker, localWindowOpen: false, runs: [only({})] })[0].live, true);
});

test('queued, waiting, paused, unavailable and lane-less work makes no row; a pause during an item is said on it', () => {
  const queued = { ...run, running: 0, items: [], allowedNow: false, waitReason: 'outside window' };
  assert.deepEqual(rowsOf({ worker, runs: [queued] }), []);
  assert.deepEqual(rowsOf({ worker: { paused: true }, runs: [{ ...queued, allowedNow: true }] }), []);
  assert.deepEqual(rowsOf({ available: false, worker, runs: [run], directCallers: ['gateway.reader'] }), []);
  assert.deepEqual(rowsOf({ worker, jobs: [{ id: 'old', type: 'custom_job', status: 'running' }] }), []);
  const [held] = rowsOf({ worker: { paused: true, pauseReason: 'Operator hold' }, runs: [only({})] });
  assert.equal(held.workerPaused, true);
  assert.match(held.detail.join(' '), /finishing this item.*Operator hold/);
});

test('a started batch between items keeps one still row with its progress', () => {
  const [gap, ...rest] = rowsOf({ worker, runs: [{ ...run, running: 0, items: [] }] });
  assert.equal(rest.length, 0);
  assert.deepEqual([gap.live, gap.status, gap.source, gap.model], [false, 'between items', '90 of 396 finished', null]);
});

test('direct calls get one row per caller and never more named rows than calls', () => {
  const direct = (over: LocalActivityQueue, progress?: OvernightProgress) => rowsOf({ worker, runs: [], ...over }, lm, progress)
    .map(row => [row.name, row.source, row.model]);
  assert.deepEqual(direct({ directCallers: ['gateway.reader'], directCallsInFlight: 1 }), [['Gateway reader', null, 'gemma']]);
  assert.deepEqual(direct({ directCallers: ['a.b', 'c.d'], directCallsInFlight: 1 }), [['Direct call', 'A b, C d', 'gemma']]);
  assert.deepEqual(direct({ directCallers: ['a.b'], directCallsInFlight: 3 }),
    [['A b', null, 'gemma'], ['Direct call', '2 more calls, caller not told apart', 'gemma']]);
  assert.deepEqual(direct({ directCallers: [], directCallsInFlight: 2 }), [['Direct call', '2 calls, callers not reported', 'gemma']]);
  assert.deepEqual(direct({ directCallers: ['ingestion.evidence'], directCallsInFlight: 1 }, { runId: 'tonight', steps: new Map(), evidenceTitles: ['Paper A'] }),
    [['Ingestion evidence', 'Paper A', 'gemma']]);
  const both = rowsOf({ worker, runs: [only({})], directCallers: ['gateway.reader'], directCallsInFlight: 1 });
  assert.deepEqual(both.map(row => row.key), ['job:local', 'direct:gateway.reader']);
});

test('untracked traffic names the one generating instance; residency alone makes no row', () => {
  const instances = [{ id: 'embed', type: 'embeddings', status: 'generating', queued: 0 }, { id: 'gemma', type: 'llm', status: 'idle', queued: 0 }];
  assert.deepEqual(rowsOf({ worker, runs: [] }, { ...lm, instances }).map(row => [row.name, row.model]), [['Direct call', 'embed']]);
  assert.deepEqual(rowsOf({ worker, runs: [] }), []);
  assert.deepEqual(rowsOf({ worker, runs: [] }, { ...lm, reachable: false, instances }), []);
});

test('the overnight projection is wanted only while a row on screen can use it', () => {
  const wanted = (queue: LocalActivityQueue) => localRowsNeedProgress(queue, rowsOf(queue));
  const queue = { overnightProgressAvailable: true, worker, runs: [only({})] };
  assert.equal(wanted(queue), true);
  assert.equal(wanted({ ...queue, overnightProgressAvailable: undefined }), false, 'an older Praxis has no such route');
  assert.equal(wanted({ ...queue, localWindowOpen: false, runs: [only({ localCallInFlight: false })] }), false);
  assert.equal(wanted({ ...queue, runs: [only({}, { type: 'nightly_synthesis' })] }), false);
  assert.equal(wanted({ ...queue, runs: [], directCallers: ['ingestion.evidence'] }), true);
  assert.equal(wanted({ ...queue, runs: [] }), false);
});
