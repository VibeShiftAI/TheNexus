// Recent routing decisions show the risk score beside complexity and the
// ladder position the pick ran at (the higher of the two, 2026-12-03); a
// decision made before risk was scored reads "not scored", never low.
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { UsageRoutingPanel } from '../usage-routing-panel.tsx';

test('a routing decision shows its complexity, risk and position; an older one shows risk as not scored', async (t) => {
    const now = Date.parse('2026-12-03T14:00:00Z');
    t.mock.method(Date, 'now', () => now);
    const family = {
        today: { events: 0, inputTokens: 0, outputTokens: 0, byModel: {} },
        window: null, rateLimits: [], limit: { coolingDown: false },
    };
    const decision = (extra) => ({
        ts: '2026-12-03T13:00:00.000Z', task_id: null, confidence: 0.7, scorer: 'council', executor: 'claude-code',
        thinking_level: 'xhigh', applied: 1, rationale: null, ...extra,
    });
    t.mock.method(globalThis, 'fetch', async () => Response.json({
        generatedAt: now, families: { claude: family, codex: family },
        recentDecisions: [
            decision({ task_title: 'Fix the billing label', complexity: 1, risk: 4, risk_scorer: 'heuristic', ladder_position: 4, model: 'claude-opus-5-5' }),
            decision({ task_title: 'Older decision', complexity: 3, model: 'claude-opus-5-5', thinking_level: 'high' }),
        ],
    }));
    const node = document.createElement('div');
    const root = createRoot(node);
    try {
        await act(async () => root.render(React.createElement(UsageRoutingPanel)));
        const headers = [...node.querySelectorAll('thead th')].map((th) => th.textContent);
        assert.deepEqual(headers, ['Time', 'Task', 'Cx', 'Risk', 'Pos', 'Executor', 'Model @ thinking', 'Applied']);
        const cells = (title) => [...[...node.querySelectorAll('tbody tr')].find((row) => row.textContent.includes(title)).querySelectorAll('td')].map((td) => td.textContent);
        assert.deepEqual(cells('Fix the billing label').slice(2, 5), ['1', '4*', '4']);
        assert.deepEqual(cells('Older decision').slice(2, 5), ['3', 'not scored', '']);
        assert.match(node.textContent, /Pos is the ladder position the pick ran at: the higher of complexity and risk, except on a retry; blank on a decision made before it was recorded/);
    } finally {
        await act(async () => root.unmount());
    }
});
