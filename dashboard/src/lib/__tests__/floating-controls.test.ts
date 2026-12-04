import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
// @ts-expect-error Test loader supplies the controllable navigation module.
import { setPathname } from 'next/navigation';
import { FEEDBACK_LAUNCHER_HOST_ID, measureFloatingControls, planFloatingControls, registerFloatingControl } from '../floating-controls';

// Sizes as rendered at 100%: the status dock on a desktop (on a phone its 44px tap targets make it 54 tall), the mini
// player, the expanded voice dock, the widget's 48px launcher at 14px. The status dock sits 12px from the left and 8px
// from the bottom, so its top is 48 and whatever stacks above it starts at 56.
const STATUS = { width: 240, height: 40 };
const AUDIO = { width: 330, height: 52 };
const VOICE = { width: 420, height: 46 };
const LAUNCHER = { right: 14, bottom: 14, width: 48, height: 48 };
const tick = () => new Promise(resolve => setImmediate(resolve));
const rootVar = (name: string) => document.documentElement.style.getPropertyValue(name);

test('without the feedback launcher, on a window too narrow to share the row, the voice dock stacks above the mini player above the status dock, and the page reserves all of it', () => {
  assert.deepEqual(planFloatingControls({ status: STATUS, audio: AUDIO, voice: VOICE }), {
    audioBottom: 56, audioRight: 12, voiceBottom: 116, voiceRight: 12, statusRight: 12, statusTop: 56, reserve: 170, overlayReserve: 116,
  });
});

test('the screenshot cluster: the launcher covers neither the mini player stop button nor the status dock display control', () => {
  const plan = planFloatingControls({ status: STATUS, audio: AUDIO, voice: VOICE, launcher: LAUNCHER });
  // The mini player shares rows 56 to 108 with the launcher (14 to 62), so it steps left of it; the voice dock above does not.
  assert.equal(plan.audioRight, 14 + 48 + 8);
  assert.equal(plan.voiceRight, 12);
  assert.equal(plan.statusRight, 70, 'the status dock keeps its right end clear of the launcher');
  assert.ok(plan.audioRight > LAUNCHER.right + LAUNCHER.width, 'stop button (right end of the player) is left of the launcher');
  assert.equal(plan.reserve, 170);
  assert.equal(plan.overlayReserve, 116, 'sheets and drawers clear the mini player and the launcher');
});

test('on a wide window the mini player and the voice dock share the status dock row, which keeps short windows usable; a phone stacks them above it', () => {
  const wide = planFloatingControls({ status: STATUS, audio: AUDIO, voice: VOICE, launcher: LAUNCHER, viewportWidth: 1209 });
  assert.equal(wide.audioBottom, 8, 'the mini player sits on the bottom row beside the status dock');
  assert.equal(wide.voiceBottom, wide.audioBottom);
  assert.equal(wide.voiceRight, 70 + 330 + 8, 'left of the mini player, which is left of the launcher');
  assert.equal(wide.statusRight, 70);
  assert.equal(wide.reserve, 14 + 48 + 8, 'one row: the launcher is the tallest thing in it');
  const phone = planFloatingControls({ status: STATUS, audio: AUDIO, voice: VOICE, launcher: LAUNCHER, viewportWidth: 390 });
  assert.deepEqual([phone.audioBottom, phone.voiceBottom], [56, 116], 'above the status dock, the voice dock above the mini player');
  assert.equal(phone.reserve, 170);
  // The whole row: status dock, gap, voice dock, gap, mini player, launcher clearance.
  const row = 12 + STATUS.width + 8 + VOICE.width + 8 + AUDIO.width + 70;
  assert.equal(planFloatingControls({ status: STATUS, audio: AUDIO, voice: VOICE, launcher: LAUNCHER, viewportWidth: row }).audioBottom, 8);
  const tooNarrow = planFloatingControls({ status: STATUS, audio: AUDIO, voice: VOICE, launcher: LAUNCHER, viewportWidth: row - 1 });
  assert.deepEqual([tooNarrow.audioBottom, tooNarrow.voiceBottom], [56, 56], 'one pixel short: both rise above the status dock, still side by side');
  const pair = 70 + 330 + 8 + VOICE.width + 12;
  assert.equal(planFloatingControls({ status: STATUS, audio: AUDIO, voice: VOICE, launcher: LAUNCHER, viewportWidth: pair }).voiceBottom, 56);
  // One pixel short of the pair side by side: the voice dock stands over the mini player, and the mini player alone
  // fits beside the status dock, so it keeps the bottom row (8 + 52 + 8 + 46 + 8 = 122 tall).
  const short = planFloatingControls({ status: STATUS, audio: AUDIO, voice: VOICE, launcher: LAUNCHER, viewportWidth: pair - 1 });
  assert.deepEqual([short.audioBottom, short.voiceBottom, short.reserve], [8, 68, 122]);
  // 1000px without the launcher: the pair fits side by side (782) but not beside the status dock (1030), so it stands
  // on top of the status dock, still side by side.
  const between = planFloatingControls({ status: STATUS, audio: AUDIO, voice: VOICE, viewportWidth: 1000 });
  assert.deepEqual([between.audioBottom, between.voiceBottom, between.voiceRight, between.reserve], [56, 56, 12 + 330 + 8, 116]);
});

