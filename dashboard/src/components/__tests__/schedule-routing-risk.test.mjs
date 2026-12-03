// The day approval card shows the router's risk score beside each slot's
// complexity (Robert, 2026-12-03: "include both the complexity and risk
// scores"), the ladder position when risk raised it (the router runs the
// higher of the two), and "risk not scored" on a slot routed before risk was
// scored, never a low risk.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { ScheduleHitlCard } from '../schedule-hitl-card.tsx';

const routing = (extra) => ({ executor: 'claude-code', thinkingLevel: 'medium', scorer: 'council', rationale: [], recommendedAt: '2026-12-03T11:00:00.000Z', ...extra });
const slot = (n, extra) => ({
    slotNumber: n, nexusTaskId: `task-${n}`, title: `Task ${n}`, workspace: '/Volumes/Projects/Example',
    estimatedMinutes: 30, startTime: '2026-12-03T14:00:00.000Z', executor: 'claude-code', ...extra,
});
const request = {
    id: 'day-2026-12-03',
    metadata: {
        kind: 'day-schedule', date: '2026-12-03', nightlySummary: null,
        slots: [
            slot(1, { complexity: 1, routing: routing({ model: 'claude-opus-5-5', thinkingLevel: 'xhigh', complexity: 1, risk: 4, riskScorer: 'heuristic', position: 4 }) }),
            slot(2, { complexity: 1, routing: routing({ model: 'claude-haiku-5-5', complexity: 1, risk: 1, riskScorer: 'heuristic', position: 1 }) }),
            slot(3, { complexity: 3, routing: routing({ model: 'claude-opus-5-5', thinkingLevel: 'high', complexity: 3 }) }),
        ],
    },
};

test('each slot shows the routing risk beside its complexity, the position risk raised it to, and "risk not scored" for an older slot', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'offline in this test' }, { status: 503 }));
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    t.after(() => { act(() => root.unmount()); container.remove(); });
    await act(async () => root.render(createElement(ScheduleHitlCard, { request, resolving: false, onResolve: async () => {} })));

    const rows = [...container.querySelectorAll('tbody tr')].filter((row) => /Task \d/.test(row.textContent));
    const difficulty = (n) => rows.find((row) => row.textContent.includes(`Task ${n}`)).textContent;
    assert.match(difficulty(1), /🧩 1\/5\s*risk 4\/5\s*runs at position 4/);
    assert.match(difficulty(2), /🧩 1\/5\s*risk 1\/5/);
    assert.doesNotMatch(difficulty(2), /runs at position/);
    assert.match(difficulty(3), /🧩 3\/5\s*risk not scored/);
    const badge = container.querySelector('[title^="Routing risk 4/5"]');
    assert.equal(badge.getAttribute('title'), 'Routing risk 4/5 (heuristic). Runs at position 4. The router runs the higher of complexity and risk, except on a retry.');
});
