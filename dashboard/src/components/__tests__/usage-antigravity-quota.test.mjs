// Usage & Routing: with no Antigravity quota reading the card says why (the
// last `agy usage --json` check failed, answered without a figure, or has not
// run) and what happens next or what to run, instead of "Account quota
// unavailable"; each routing decision names the CLI beside its model.
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { UsageRoutingPanel } from '../usage-routing-panel.tsx';

const NOW = Date.parse('2026-12-10T14:00:00Z');
const family = {
    today: { events: 0, inputTokens: 0, outputTokens: 0, byModel: {} },
    window: null, rateLimits: [], limit: { coolingDown: false },
};
const NO_METER = 'No current provider percentage or used-and-limit figure. No early warning is available.';
const SIGNAL = "Antigravity's AGY_ERROR quota-exhausted message";

async function renderPanel(t, { antigravity, recentDecisions = [] }) {
    t.mock.method(Date, 'now', () => NOW);
    t.mock.method(globalThis, 'fetch', async () => Response.json({
        generatedAt: NOW,
        families: { claude: family, codex: family, ...(antigravity === undefined ? {} : { antigravity }) },
        recentDecisions,
    }));
    const node = document.createElement('div');
    const root = createRoot(node);
    t.after(async () => { await act(async () => root.unmount()); });
    await act(async () => root.render(React.createElement(UsageRoutingPanel)));
    return node;
}

const gap = (node) => node.querySelector('[data-quota-gap]');