test('a voice dock standing over the mini player beside a status dock whose controls wrapped must clear the dock too, or the stack stands above the dock', () => {
  // Below lg the status dock's 44px controls can wrap to two rows (about 300 by 100). At 700px the mini player alone
  // fits beside it, but the expanded voice dock over the player is wider than the player, so at rows 68 to 108 it
  // would reach into the dock's column.
  const wrapped = { width: 300, height: 100 };
  const plan = planFloatingControls({ status: wrapped, audio: AUDIO, voice: VOICE, viewportWidth: 700 });
  assert.deepEqual([plan.audioBottom, plan.voiceBottom], [116, 176], 'both above the status dock, whose top with the gap is 8 + 100 + 8');
  assert.equal(plan.reserve, 176 + 46 + 8);
  // The same window with a one-row status dock: the voice dock starts above the dock's top, so the mini player keeps the bottom row.
  const oneRow = planFloatingControls({ status: STATUS, audio: AUDIO, voice: VOICE, viewportWidth: 700 });
  assert.deepEqual([oneRow.audioBottom, oneRow.voiceBottom], [8, 68]);
});

test('a collapsed voice dock fits beside the status dock on a phone; an alert that widens the status dock lifts it', () => {
  const phoneStatus = { width: 240, height: 54 };
  const pip = { width: 40, height: 30 };
  const quiet = planFloatingControls({ status: phoneStatus, voice: pip, viewportWidth: 390 });
  assert.equal(quiet.voiceBottom, 8);
  assert.equal(quiet.reserve, 8 + 54 + 8, 'the status dock is the taller of the two');
  const alerting = planFloatingControls({ status: { width: 366, height: 110 }, voice: pip, viewportWidth: 390 });
  assert.equal(alerting.voiceBottom, 8 + 110 + 8);
  assert.equal(alerting.reserve, 8 + 110 + 8 + 30 + 8);
});

test('with no audio the voice dock takes the low slot and steps around the launcher; every stack keeps the launcher inside the reserve', () => {
  const plan = planFloatingControls({ status: STATUS, voice: VOICE, launcher: LAUNCHER });
  assert.equal(plan.voiceBottom, 56);
  assert.equal(plan.voiceRight, 70);
  assert.equal(plan.reserve, 110);
  assert.equal(plan.overlayReserve, 70);
  const collapsedDockOnly = planFloatingControls({ status: STATUS, voice: { width: 40, height: 30 }, launcher: { ...LAUNCHER, bottom: 120 } });
  assert.equal(collapsedDockOnly.reserve, 120 + 48 + 8, 'a launcher placed higher still counts');
  assert.equal(collapsedDockOnly.statusRight, 12, 'a launcher above the status dock leaves it alone');
  assert.deepEqual(planFloatingControls({}), { audioBottom: 8, audioRight: 12, voiceBottom: 8, voiceRight: 12, statusRight: 12, statusTop: 8, reserve: 8, overlayReserve: 0 });
});

// The display shells' Displays button (presentation-controller.tsx): 16px from the left, standing on the status dock's
// top (56), so its band runs from 56 to 56 + 38 + 8 = 102 and reaches 16 + 110 = 126 from the left edge.
const DISPLAYS = { left: 16, width: 110, height: 38 };

