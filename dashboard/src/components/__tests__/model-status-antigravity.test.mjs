// Model Status shows Antigravity once a ladder position names one of its
// models (Praxis since 2026-12-10): the rung says "agy" in words and in its
// own colour (agy runs Claude models too), the ladder's description names the
// CLI per position, and an Antigravity card carries the agy circuit with its
// Release, each model's provider quota hold with when it lifts, and a quota
// reading that is missing.
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { ModelStatusPanel } from '../model-status-panel.tsx';
import { heldModelCount, ladderDescription, nominalText, shortModel } from '../../lib/model-status.ts';

const row = (model, family, tiers, extra = {}) => ({
    model, family, executor: family === 'claude' ? 'claude-code' : 'codex', tiers, state: 'ready', reason: null,
    releasesAt: null, lastHitAt: null, releaseTarget: null, releaseIsFamilyWide: false, isScorer: false,
    todayEvents: 0, todayTokens: 0, ...extra,
});
const fam = (family) => ({
    family, executor: family === 'claude' ? 'claude-code' : 'codex', available: true, reason: null, suspendedUntil: null,
    allModelsCooling: false, usedPercent: null, windowMinutes: null, quotaResetsAt: null, releaseTarget: family,
});
const rung = (tier, executor, model, thinkingLevel, nominal, extra = {}) => ({
    tier, executor, model, thinkingLevel, nominal, substituted: false, dispatchable: true, ...extra,
});
const agyModel = (model, label, tiers, extra = {}) => ({
    model, label, tiers, quotaHeld: false, reason: null, resumesAt: null, quotaNote: null, ...extra,
});
const agyStatus = (models, extra = {}) => ({
    executor: 'antigravity', available: true, reason: null, suspendedUntil: null, releaseTarget: 'antigravity',
    quotaRereadSeconds: 30, models, ...extra,
});

const TWO_CLI_LADDER = [
    rung(1, 'claude-code', 'claude-haiku-5-5', 'medium', { claude: 'claude-haiku-5-5', codex: 'gpt-6-luna' }),
    rung(2, 'claude-code', 'claude-sonnet-5-5', 'medium', { claude: 'claude-sonnet-5-5', codex: 'gpt-6.1-terra' }),
    rung(3, 'claude-code', 'claude-opus-5-5', 'high', { claude: 'claude-opus-5-5', codex: 'gpt-6-astra' }),
];
const AGY_LADDER = [
    ...TWO_CLI_LADDER,
    // Position 4: Gemini 4 Neon first, gpt-6-astra as the named fallback.
    rung(4, 'antigravity', 'gemini-4-neon', 'high', { claude: null, codex: 'gpt-6-astra', antigravity: 'gemini-4-neon' }),
    // Position 5: Claude Opus through agy, Automatic behind it.
    rung(5, 'antigravity', 'claude-opus-5-5', 'high', { claude: null, codex: null, antigravity: 'claude-opus-5-5' }),
];
const BOARD = {
    generatedAt: '2026-12-10T14:00:00.000Z',
    models: [row('claude-opus-5-5', 'claude', [3], { isScorer: true }), row('claude-sonnet-5-5', 'claude', [2]), row('claude-haiku-5-5', 'claude', [1])],
    families: [fam('claude'), fam('codex')],
    ladder: AGY_LADDER,
    scorer: { model: 'claude-opus-5-5', mode: 'cli', reachable: true },
    anySuspended: false,
    antigravity: agyStatus([agyModel('gemini-4-neon', 'Gemini 4 Neon', [4]), agyModel('claude-opus-5-5', 'Claude Opus 5.5', [5])]),
};

async function render(t, board, onPost) {
    t.mock.method(globalThis, 'fetch', async (url, init) => {
        if (String(url).includes('/usage/clear-limit')) return Response.json(await onPost(JSON.parse(init.body)));
        return Response.json(board);
    });
    const node = document.createElement('div');
    document.body.appendChild(node);
    const root = createRoot(node);
    await act(async () => root.render(React.createElement(ModelStatusPanel)));
    return {
        node,
        svgText: () => [...node.querySelectorAll('svg[role="img"] text')].map((el) => el.textContent),
        async unmount() { await act(async () => root.unmount()); node.remove(); },
    };
}

