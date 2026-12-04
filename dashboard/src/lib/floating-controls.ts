/**
 * Space planning for the controls that float over the bottom of every page.
 *
 * The status dock (bottom left: connection, alerts, event log, display size),
 * the audio mini player, the voice dock and (in the travel shell on https
 * pages) the Praxis feedback launcher (both bottom right) are fixed to the
 * foot of the page. Each was placed on its own once, so they stacked on top
 * of one another and over whatever the page had down there: on 2026-10-19
 * they hid "Finish review" at the bottom of the document review rail, and the
 * feedback launcher sat on the mini player's stop button (task 7fe1005f).
 *
 * The plan keeps the mini player and the voice dock on the bottom row beside
 * the status dock when the row has room for all of them, and puts them just
 * above it otherwise (as on a phone); it sets the voice dock beside the mini
 * player when the row has room (above it otherwise), steps either one left of
 * the feedback launcher when they would overlap it, keeps the status dock's
 * right end clear of the launcher, and publishes the height they take as CSS
 * variables so pages keep their own controls above them. In the display shells
 * a Displays button (presentation-controller.tsx) stands just above the status
 * dock; the mini player and the voice dock then go beside it when the row has
 * room and above it otherwise, and the reserve counts it.
 *
 *   --nexus-floating-bottom          bottom space covered by all of them
 *   --nexus-floating-overlay-bottom  the part that stays over sheets and drawers (mini player, launcher)
 *   --nexus-audio-bottom / -right, --nexus-voice-bottom / -right
 *   --nexus-status-right             room the status dock leaves on its right (the launcher's corner)
 *   --nexus-status-top               just above the status dock, for anything else pinned bottom left
 *
 * Until task 488d899a (2026-12-03) the bottom row was a full-width event
 * ticker; its alerts, event log and display size control moved to the status
 * dock and a task's live steps to its Tactical card.
 *
 * Values are CSS px in the zoomed body's own units (offset sizes and computed
 * insets), so they stay correct at every display scale. This module holds no
 * React components on purpose: root-layout modules must stay Fast Refresh
 * boundaries (see voice-dock-preferences.ts).
 */

export type FloatingControlKind = "status" | "audio" | "voice" | "displays";

export interface FloatingBox {
  width: number;
  height: number;
}

/** The feedback launcher's box, measured from its right and bottom edges. */
export interface LauncherBox extends FloatingBox {
  right: number;
  bottom: number;
}

/** The display shells' Displays button: pinned just above the status dock (at statusTop), `left` from the left edge. */
export interface DisplaysBox extends FloatingBox {
  left: number;
}

export interface FloatingPlan {
  audioBottom: number;
  audioRight: number;
  voiceBottom: number;
  voiceRight: number;
  /** Room the status dock leaves on its right: past the launcher when the two share rows, else the edge. */
  statusRight: number;
  /** Bottom offset just above the status dock (the gap alone without one). */
  statusTop: number;
  reserve: number;
  overlayReserve: number;
}

/** Space between stacked controls and above the last one; also the status dock's distance from the bottom. */
export const FLOATING_GAP = 8;
/** Distance of the stack from the right edge of the viewport, and of the status dock from the left edge. */
export const FLOATING_EDGE = 12;
/** The feedback widget's host element (vibeshiftai feedback-widget, injected by the travel shell). */
export const FEEDBACK_LAUNCHER_HOST_ID = "praxis-feedback-host";