test('in a display shell the mini player and the voice dock keep clear of the Displays button standing on the status dock', () => {
  // A phone: the mini player is too wide to share a row with the button, so the stack stands above it.
  const phone = planFloatingControls({ status: STATUS, audio: AUDIO, voice: VOICE, launcher: LAUNCHER, displays: DISPLAYS, viewportWidth: 390 });
  assert.deepEqual([phone.audioBottom, phone.audioRight, phone.voiceBottom, phone.statusTop], [102, 12, 162, 56], 'above the button, which stays on the dock');
  assert.equal(phone.reserve, 162 + 46 + 8);
  assert.equal(planFloatingControls({ status: STATUS, audio: AUDIO, voice: VOICE, launcher: LAUNCHER, viewportWidth: 390 }).audioBottom, 56, 'the button is what lifts it');
  // 1000px without the launcher: the pair (782 wide) does not fit beside the status dock (1030) but fits beside the
  // button (126 + 8 + 770 = 904), so it stands on the dock beside the button, as it would without one.
  const beside = planFloatingControls({ status: STATUS, audio: AUDIO, voice: VOICE, displays: DISPLAYS, viewportWidth: 1000 });
  assert.deepEqual([beside.audioBottom, beside.voiceBottom, beside.voiceRight, beside.reserve], [56, 56, 12 + 330 + 8, 116]);
  // 900px: too narrow beside the button too, so the pair stands above it, still side by side.
  const above = planFloatingControls({ status: STATUS, audio: AUDIO, voice: VOICE, displays: DISPLAYS, viewportWidth: 900 });
  assert.deepEqual([above.audioBottom, above.voiceBottom, above.reserve], [102, 102, 102 + 52 + 8]);
  // A wide window keeps everything on the status dock's row: the mini player (rows 8 to 60) reaches into the button's
  // rows but not its column, the voice dock (8 to 54) ends below it. The reserve now covers the button.
  const wide = planFloatingControls({ status: STATUS, audio: AUDIO, voice: VOICE, launcher: LAUNCHER, displays: DISPLAYS, viewportWidth: 1440 });
  assert.deepEqual([wide.audioBottom, wide.voiceBottom, wide.reserve], [8, 8, 102]);
  // A collapsed voice dock on a phone still fits beside both.
  const pip = planFloatingControls({ status: STATUS, voice: { width: 40, height: 30 }, displays: DISPLAYS, viewportWidth: 390 });
  assert.deepEqual([pip.voiceBottom, pip.reserve], [8, 102]);
});

test('the Displays button registers for the plan, measured with its left inset, and the plan lets go of it when it leaves', async t => {
  const sizes = new Map<Element, { width: number; height: number }>();
  t.mock.getter(HTMLElement.prototype, 'offsetHeight', function (this: HTMLElement) { return sizes.get(this)?.height ?? 0; });
  t.mock.getter(HTMLElement.prototype, 'offsetWidth', function (this: HTMLElement) { return sizes.get(this)?.width ?? 0; });
  let viewport = 495;
  t.mock.getter(Element.prototype, 'clientWidth', function (this: Element) { return this === document.documentElement ? viewport : 0; });
  const make = (size: { width: number; height: number }) => { const el = document.createElement('div'); document.body.append(el); sizes.set(el, size); return el; };
  const status = make(STATUS); const audio = make(AUDIO); const button = make({ width: DISPLAYS.width, height: DISPLAYS.height });
  // 40px in, so the button reaches 150 from the left edge: the mini player (342 from the right) fits beside it at 500px.
  button.setAttribute('style', 'position: fixed; left: 40px; bottom: 56px');
  const offStatus = registerFloatingControl('status', status); const offAudio = registerFloatingControl('audio', audio);
  const offButton = registerFloatingControl('displays', button);
  t.after(() => { offStatus(); offAudio(); offButton(); status.remove(); audio.remove(); button.remove(); });

  measureFloatingControls();
  assert.equal(rootVar('--nexus-status-top'), '56px', 'the button stands on the status dock');
  assert.equal(rootVar('--nexus-audio-bottom'), '102px', 'at 495px the mini player does not fit beside the button (150 + 8 + 342 = 500), so it stands above it');
  assert.equal(rootVar('--nexus-floating-bottom'), '162px');
  viewport = 500;
  measureFloatingControls();
  assert.equal(rootVar('--nexus-audio-bottom'), '56px', 'at 500px it fits beside the button, measured from its own left inset');
  assert.equal(rootVar('--nexus-floating-bottom'), '116px');
  offButton();
  viewport = 495;
  measureFloatingControls();
  assert.equal(rootVar('--nexus-audio-bottom'), '56px', 'without the button the mini player stands on the dock again');
  assert.equal(rootVar('--nexus-floating-bottom'), '116px');
});

