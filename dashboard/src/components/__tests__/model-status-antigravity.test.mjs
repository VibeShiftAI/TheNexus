// Model Status shows Antigravity once a ladder position names one of its
// models (Praxis since 2026-12-10): the rung says "agy" in words and in its
// own colour, fuchsia as on the LLM Activity page (agy runs Claude models too),
// the ladder's description names the CLI per position, and an Antigravity card
// carries the agy circuit with its Release, each model's provider quota hold
// with when it lifts, what each position it stops runs meanwhile (read from the
// rungs), and a quota reading that is missing.
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { ModelStatusPanel } from '../model-status-panel.tsx';
import {
    heldModelCount, ladderDescription, nominalText, shortModel, splitAroundModelIds, thinkingWords, whatPositionsRunNow, LADDER_CLI,
} from '../../lib/model-status.ts';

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
// The agy rungs below have the empty Claude Code and Codex slots a Praxis from
// before the later 2026-12-10 change served at an Antigravity position; since
// then Praxis fills both from the position's one Claude Code or Codex model and
// its "auto" (see the nominal-text test).
const AGY_LADDER = [
    ...TWO_CLI_LADDER,
    // Position 4: Gemini 4 Neon first, gpt-6-astra as the named fallback.
    rung(4, 'antigravity', 'gemini-4-neon', 'high', { claude: null, codex: 'gpt-6-astra', antigravity: 'gemini-4-neon' }),
    // Position 5: Claude Opus through agy, Automatic behind it.
    rung(5, 'antigravity', 'claude-opus-5-5', 'high', { claude: null, codex: null, antigravity: 'claude-opus-5-5' }),
];
// The router applies an agy hold to the rungs it sends. Position 4 while Gemini 4
// Neon cannot run: on its fallback. Position 5 while agy is suspended: Automatic
// found no fallback, so it cannot dispatch.
const P4_ON_FALLBACK = rung(4, 'codex', 'gpt-6-astra', 'high', { claude: null, codex: 'gpt-6-astra', antigravity: 'gemini-4-neon' });
const P5_BLOCKED = rung(5, 'antigravity', 'claude-opus-5-5', 'high', { claude: null, codex: null, antigravity: 'claude-opus-5-5' }, { dispatchable: false });
// Position 3 naming Gemini 4 Neon only as its fallback, behind Claude Code's Opus.
const P3_AGY_FALLBACK = rung(3, 'claude-code', 'claude-opus-5-5', 'high', { claude: 'claude-opus-5-5', codex: null, antigravity: 'gemini-4-neon' });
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

test('an Antigravity rung says agy in words and in fuchsia; the nominal column names only the models the position names', async (t) => {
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
        assert.deepEqual(dots, ['#e879f9', '#e879f9', '#22d3ee', '#22d3ee', '#22d3ee']);
        // The word "agy" takes the same fuchsia as its dot.
        const agyWords = [...view.node.querySelectorAll('svg[role="img"] tspan')].filter((s) => s.textContent === 'agy ');
        assert.deepEqual(agyWords.map((s) => s.getAttribute('fill')), ['#e879f9', '#e879f9']);

        const legend = view.node.querySelector('[data-ladder-legend]').textContent;
        assert.match(legend, /cyan Claude Code, violet Codex, fuchsia Antigravity/);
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
        // Gemini 4 Neon's hold has moved position 4 to its fallback; position 5 still runs on agy.
        ladder: [...TWO_CLI_LADDER, P4_ON_FALLBACK, AGY_LADDER[4]],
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
        assert.match(neon, /Right now position 4 runs gpt-6-astra on Codex\./);
        assert.match(neon, /Release cannot lift a provider's quota/);

        const opus = card.querySelector('[data-antigravity-model="claude-opus-5-5"]').textContent;
        assert.equal(/Right now/.test(opus), false, 'a model with quota left says nothing about what runs instead');
        assert.match(opus, /quota not fully read/);
        assert.match(opus, /Last quota check unavailable\. Runs are still admitted\./);
        assert.match(opus, /agy usage --json/);
        // A line may end after the command's "--" ("agy usage --" then "json"), so the command is one unbreakable piece.
        const command = card.querySelector('[data-antigravity-model="claude-opus-5-5"] code');
        assert.deepEqual([command?.textContent, command?.classList.contains('whitespace-nowrap')], ['agy usage --json', true]);
        assert.match(opus, /run that command in a terminal to see what it reports/);

        // One agy model held, none on Claude Code or Codex.
        assert.match(view.node.textContent, /1 held/);
    } finally {
        await view.unmount();
    }
});