test('an Antigravity rung says agy in words and in orange; the nominal column names only the models the position names', async (t) => {
    const view = await render(t, BOARD);
    try {
        const texts = view.svgText();
        assert.ok(texts.includes('agy 4-neon'), texts.join(' | '));
        assert.ok(texts.includes('agy opus-5-5'), 'a Claude model run through agy is not read as Claude Code\'s');
        assert.ok(texts.includes('6-astra / agy 4-neon'), texts.join(' | '));
        assert.ok(texts.includes('agy opus-5-5') && texts.filter((s) => s === 'agy opus-5-5').length === 2, 'position 5 dispatches to and names agy opus-5-5');
        assert.ok(texts.includes('opus-5-5 / 6-astra'), 'a two-CLI position keeps its "claude / codex" text');
        assert.equal(texts.some((s) => /none/.test(s)), false, 'an agy position does not call its unnamed slots "none"');

        const dots = [...view.node.querySelectorAll('svg[role="img"] circle[r="3"]')].map((c) => c.getAttribute('fill'));
        // Rungs render top-down: positions 5 and 4 run agy, 3 to 1 Claude Code.
        assert.deepEqual(dots, ['#fb923c', '#fb923c', '#22d3ee', '#22d3ee', '#22d3ee']);

        const legend = view.node.querySelector('[data-ladder-legend]').textContent;
        assert.match(legend, /cyan Claude Code, violet Codex, orange Antigravity/);
        assert.match(legend, /agy runs Claude models too/);
    } finally {
        await view.unmount();
    }
});

test('the ladder graphic keeps its label and gains a description naming each position\'s CLI, model and thinking', async (t) => {
    const view = await render(t, BOARD);
    try {
        const svg = view.node.querySelector('svg[role="img"]');
        assert.equal(svg.getAttribute('aria-label'), 'Dispatch ladder: what each ladder position will actually run on right now');
        const description = document.getElementById(svg.getAttribute('aria-describedby'));
        assert.ok(description, 'aria-describedby names an element in the page');
        assert.equal(description.hidden, true);
        assert.match(description.textContent, /Position 5 runs claude-opus-5-5 on Antigravity at high thinking\./);
        assert.match(description.textContent, /Position 4 runs gemini-4-neon on Antigravity at high thinking\./);
        assert.match(description.textContent, /Position 3 runs claude-opus-5-5 on Claude Code at high thinking\./);
    } finally {
        await view.unmount();
    }
});

test('without an Antigravity position there is no Antigravity card and the legend names two CLIs', async (t) => {
    const { antigravity: _omit, ...older } = BOARD;
    const view = await render(t, { ...older, ladder: TWO_CLI_LADDER });
    try {
        assert.equal(view.node.querySelector('[data-antigravity-status]'), null);
        assert.equal(view.node.querySelector('[data-ladder-legend]').textContent, 'The dot names the CLI: cyan Claude Code, violet Codex.');
        assert.equal(view.svgText().some((s) => s.startsWith('agy')), false);
    } finally {
        await view.unmount();
    }
});