export function planFloatingControls({
  status = null,
  audio = null,
  voice = null,
  launcher = null,
  displays = null,
  viewportWidth = 0,
}: {
  /** The status dock, fixed FLOATING_EDGE from the left and FLOATING_GAP from the bottom. */
  status?: FloatingBox | null;
  audio?: FloatingBox | null;
  voice?: FloatingBox | null;
  launcher?: LauncherBox | null;
  /** The display shells' Displays button, which stands on the status dock (bottom statusTop). */
  displays?: DisplaysBox | null;
  /** Layout width of the page: the right stack shares the status dock's row, and the voice dock the mini player's, only where the row has room, which saves height on short windows. */
  viewportWidth?: number;
}): FloatingPlan {
  const launcherTop = launcher ? launcher.bottom + launcher.height : 0;
  const clearOfLauncher = launcher ? launcher.right + launcher.width + FLOATING_GAP : FLOATING_EDGE;
  const overlapsLauncher = (bottom: number, height: number) =>
    !!launcher && bottom < launcherTop && launcher.bottom < bottom + height;
  const rightFor = (bottom: number, height: number) => (overlapsLauncher(bottom, height) ? clearOfLauncher : FLOATING_EDGE);

  /** The right stack with its lowest row at `row`; `boxes` holds each placed control's bottom, height and how far it extends from the right edge. */
  const stackFrom = (row: number) => {
    let next = row;
    const audioBottom = row;
    const audioRight = audio ? rightFor(audioBottom, audio.height) : FLOATING_EDGE;
    if (audio) next += audio.height + FLOATING_GAP;
    let voiceBottom = next;
    let voiceRight = voice ? rightFor(voiceBottom, voice.height) : FLOATING_EDGE;
    const besideAudio = audio ? audioRight + audio.width + FLOATING_GAP : 0;
    if (audio && voice && besideAudio + voice.width + FLOATING_EDGE <= viewportWidth) {
      voiceBottom = row;
      voiceRight = besideAudio;
      next = row + Math.max(audio.height, voice.height) + FLOATING_GAP;
    } else if (voice) {
      next += voice.height + FLOATING_GAP;
    }
    const boxes: { bottom: number; height: number; reach: number }[] = [];
    if (audio) boxes.push({ bottom: audioBottom, height: audio.height, reach: audioRight + audio.width });
    if (voice) boxes.push({ bottom: voiceBottom, height: voice.height, reach: voiceRight + voice.width });
    return { audioBottom, audioRight, voiceBottom, voiceRight, next, boxes };
  };

  // The left column, bottom up: the status dock, then the Displays button standing on it. Each band runs from its
  // bottom to the gap above its top and reaches `reach` from the left edge.
  const statusTop = status ? FLOATING_GAP + status.height + FLOATING_GAP : FLOATING_GAP;
  const bands: { bottom: number; top: number; reach: number }[] = [];
  if (status) bands.push({ bottom: FLOATING_GAP, top: statusTop, reach: FLOATING_EDGE + status.width });
  if (displays) bands.push({ bottom: statusTop, top: statusTop + displays.height + FLOATING_GAP, reach: displays.left + displays.width });
  // A control clears a band when it starts above the band, ends below it, or fits beside it with the gap between.
  const clears = (box: { bottom: number; height: number; reach: number }, band: { bottom: number; top: number; reach: number }) =>
    box.bottom >= band.top || box.bottom + box.height <= band.bottom || band.reach + FLOATING_GAP + box.reach <= viewportWidth;
  // The stack takes the lowest row where every control clears the left column: the status dock's row, the Displays
  // button's (on top of the dock), or above everything there. That includes a voice dock standing over the mini
  // player: it can be wider than the player and reach into the column of a dock whose controls wrapped.
  const rows = [FLOATING_GAP, ...bands.map(band => band.top)];
  const stack = rows.map(stackFrom).find(candidate => candidate.boxes.every(box => bands.every(band => clears(box, band))))
    ?? stackFrom(rows[rows.length - 1]);
  const leftTop = rows[rows.length - 1];

  const launcherReserve = launcher ? launcherTop + FLOATING_GAP : 0;
  const overlayReserve = Math.max(audio ? stack.audioBottom + audio.height + FLOATING_GAP : 0, launcherReserve);
  return {
    audioBottom: stack.audioBottom,
    audioRight: stack.audioRight,
    voiceBottom: stack.voiceBottom,
    voiceRight: stack.voiceRight,
    statusRight: status ? rightFor(FLOATING_GAP, status.height) : FLOATING_EDGE,
    statusTop,
    reserve: Math.ceil(Math.max(stack.next, leftTop, overlayReserve)),
    overlayReserve: Math.ceil(overlayReserve),
  };
}

export function floatingControlVariables(plan: FloatingPlan): Record<string, string> {
  const px = (n: number) => `${Math.ceil(n)}px`;
  return {
    "--nexus-floating-bottom": px(plan.reserve),
    "--nexus-floating-overlay-bottom": px(plan.overlayReserve),
    "--nexus-audio-bottom": px(plan.audioBottom),
    "--nexus-audio-right": px(plan.audioRight),
    "--nexus-voice-bottom": px(plan.voiceBottom),
    "--nexus-voice-right": px(plan.voiceRight),
    "--nexus-status-right": px(plan.statusRight),
    "--nexus-status-top": px(plan.statusTop),
  };
}