test('registered controls and the injected launcher are measured into CSS variables, and the plan follows them away', async t => {
  const sizes = new Map<Element, { width: number; height: number }>();
  t.mock.getter(HTMLElement.prototype, 'offsetHeight', function (this: HTMLElement) { return sizes.get(this)?.height ?? 0; });
  t.mock.getter(HTMLElement.prototype, 'offsetWidth', function (this: HTMLElement) { return sizes.get(this)?.width ?? 0; });
  let viewport = 0;
  t.mock.getter(Element.prototype, 'clientWidth', function (this: Element) { return this === document.documentElement ? viewport : 0; });
  const make = (size: { width: number; height: number }) => { const el = document.createElement('div'); document.body.append(el); sizes.set(el, size); return el; };
  const status = make(STATUS); const audio = make(AUDIO); const voice = make(VOICE);
  const offStatus = registerFloatingControl('status', status); const offAudio = registerFloatingControl('audio', audio); const offVoice = registerFloatingControl('voice', voice);
  const host = document.createElement('div'); host.id = FEEDBACK_LAUNCHER_HOST_ID;
  const launcher = document.createElement('button'); launcher.className = 'launcher';
  launcher.setAttribute('style', 'position: fixed; bottom: 14px; right: 14px; width: 48px; height: 48px');
  host.attachShadow({ mode: 'open' }).append(launcher); sizes.set(launcher, { width: 48, height: 48 });
  t.after(() => { offStatus(); offAudio(); offVoice(); host.remove(); status.remove(); audio.remove(); voice.remove(); });

  measureFloatingControls();
  assert.equal(rootVar('--nexus-audio-right'), '12px');
  assert.equal(rootVar('--nexus-floating-bottom'), '170px');
  assert.equal(rootVar('--nexus-status-top'), '56px', 'anything else pinned bottom left sits above the status dock');
  assert.equal(document.documentElement.style.scrollPaddingBottom, '170px', 'focus scrolls targets clear of the stack');
  viewport = 1440;
  measureFloatingControls();
  assert.equal(rootVar('--nexus-audio-bottom'), '8px', 'a wide window puts everything on one row');
  assert.equal(rootVar('--nexus-floating-bottom'), '68px');
  viewport = 0;
  document.body.append(host);
  measureFloatingControls();
  assert.equal(rootVar('--nexus-audio-right'), '70px', 'the mini player steps left of the launcher once the shell injects it');
  assert.equal(rootVar('--nexus-status-right'), '70px');
  assert.equal(rootVar('--nexus-floating-overlay-bottom'), '116px');
  host.remove();
  offAudio();
  measureFloatingControls();
  assert.equal(rootVar('--nexus-voice-bottom'), '56px', 'the voice dock drops to the low slot when the audio is dismissed');
  assert.equal(rootVar('--nexus-audio-right'), '12px');
  assert.equal(rootVar('--nexus-status-right'), '12px');
  assert.equal(rootVar('--nexus-floating-bottom'), '110px');
  offStatus();
  measureFloatingControls();
  assert.equal(rootVar('--nexus-voice-bottom'), '8px', 'without the status dock the voice dock sits on the bottom row');
  assert.equal(rootVar('--nexus-status-top'), '8px');
});