// Praxis's quota notes and reasons name a model by id, and so does what a position runs; a browser may end a line
// after any hyphen in an id ("gemini-4-" then "neon"), so the card puts each id it names in an unbreakable span.
const unbroken = (el) => [...el.querySelectorAll('span.whitespace-nowrap')].map((s) => s.textContent);

test('the Antigravity card keeps each model id in a quota note or reason on one line, the words as Praxis wrote them', async (t) => {
    const board = {
        ...BOARD,
        anySuspended: true,
        ladder: [...TWO_CLI_LADDER, P4_ON_FALLBACK, AGY_LADDER[4]],
        antigravity: agyStatus([
            agyModel('gemini-4-neon', 'Gemini 4 Neon', [4], { quotaHeld: true, reason: 'gemini-4-neon used its weekly window', resumesAt: '2026-12-12T00:00:00.000Z' }),
            agyModel('claude-opus-5-5', 'Claude Opus 5.5', [5], { quotaNote: 'Last quota check unavailable. No current quota meter reported for claude-opus-5-5' }),
        ]),
    };
    const view = await render(t, board);
    try {
        const neon = view.node.querySelector('[data-antigravity-model="gemini-4-neon"]');
        assert.deepEqual(unbroken(neon), ['gemini-4-neon', 'gpt-6-astra']);
        assert.match(neon.textContent, /gemini-4-neon used its weekly window\. Antigravity reports it back .*\. Right now position 4 runs gpt-6-astra on Codex\. Praxis rereads/);
        const opus = view.node.querySelector('[data-antigravity-model="claude-opus-5-5"]');
        assert.deepEqual(unbroken(opus), ['claude-opus-5-5']);
        assert.match(opus.textContent, /No current quota meter reported for claude-opus-5-5\. Runs are still admitted\./);
    } finally {
        await view.unmount();
    }
});

test('while agy is suspended its reason and what each position runs keep their model ids on one line', async (t) => {
    const board = {
        ...BOARD,
        anySuspended: true,
        ladder: [...TWO_CLI_LADDER, P4_ON_FALLBACK, P5_BLOCKED],
        antigravity: agyStatus([agyModel('gemini-4-neon', 'Gemini 4 Neon', [4]), agyModel('claude-opus-5-5', 'Claude Opus 5.5', [5])],
            { available: false, reason: 'agy exited while running gemini-4-neon' }),
    };
    const view = await render(t, board);
    try {
        const card = view.node.querySelector('[data-antigravity-status]');
        const line = [...card.querySelectorAll('span')].find((s) => s.textContent.startsWith('agy exited'));
        assert.equal(line.textContent, 'agy exited while running gemini-4-neon. Right now position 4 runs gpt-6-astra on Codex and position 5 cannot dispatch.');
        assert.deepEqual(unbroken(line), ['gemini-4-neon', 'gpt-6-astra']);
    } finally {
        await view.unmount();
    }
});

