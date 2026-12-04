// The Model Status board on Model Control names ladder positions the way the
// ladder card beside it does (one per complexity level since 2026-12-03), not
// "tiers", and names the scorer as the complexity and risk scorer: it scores
// both, and the router runs the higher of the two.
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { ModelStatusPanel } from '../model-status-panel.tsx';

const row = (model, family, tiers, extra = {}) => ({
    model, family, executor: family === 'claude' ? 'claude-code' : 'codex', tiers, state: 'ready', reason: null,
    releasesAt: null, lastHitAt: null, releaseTarget: null, releaseIsFamilyWide: false, isScorer: false,
    todayEvents: 0, todayTokens: 0, ...extra,
});
const fam = (family) => ({
    family, executor: family === 'claude' ? 'claude-code' : 'codex', available: true, reason: null, suspendedUntil: null,
    allModelsCooling: false, usedPercent: null, windowMinutes: null, quotaResetsAt: null, releaseTarget: family,
});
const rung = (tier, model, thinkingLevel, nominal, extra = {}) => ({
    tier, executor: model.startsWith('claude') ? 'claude-code' : 'codex', model, thinkingLevel, nominal,
    substituted: false, dispatchable: true, ...extra,
});
const BOARD = {
    generatedAt: '2026-12-03T14:00:00.000Z',
    models: [
        row('claude-opus-5-5', 'claude', [3, 4, 5], { isScorer: true }),
        row('claude-sonnet-5-5', 'claude', [2]),
        row('claude-haiku-5-5', 'claude', [1]),
    ],
    families: [fam('claude'), fam('codex')],
    ladder: [
        rung(1, 'claude-haiku-5-5', 'medium', { claude: 'claude-haiku-5-5', codex: 'gpt-6-luna' }),
        rung(2, 'claude-sonnet-5-5', 'medium', { claude: 'claude-sonnet-5-5', codex: 'gpt-6.1-terra' }, { dispatchable: false }),
        rung(3, 'claude-opus-5-5', 'high', { claude: 'claude-opus-5-5', codex: 'gpt-6.2-astra' }),
        rung(4, 'claude-opus-5-5', 'xhigh', { claude: 'claude-opus-5-5', codex: 'gpt-6.2-astra' }),
        rung(5, 'claude-opus-5-5', 'max', { claude: 'claude-opus-5-5', codex: 'gpt-6.2-astra' }),
    ],
    scorer: { model: 'claude-opus-5-5', mode: 'cli', reachable: true },
    anySuspended: false,
};

test('the Model Status board names ladder positions and the complexity and risk scorer', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => Response.json(BOARD));
    const node = document.createElement('div');
    const root = createRoot(node);
    try {
        await act(async () => root.render(React.createElement(ModelStatusPanel)));
        const modelRow = (model) => [...node.querySelectorAll('span.font-medium')].find((s) => s.textContent === model).parentElement.textContent;
        assert.match(modelRow('claude-opus-5-5'), /position 3\/4\/5/);
        assert.match(modelRow('claude-opus-5-5'), /complexity and risk scorer/);
        assert.match(modelRow('claude-haiku-5-5'), /position 1/);
        assert.match(node.textContent, /position 2 cannot dispatch/);
        assert.match(node.textContent, /Complexity and risk scorer: claude-opus-5-5/);
        assert.equal(node.querySelector('svg[role="img"]').getAttribute('aria-label'), 'Dispatch ladder: what each ladder position will actually run on right now');
        assert.doesNotMatch(node.textContent, /\btiers?\b/i);
    } finally {
        await act(async () => root.unmount());
    }
});

// A position whose "auto" fallback found no model of its first choice's class
// on the other CLI has an empty slot (null): the ladder names it "none" and
// never shows a heavier model there.
test('an empty ladder slot reads "none", not a model of another class', async (t) => {
    const ladder = BOARD.ladder.map((r) => r.tier === 1 ? rung(1, 'claude-haiku-5-5', 'medium', { claude: 'claude-haiku-5-5', codex: null }) : r);
    t.mock.method(globalThis, 'fetch', async () => Response.json({ ...BOARD, ladder }));
    const node = document.createElement('div');
    const root = createRoot(node);
    try {
        await act(async () => root.render(React.createElement(ModelStatusPanel)));
        const svgText = [...node.querySelectorAll('svg[role="img"] text')].map((el) => el.textContent);
        assert.ok(svgText.includes('haiku-5-5 / none'), svgText.join(' | '));
        assert.ok(svgText.includes('sonnet-5-5 / 6.1-terra'), svgText.join(' | '));
    } finally {
        await act(async () => root.unmount());
    }
});