test('the voice dock registers itself and takes its position from the plan', async t => {
  const module = await import('../../components/global-voice-dock');
  localStorage.clear(); setPathname('/');
  t.mock.method(globalThis, 'fetch', async (input: unknown) => String(input).includes('board') ? Response.json([]) : Response.json({ available: true }));
  t.mock.getter(HTMLElement.prototype, 'offsetHeight', function (this: HTMLElement) { return this.getAttribute('aria-label') === 'Global voice controls' ? 46 : 0; });
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  t.after(async () => { await act(async () => root.unmount()); host.remove(); });
  await act(async () => { root.render(React.createElement(module.GlobalVoiceDock)); await tick(); });
  const dock = host.querySelector('[aria-label="Global voice controls"]') as HTMLElement;
  assert.equal(dock.style.bottom, 'var(--nexus-voice-bottom, 3rem)');
  assert.equal(dock.style.right, 'var(--nexus-voice-right, 0.75rem)');
  assert.doesNotMatch(dock.className, /\bbottom-12\b|\bright-3\b/);
  assert.equal(measureFloatingControls().reserve, 8 + 46 + 8, 'the mounted dock is counted');
  await act(async () => root.unmount());
  assert.equal(measureFloatingControls().reserve, 8, 'and released on unmount');
});