test('a suspended agy executor offers Release, which posts the antigravity target and shows Praxis\'s summary', async (t) => {
    const board = {
        ...BOARD,
        anySuspended: true,
        ladder: [...TWO_CLI_LADDER, P4_ON_FALLBACK, P5_BLOCKED],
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
        assert.match(card.textContent, /Antigravity sign-in expired; lifts .*\. Right now position 4 runs gpt-6-astra on Codex and position 5 cannot dispatch\./);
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

test('while agy is suspended the card says what each of its positions runs: the fallback where agy came first, the first choice where agy is only the fallback, or that it cannot dispatch', async (t) => {
    const board = {
        ...BOARD,
        anySuspended: true,
        ladder: [...TWO_CLI_LADDER.slice(0, 2), P3_AGY_FALLBACK, P4_ON_FALLBACK, P5_BLOCKED],
        antigravity: agyStatus(
            [agyModel('gemini-4-neon', 'Gemini 4 Neon', [3, 4]), agyModel('claude-opus-5-5', 'Claude Opus 5.5', [5])],
            { available: false, reason: 'Antigravity sign-in expired', suspendedUntil: '2026-12-10T15:00:00.000Z' },
        ),
    };
    const view = await render(t, board);
    try {
        const card = view.node.querySelector('[data-antigravity-status]').textContent;
        assert.match(card, /Right now position 3 runs claude-opus-5-5 on Claude Code, position 4 runs gpt-6-astra on Codex and position 5 cannot dispatch\./);
        assert.equal(/fallback/.test(card), false, 'the card claims no fallback; the rung says what runs');
    } finally {
        await view.unmount();
    }
});

test('a held agy model that one position names as its fallback leaves that position on its first choice, and the card says so', async (t) => {
    const board = {
        ...BOARD,
        anySuspended: true,
        ladder: [...TWO_CLI_LADDER.slice(0, 2), P3_AGY_FALLBACK, P4_ON_FALLBACK, AGY_LADDER[4]],
        antigravity: agyStatus([
            agyModel('gemini-4-neon', 'Gemini 4 Neon', [3, 4], { quotaHeld: true, reason: 'Gemini weekly window exhausted' }),
            agyModel('claude-opus-5-5', 'Claude Opus 5.5', [5]),
        ]),
    };
    const view = await render(t, board);
    try {
        const neon = view.node.querySelector('[data-antigravity-model="gemini-4-neon"]').textContent;
        assert.match(neon, /Right now position 3 runs claude-opus-5-5 on Claude Code and position 4 runs gpt-6-astra on Codex\./);
        assert.equal(/fallback/.test(neon), false, neon);
    } finally {
        await view.unmount();
    }
});

test('a displaced two-CLI position strikes every model it names, the same text the description names', async (t) => {
    // Opus 5.5 cooling: the Claude family's stand-in runs, and the Codex slot does not.
    const ladder = [rung(3, 'claude-code', 'claude-opus-5', 'high', { claude: 'claude-opus-5-5', codex: 'gpt-6-astra' }, { substituted: true })];
    const { antigravity: _omit, ...older } = BOARD;
    const view = await render(t, { ...older, ladder });
    try {
        const struck = view.node.querySelector('svg[role="img"] tspan[text-decoration="line-through"]');
        assert.equal(struck.textContent, 'opus-5-5 / 6-astra');
        const description = document.getElementById(view.node.querySelector('svg[role="img"]').getAttribute('aria-describedby')).textContent;
        assert.match(description, /Position 3 runs claude-opus-5 on Claude Code at high thinking\. The ladder names opus-5-5 \/ 6-astra; pressure displaced it\./);
        assert.ok(description.includes(`The ladder names ${struck.textContent};`), 'the struck text is what the description says the ladder names');
    } finally {
        await view.unmount();
    }
});

test('an Antigravity model that carries its own level reads "no level" on its rung, as the description words it', async (t) => {
    const ladder = [rung(4, 'antigravity', 'gemini-4-neon-xhigh', 'default', { claude: null, codex: 'gpt-6-astra', antigravity: 'gemini-4-neon-xhigh' })];
    const view = await render(t, { ...BOARD, ladder, antigravity: agyStatus([agyModel('gemini-4-neon-xhigh', 'Gemini 4 Neon (xhigh)', [4])]) });
    try {
        const texts = view.svgText();
        assert.ok(texts.includes('no level'), texts.join(' | '));
        assert.equal(texts.includes('default'), false, 'the wire value "default" is not shown as a level');
        const description = document.getElementById(view.node.querySelector('svg[role="img"]').getAttribute('aria-describedby')).textContent;
        assert.match(description, /Position 4 runs gemini-4-neon-xhigh on Antigravity with no thinking level\./);
    } finally {
        await view.unmount();
    }
});

test('what a listed position runs comes from its rung, and only what holds for every position when there is none to read', () => {
    const ladder = [P3_AGY_FALLBACK, P4_ON_FALLBACK, P5_BLOCKED];
    assert.equal(
        whatPositionsRunNow([5, 3, 4], ladder),
        'position 3 runs claude-opus-5-5 on Claude Code, position 4 runs gpt-6-astra on Codex and position 5 cannot dispatch',
    );
    assert.equal(whatPositionsRunNow([4], ladder), 'position 4 runs gpt-6-astra on Codex');
    assert.equal(whatPositionsRunNow([4, 4], ladder), 'position 4 runs gpt-6-astra on Codex');
    assert.equal(whatPositionsRunNow([], ladder), null);
    // Positions with the same outcome share one clause.
    assert.equal(whatPositionsRunNow([4, 5], [{ ...P4_ON_FALLBACK, dispatchable: false }, P5_BLOCKED]), 'position 4/5 cannot dispatch');
    // No rung, or a rung still on Antigravity (read a moment apart from the hold).
    assert.equal(whatPositionsRunNow([2], ladder), 'position 2 runs nothing on Antigravity');
    assert.equal(whatPositionsRunNow([4], [AGY_LADDER[3]]), 'position 4 runs nothing on Antigravity');
});

test('splitAroundModelIds cuts prose around the model ids it names, a longer id first and a dot only as a dot', () => {
    assert.deepEqual(splitAroundModelIds('No current quota meter reported for gemini-4-neon', ['gemini-4-neon']),
        ['No current quota meter reported for ', 'gemini-4-neon', '']);
    // A longer id is matched before an id it starts with.
    assert.deepEqual(splitAroundModelIds('runs gpt-6-astra-mini, not gpt-6-astra', ['gpt-6-astra', 'gpt-6-astra-mini']),
        ['runs ', 'gpt-6-astra-mini', ', not ', 'gpt-6-astra', '']);
    // The dot in an id matches only a dot.
    assert.deepEqual(splitAroundModelIds('gpt-6x2-astra and gpt-6.2-astra', ['gpt-6.2-astra']), ['gpt-6x2-astra and ', 'gpt-6.2-astra', '']);
    // No id named, or none given: the text whole.
    assert.deepEqual(splitAroundModelIds('The agy executor is suspended.', ['gemini-4-neon', '']), ['The agy executor is suspended.']);
    assert.deepEqual(splitAroundModelIds('', []), ['']);
});

test('the helpers name a model with no thinking level and count agy holds', () => {
    assert.deepEqual(thinkingWords('default'), { label: 'no level', phrase: 'with no thinking level' });
    assert.deepEqual(thinkingWords('xhigh'), { label: 'xhigh', phrase: 'at xhigh thinking' });
    assert.deepEqual(LADDER_CLI.antigravity, { name: 'Antigravity', colour: 'fuchsia', hex: '#e879f9', fill: 'rgba(232,121,249,0.10)' });
    assert.equal(shortModel('gemini-pro-orchestrator-argon'), 'pro-orchestrator-argon');
    assert.equal(nominalText(rung(3, 'codex', 'gpt-6-astra', 'high', { claude: 'claude-opus-5-5', codex: null })), 'opus-5-5 / none');
    // An Antigravity position as Praxis fills it since 2026-12-10: both CLI slots and the agy model, marked.
    assert.equal(nominalText(rung(4, 'antigravity', 'gemini-4-neon', 'xhigh', { claude: 'claude-opus-5-5', codex: 'gpt-6.2-astra', antigravity: 'gemini-4-neon' })),
        'opus-5-5 / 6.2-astra / agy 4-neon');
    // An empty slot there is left out, as an older Praxis's unnamed slot was.
    assert.equal(nominalText(rung(1, 'antigravity', 'gemini-4-neon', 'medium', { claude: 'claude-haiku-5-5', codex: null, antigravity: 'gemini-4-neon' })),
        'haiku-5-5 / agy 4-neon');
    assert.equal(
        ladderDescription([rung(4, 'antigravity', 'gemini-4-neon-xhigh', 'default', { claude: null, codex: null, antigravity: 'gemini-4-neon-xhigh' })]),
        'Position 4 runs gemini-4-neon-xhigh on Antigravity with no thinking level.',
    );
    const held = { ...BOARD, models: [row('gpt-6-astra', 'codex', [], { state: 'cooling' })] };
    assert.equal(heldModelCount({ ...held, antigravity: undefined }), 1);
    assert.equal(heldModelCount({ ...held, antigravity: agyStatus([agyModel('a', 'A', [4], { quotaHeld: true }), agyModel('b', 'B', [5])]) }), 2);
    assert.equal(heldModelCount({ ...held, antigravity: agyStatus([agyModel('a', 'A', [4]), agyModel('b', 'B', [5])], { available: false }) }), 3);
});