test('the Antigravity card names each model\'s positions and quota, and a held quota says when it lifts and that Release cannot lift it', async (t) => {
    const reason = 'Gemini weekly window exhausted (resets 2026-12-12T00:00:00.000Z)';
    const board = {
        ...BOARD,
        anySuspended: true,
        antigravity: agyStatus([
            agyModel('gemini-4-neon', 'Gemini 4 Neon', [4], { quotaHeld: true, reason, resumesAt: '2026-12-12T00:00:00.000Z' }),
            agyModel('claude-opus-5-5', 'Claude Opus 5.5', [5], { quotaNote: 'Last quota check unavailable' }),
        ]),
    };
    const view = await render(t, board);
    try {
        const card = view.node.querySelector('[data-antigravity-status]');
        assert.ok(card);
        assert.match(card.textContent, /available/);
        assert.equal(card.querySelector('button'), null, 'nothing to release while the agy circuit is closed');

        const neon = card.querySelector('[data-antigravity-model="gemini-4-neon"]').textContent;
        assert.match(neon, /Gemini 4 Neon/);
        assert.match(neon, /position 4/);
        assert.match(neon, /quota used up/);
        assert.ok(neon.includes(reason));
        assert.match(neon, /Antigravity reports it back .*2026/);
        assert.match(neon, /every 30 seconds/);
        assert.match(neon, /sends position 4's work to its fallback until then/);
        assert.match(neon, /Release cannot lift a provider's quota/);

        const opus = card.querySelector('[data-antigravity-model="claude-opus-5-5"]').textContent;
        assert.match(opus, /quota not fully read/);
        assert.match(opus, /Last quota check unavailable\. Runs are still admitted\./);
        assert.match(opus, /agy usage --json/);
        assert.match(opus, /run that command in a terminal to see what it reports/);

        // One agy model held, none on Claude Code or Codex.
        assert.match(view.node.textContent, /1 held/);
    } finally {
        await view.unmount();
    }
});

test('a suspended agy executor offers Release, which posts the antigravity target and shows Praxis\'s summary', async (t) => {
    const board = {
        ...BOARD,
        anySuspended: true,
        antigravity: agyStatus(BOARD.antigravity.models, {
            available: false, reason: 'Antigravity sign-in expired', suspendedUntil: '2026-12-10T15:00:00.000Z',
        }),
    };
    const posted = [];
    const confirm = t.mock.method(window, 'confirm', () => true);
    const view = await render(t, board, async (body) => {
        posted.push(body);
        return { target: 'antigravity', family: null, executor: 'antigravity', models: [], executorReleased: true, chatCooldownsCleared: 0, laneCooldownsCleared: 0, summary: 'antigravity: antigravity circuit released' };
    });
    try {
        const card = view.node.querySelector('[data-antigravity-status]');
        assert.match(card.textContent, /suspended/);
        assert.match(card.textContent, /Antigravity sign-in expired; lifts .*\. Until then position 4\/5 runs its fallback\./);
        assert.match(view.node.textContent, /2 held/, 'a suspended agy executor holds both of its models');

        const release = card.querySelector('button');
        assert.equal(release.textContent, 'Release');
        await act(async () => release.click());
        assert.match(confirm.mock.calls[0].arguments[0], /Release the usage hold on Antigravity\?/);
        assert.deepEqual(posted, [{ target: 'antigravity' }]);
        assert.match(view.node.textContent, /antigravity: antigravity circuit released/);
    } finally {
        await view.unmount();
    }
});

test('a displaced or blocked Antigravity position says what it lost in words', async (t) => {
    const ladder = [
        rung(4, 'claude-code', 'claude-opus-5-5', 'high', { claude: null, codex: null, antigravity: 'gemini-4-neon' }, { substituted: true }),
        rung(5, 'codex', 'gpt-6-astra', 'xhigh', { claude: null, codex: 'gpt-6-astra', antigravity: 'gemini-4-neon' }, { dispatchable: false }),
    ];
    const view = await render(t, { ...BOARD, ladder });
    try {
        const texts = view.svgText();
        assert.ok(texts.includes('cannot dispatch: first choice and fallback blocked'), texts.join(' | '));
        const struck = view.node.querySelector('svg[role="img"] tspan[text-decoration="line-through"]');
        assert.equal(struck.textContent, 'agy 4-neon');
        assert.ok(texts.includes('agy 4-neonsubstituted'), texts.join(' | '));
        const description = document.getElementById(view.node.querySelector('svg[role="img"]').getAttribute('aria-describedby')).textContent;
        assert.match(description, /Position 4 runs claude-opus-5-5 on Claude Code at high thinking\. The ladder names agy 4-neon; pressure displaced it\./);
        assert.match(description, /Position 5 cannot dispatch: every model it names is blocked\./);
    } finally {
        await view.unmount();
    }
});

test('the helpers name a model with no thinking level and count agy holds', () => {
    assert.equal(shortModel('gemini-pro-orchestrator-argon'), 'pro-orchestrator-argon');
    assert.equal(nominalText(rung(3, 'codex', 'gpt-6-astra', 'high', { claude: 'claude-opus-5-5', codex: null })), 'opus-5-5 / none');
    assert.equal(
        ladderDescription([rung(4, 'antigravity', 'gemini-4-neon-xhigh', 'default', { claude: null, codex: null, antigravity: 'gemini-4-neon-xhigh' })]),
        'Position 4 runs gemini-4-neon-xhigh on Antigravity with no thinking level.',
    );
    const held = { ...BOARD, models: [row('gpt-6-astra', 'codex', [], { state: 'cooling' })] };
    assert.equal(heldModelCount({ ...held, antigravity: undefined }), 1);
    assert.equal(heldModelCount({ ...held, antigravity: agyStatus([agyModel('a', 'A', [4], { quotaHeld: true }), agyModel('b', 'B', [5])]) }), 2);
    assert.equal(heldModelCount({ ...held, antigravity: agyStatus([agyModel('a', 'A', [4]), agyModel('b', 'B', [5])], { available: false }) }), 3);
});