test('a failed agy usage check says when it failed, that Praxis retries every 30 seconds, and what to run if it stays', async (t) => {
    const node = await renderPanel(t, {
        antigravity: { rateLimits: [], meterStatus: 'no_meter', probeStatus: 'unavailable', lastAttemptAt: NOW - 60_000, nearestSignal: SIGNAL, meterNote: NO_METER },
    });
    assert.equal(gap(node)?.dataset.quotaGap ?? null, 'unavailable');
    // formatWhen's "Dec 10, 8:59 AM" shape; the hour depends on the machine's time zone.
    assert.match(gap(node).textContent, /^Antigravity quota unavailable: the last agy usage --json check failed \([A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M\)\./);
    assert.match(
        gap(node).textContent,
        /Praxis checks again every 30 seconds; if this stays, run agy usage --json in Terminal on the Mac running Praxis to see the CLI's own answer\. Until a figure arrives, the nearest quota signal is Antigravity's AGY_ERROR quota-exhausted message\.$/,
    );
    assert.doesNotMatch(node.textContent, /Account quota unavailable/);
    assert.doesNotMatch(gap(node).textContent, /No early warning is available/, 'Praxis\'s generic sentence is said once, by the headline');
    // The command reads as one: set as code that does not break across lines, in the headline and in the step.
    const commands = [...gap(node).querySelectorAll('code')];
    assert.deepEqual(commands.map((c) => [c.textContent, c.classList.contains('whitespace-nowrap')]), [['agy usage --json', true], ['agy usage --json', true]]);
    assertTimeKeptWhole(gap(node));
});

// The time of the last check is set in a span that does not wrap, so its hour and its AM or PM stay on one line.
// \s also takes the no-break space some locale data puts before AM or PM.
function assertTimeKeptWhole(note) {
    const headline = note.querySelector('p');
    const time = headline.textContent.match(/\(([A-Z][a-z]{2}\s\d{1,2},\s\d{1,2}:\d{2}\s[AP]M)\)/)?.[1];
    assert.ok(time, `the headline names the time: ${headline.textContent}`);
    const spans = [...headline.querySelectorAll('span')];
    assert.deepEqual(spans.map((s) => [s.textContent, s.classList.contains('whitespace-nowrap')]), [[time, true]]);
}

test('an answer without a figure says there is no early warning and names the nearest signal; a quota refusal note stays visible', async (t) => {
    const refusal = 'The CLI refused Gemini Pro usage (resets 2026-12-10T18:00:00.000Z).';
    const node = await renderPanel(t, {
        antigravity: { rateLimits: [], probeStatus: 'reported', lastAttemptAt: NOW - 30_000, nearestSignal: SIGNAL, meterNote: `${refusal} ${NO_METER}` },
    });
    assert.equal(gap(node)?.dataset.quotaGap ?? null, 'reported');
    assert.match(gap(node).textContent, /^Antigravity quota not measured: agy usage --json answered \([A-Z][a-z]{2} \d{1,2}, .+\) without a current percentage or used-and-limit figure, so there is no early warning\./);
    assert.match(gap(node).textContent, /Praxis checks again every 30 seconds\. Until a figure arrives, the nearest quota signal is Antigravity's AGY_ERROR quota-exhausted message\./);
    assert.ok(gap(node).textContent.endsWith(refusal), 'the refusal and its reset are kept');
    assertTimeKeptWhole(gap(node));
});

test('no check on record, no Antigravity section, and no check status each say what is missing and the next step', async (t) => {
    await t.test('unobserved', async (t) => {
        const node = await renderPanel(t, { antigravity: { rateLimits: [], probeStatus: 'unobserved', lastAttemptAt: null, nearestSignal: SIGNAL, meterNote: NO_METER } });
        assert.equal(
            gap(node).textContent,
            "Antigravity quota not read yet: Praxis has no agy usage --json result on record."
            + "Praxis checks again every 30 seconds while it runs; if nothing shows within a minute, run agy usage --json in Terminal on the Mac running Praxis to see the CLI's own answer."
            + " Until a figure arrives, the nearest quota signal is Antigravity's AGY_ERROR quota-exhausted message.",
        );
    });
    await t.test('no section', async (t) => {
        const node = await renderPanel(t, {});
        assert.equal(gap(node)?.dataset.quotaGap ?? null, 'no-section');
        assert.match(gap(node).textContent, /^Antigravity quota not reported: the usage state Praxis sent has no Antigravity section\.Praxis builds that section from agy usage --json; restart Praxis if it is running a build from before Antigravity quota support\.$/);
    });
    await t.test('no check status', async (t) => {
        const node = await renderPanel(t, { antigravity: { rateLimits: [] } });
        assert.equal(gap(node)?.dataset.quotaGap ?? null, 'no-status');
        assert.match(gap(node).textContent, /^Antigravity quota unavailable: Praxis sent no reading and no check status\.To see whether the CLI reports a quota, run agy usage --json in Terminal/);
    });
});

test('a current reading shows the quota bar and no gap text', async (t) => {
    const node = await renderPanel(t, {
        antigravity: {
            rateLimits: [{ ts: NOW - 10_000, windowMinutes: 300, usedPercent: 40, resetsAt: NOW + 3_600_000, windowLabel: 'Gemini Pro 5h' }],
            probeStatus: 'reported', lastAttemptAt: NOW - 10_000, nearestSignal: SIGNAL,
        },
    });
    assert.equal(gap(node)?.textContent ?? null, null);
    assert.match(node.textContent, /Gemini Pro 5h quota \(plan\)40% used/);
});

test('each routing decision names its CLI beside the model, and says when either was not recorded', async (t) => {
    const decision = (extra) => ({
        ts: '2026-12-10T13:00:00.000Z', task_id: null, confidence: 0.7, scorer: 'council', complexity: 2,
        thinking_level: null, applied: 1, rationale: null, ...extra,
    });
    const node = await renderPanel(t, {
        antigravity: { rateLimits: [], probeStatus: 'unobserved' },
        recentDecisions: [
            decision({ task_title: 'Agy pick', executor: 'antigravity', model: 'Gemini 4 Neon (High)' }),
            decision({ task_title: 'Codex pick', executor: 'codex', model: 'gpt-6-astra', thinking_level: 'high' }),
            decision({ task_title: 'Bare pick', executor: null, model: null }),
        ],
    });
    const headers = [...node.querySelectorAll('thead th')].map((th) => th.textContent);
    const col = headers.indexOf('Executor');
    assert.equal(headers[col + 1], 'Model @ thinking', 'the CLI sits just before the model');
    const cells = (title) => [...[...node.querySelectorAll('tbody tr')].find((row) => row.textContent.includes(title)).querySelectorAll('td')].map((td) => td.textContent);
    assert.deepEqual(cells('Agy pick').slice(col, col + 2), ['Antigravity', 'Gemini 4 Neon (High)']);
    assert.deepEqual(cells('Codex pick').slice(col, col + 2), ['Codex', 'gpt-6-astra @ high']);
    assert.deepEqual(cells('Bare pick').slice(col, col + 2), ['executor not recorded', 'model not recorded']);
});