/** The launcher when it is on the page and anchored to the right; a left-hand launcher shares no space with the stack. */
export function measureFeedbackLauncher(doc: Document): LauncherBox | null {
  const launcher = doc.getElementById(FEEDBACK_LAUNCHER_HOST_ID)?.shadowRoot?.querySelector<HTMLElement>(".launcher");
  if (!launcher || !launcher.isConnected || !launcher.offsetWidth) return null;
  const style = doc.defaultView?.getComputedStyle(launcher);
  const right = parseFloat(style?.right ?? "");
  const bottom = parseFloat(style?.bottom ?? "");
  const left = parseFloat(style?.left ?? "");
  if (!Number.isFinite(right) || !Number.isFinite(bottom) || (Number.isFinite(left) && left < right)) return null;
  return { right, bottom, width: launcher.offsetWidth, height: launcher.offsetHeight };
}

const controls = new Map<FloatingControlKind, HTMLElement>();
const refs = new Map<FloatingControlKind, (el: HTMLElement | null) => (() => void) | undefined>();
let resizeObserver: ResizeObserver | null = null;
let started = false;
let frame = 0;

/** Measure the registered controls and the launcher now and publish the plan. */
export function measureFloatingControls(doc: Document = document): FloatingPlan {
  if (frame) {
    doc.defaultView?.cancelAnimationFrame(frame);
    frame = 0;
  }
  // scrollWidth: a dock squeezed by its max-width still reports the room it needs.
  const box = (kind: FloatingControlKind): FloatingBox | null => {
    const el = controls.get(kind);
    return el && el.isConnected && el.offsetHeight ? { width: Math.max(el.offsetWidth, el.scrollWidth), height: el.offsetHeight } : null;
  };
  // The Displays button's left inset, a computed length in the same units as its offset size.
  const displaysBox = box("displays");
  const displaysLeft = displaysBox ? parseFloat(doc.defaultView?.getComputedStyle(controls.get("displays")!).left ?? "") : NaN;
  // Offset sizes are in the zoomed body's units; the viewport is not, so divide it by the display scale.
  const zoom = parseFloat(doc.defaultView?.getComputedStyle(doc.body).zoom ?? "") || 1;
  const plan = planFloatingControls({
    status: box("status"),
    audio: box("audio"),
    voice: box("voice"),
    launcher: measureFeedbackLauncher(doc),
    displays: displaysBox ? { ...displaysBox, left: Number.isFinite(displaysLeft) ? displaysLeft : FLOATING_EDGE } : null,
    viewportWidth: doc.documentElement.clientWidth / zoom,
  });
  const root = doc.documentElement.style;
  for (const [name, value] of Object.entries(floatingControlVariables(plan))) {
    if (root.getPropertyValue(name) !== value) root.setProperty(name, value);
  }
  // Focus and scrollIntoView keep their target above the stack. The page scroller is outside the body zoom, so window px.
  const padding = `${Math.ceil(plan.reserve * zoom)}px`;
  if (root.scrollPaddingBottom !== padding) root.scrollPaddingBottom = padding;
  return plan;
}

function schedule() {
  if (frame || typeof window === "undefined") return;
  frame = window.requestAnimationFrame(() => {
    frame = 0;
    measureFloatingControls();
  });
}

function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  if (typeof ResizeObserver !== "undefined") resizeObserver = new ResizeObserver(schedule);
  // The travel shell adds the launcher's host to <body> after load, and PraxisFeedback.hide() removes it; the display
  // scale arrives as a style property on <body> and changes the viewport's width in body units.
  new MutationObserver(schedule).observe(document.body, { childList: true, attributes: true, attributeFilter: ["style"] });
  window.addEventListener("resize", schedule);
}

/** Track one floating control's size for the plan; returns the matching unregister. */
export function registerFloatingControl(kind: FloatingControlKind, el: HTMLElement): () => void {
  start();
  controls.set(kind, el);
  resizeObserver?.observe(el);
  schedule();
  return () => {
    if (controls.get(kind) === el) controls.delete(kind);
    resizeObserver?.unobserve(el);
    schedule();
  };
}

/** A stable ref callback (React 19 runs its returned cleanup on detach), so re-renders do not re-register. */
export function floatingControlRef(kind: FloatingControlKind) {
  let ref = refs.get(kind);
  if (!ref) {
    ref = (el: HTMLElement | null) => (el ? registerFloatingControl(kind, el) : undefined);
    refs.set(kind, ref);
  }
  return ref;
}