test('the review page keeps Finish review above the floating controls on desktop, phone and at every display scale', () => {
  const review = readFileSync(new URL('../../components/document-review/document-review.tsx', import.meta.url), 'utf8');
  const sticky = review.match(/"sticky top-\[var\(--review-rail-top,6rem\)\] [^"]*"/g) ?? [];
  assert.equal(sticky.length, 1, 'the rails stick where they start, below the measured header');
  assert.match(sticky[0], /max-h-\[max\(8rem,calc\(100vh\/var\(--nexus-display-scale,1\)-var\(--review-rail-top,6rem\)-var\(--nexus-floating-bottom,6rem\)\)\)\]/);
  assert.equal((review.match(/className=\{`\$\{railPosition\} /g) ?? []).length, 2, 'outline and review rails share the position');
  // Short of 8rem between the header and the floating controls, the rails scroll with the page (QA round 1: 389px at 125% and 150%).
  assert.match(review, /root\.clientHeight \/ zoom - \(headerHeight \+ 1\.25 \* rem\) - reserve < 8 \* rem/);
  assert.match(review, /const railPosition = railsFlow\s+\? "\[&_\*\]:scroll-mt-\[var\(--review-rail-top,6rem\)\]"\s+: "sticky /);
  assert.match(review, /"--review-rail-top": `calc\(\$\{headerHeight\}px \+ 1\.25rem\)`/, 'rail top = header height + the grid padding above the rails');
  // The header sticks on desktop only: on a phone it is taller than the screen once it holds the brief, so it scrolls
  // away and a fixed bar on the floating controls' reserve keeps the navigator and the review one tap away (2026-10-24).
  assert.match(review, /<header ref=\{headerRef\} className="[^"]*\blg:sticky lg:top-0[^"]*"/);
  assert.doesNotMatch(review, /<header ref=\{headerRef\} className="sticky /, 'the header does not pin on a phone');
  // The pinned bar is slim: the brief opens the stage column and scrolls away; the rails measure the bar alone (task 3f8d291a).
  const header = review.slice(review.indexOf('<header ref={headerRef}'), review.indexOf('</header>'));
  assert.ok(header.length > 0, 'the header markup is found');
  assert.doesNotMatch(header, /HumanBriefBlock/, 'the brief is not inside the sticky header');
  assert.match(review, /<article className="min-w-0" data-stage="">[\s\S]{0,600}<HumanBriefBlock brief=\{brief\} compact collapsible="always" \/>/, 'the brief opens the stage');
  // A sticky rail cannot outlast its column: the columns reach over the footer to the reserve, so at the end of the page
  // the rails stay below the header instead of riding up under it.
  assert.equal((review.match(/<aside className="hidden lg:mb-\[calc\(var\(--review-rail-tail,0px\)\*-1\)\] lg:block">/g) ?? []).length, 2, 'both rail columns stretch to the reserve');
  assert.match(review, /"--review-rail-tail": `\$\{railsFlow \? 0 : railTail\}px`/, 'only sticky rails need the reach');
  assert.match(review, /setRailTail\(Math\.max\(0, Math\.round\(below \+ \(parseFloat\(getComputedStyle\(grid\)\.paddingBottom\) \|\| 0\) - reserve\)\)\)/);
  // Present this revision (display shell only) joins the header actions, which are 44px tap targets below lg.
  const present = readFileSync(new URL('../../components/presentation/presentation-controller.tsx', import.meta.url), 'utf8');
  const presentButton = present.slice(present.indexOf('export function PresentDocumentButton'), present.indexOf('Present this revision'));
  assert.match(presentButton, /<button type="button" className="[^"]*\bmax-lg:min-h-11\b/);
  assert.match(review, /data-back-link="">\s*\{\/\*[^*]*\*\/\}\s*<span className="truncate">/, 'the back link truncates inside a block, so the ellipsis shows');
  assert.match(review, /if \(gridRef\.current\) resize\?\.observe\(gridRef\.current\);/, 'the rail reach follows the grid, not only the body');
  assert.match(review, /data-phone-bar=""/);
  assert.match(review, /className="fixed inset-x-0 z-\[60\] [^"]*lg:hidden" style=\{\{ bottom: "var\(--nexus-floating-bottom, 0px\)" \}\}/, 'the phone bar sits on the reserve, above the status and voice docks');
  assert.match(review, /max-lg:pb-20 lg:grid/, 'the content ends above the phone bar');
  for (const marker of ['data-composer-sheet=""', 'data-review-drawer=""']) {
    const line = review.split('\n').find(l => l.includes(marker)) ?? '';
    assert.match(line, /pb-\[max\([\d.]+rem,var\(--nexus-floating-overlay-bottom,0px\)\)\]/, `${marker} pads past the mini player and launcher`);
  }
  // Under body zoom a bare vh is the window height times the scale: a bottom sheet would push its close button off the top.
  assert.doesNotMatch(review, /max-h-\[\d+vh\]|max-h-\[calc\(100vh-/);
  const layout = readFileSync(new URL('../../app/layout.tsx', import.meta.url), 'utf8');
  assert.match(layout, /paddingBottom: 'max\(7rem, var\(--nexus-floating-bottom, 0px\)\)'/, 'page ends scroll past the stack');
  const cortex = readFileSync(new URL('../../components/cortex-provider.tsx', import.meta.url), 'utf8');
  assert.match(cortex, /ref=\{floatingControlRef\("audio"\)\}/);
  assert.doesNotMatch(cortex, /fixed bottom-4 right-4 z-\[90\]/, 'the mini player no longer has its own fixed corner');
  // The status dock replaced the full-width ticker (task 488d899a): it registers for the plan, sits where the plan
  // assumes and stops short of the launcher; the Displays button of the display shell stands just above it.
  const dock = readFileSync(new URL('../../components/status-dock.tsx', import.meta.url), 'utf8');
  assert.match(dock, /ref=\{floatingControlRef\("status"\)\}/);
  assert.match(dock, /style=\{\{ left: FLOATING_EDGE, bottom: FLOATING_GAP \}\}/);
  assert.match(dock, /max-w-\[min\(40rem,calc\(100vw\/var\(--nexus-display-scale,1\)-0\.75rem-var\(--nexus-status-right,0\.75rem\)\)\)\]/);
  assert.match(layout, /<StatusDock \/>/);
  assert.doesNotMatch(layout, /EventTicker|event-ticker/, 'the ticker is gone from every page');
  assert.match(present, /<button ref=\{floatingControlRef\('displays'\)\} type="button" [^\n]*?style=\{\{ bottom: 'var\(--nexus-status-top, 3rem\)' \}\} className="fixed left-4 /,
    'the Displays button registers for the plan, which keeps the mini player and the voice dock clear of it');
  // The dock's popovers grow up and left from the dock, so their limits follow where the plan put it.
  const bar = readFileSync(new URL('../../components/bridge/voice-command-bar.tsx', import.meta.url), 'utf8');
  const popovers = bar.match(/absolute right-0 bottom-full[^"]*/g) ?? [];
  assert.equal(popovers.length, 2);
  for (const popover of popovers) {
    assert.match(popover, /max-w-\[calc\(100vw\/var\(--nexus-display-scale,1\)-var\(--nexus-voice-right,0\.75rem\)-1\.5rem\)\]/);
    assert.match(popover, /max-h-\[calc\(100dvh\/var\(--nexus-display-scale,1\)-var\(--nexus-voice-bottom,3rem\)-5rem\)\]/);
  }
});
