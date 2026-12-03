/**
 * DispatchFlightDeck: the layer above the home page's stations that carries a
 * dispatch from the Tactical board to the Ops map.
 *
 * It wraps the station grid, watches the dispatch lifecycle through the one
 * tracker in lib/dispatch-flights.ts, and tells the stations beneath it what
 * Praxis is preparing (context). When a dispatch launches it draws one
 * particle with a tail: out of the task's row on Tactical, across to the Ops
 * hub, then along the hub's own wire to the executor that holds the run and
 * down that executor's branch to the new run node. Tactical is on the left and
 * the hub on the left of Ops, with the executors to its right, so the whole
 * path runs left to right. The Ops wires are read back
 * from the map's SVG (dispatch-map.tsx), so the particle follows the lines
 * that are on screen, at any width.
 *
 * Every launch leaves from a row of its own task: a launch seen without its
 * preparation is given that row first, and the flight starts once the row is
 * on the page. When the row and the hub cannot be seen together (a phone,
 * where the stations stack), the flight is the short version: a lift-off at
 * the row, then an entry at the hub beside a tag naming the task (with its
 * slot tag, when it has a number today), each inside the screen; from the hub
 * on it is the same.
 *
 * What starts a flight, and why it starts once, is in lib/dispatch-flights.ts.
 * Nothing here runs on a timer: a flight begins on a launch the tracker
 * reports, and each leg begins when the one before it finishes.
 *
 * Under prefers-reduced-motion no particle is drawn. The state change is still
 * on screen: the task leaves "preparing for dispatch" on Tactical, its row
 * names the executor, and the run node appears under that executor on Ops.
 */
"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLiveBoardState } from "@/components/live-board-state";
import { dispatchStateIsFresh, useDispatchState } from "@/hooks/use-dispatch-state";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { createDispatchFlightTracker, type DispatchFlight, type DispatchFlightTracker, type DispatchPrep } from "@/lib/dispatch-flights";
import { strikeHub } from "@/lib/hub-strike";
import { slotBadge, slotNumbersFrom } from "@/lib/slot-stage";
import { useBridgeActivity } from "./activity-provider";

interface FlightDeckValue {
  /**
   * Tasks Praxis is preparing to dispatch right now, and after them any task
   * whose particle is still leaving: its row stays where it was until the
   * particle has reached the hub, so the particle is seen leaving its task.
   */
  prep: readonly DispatchPrep[];
  /** Prep keys whose entrance has not played yet. */
  entering: ReadonlySet<string>;
  /** The row calls this when its entrance has played, so it never plays again. */
  settle: (key: string) => void;
  /** Board task ids a particle is leaving right now (the row's launch flash, and "launched" on a preparation row). */
  launching: ReadonlySet<string>;
}

const NONE: ReadonlySet<string> = new Set();
const EMPTY: FlightDeckValue = { prep: [], entering: NONE, settle: () => {}, launching: NONE };
const Context = createContext<FlightDeckValue>(EMPTY);

/** What the flight deck knows, for the stations inside it. Outside a deck: nothing is being prepared. */
export function useDispatchFlightDeck(): FlightDeckValue {
  return useContext(Context);
}

const without = (set: ReadonlySet<string>, key: string): ReadonlySet<string> => {
  if (!set.has(key)) return set;
  const next = new Set(set);
  next.delete(key);
  return next;
};

/** The Tactical row of a launch that was never seen in preparation: the same row a prepared run leaves from, already launched. */
const departureRow = (flight: DispatchFlight): DispatchPrep => ({
  key: `prep:${flight.runTaskId}`, runTaskId: flight.runTaskId, taskId: flight.taskId,
  // A run the registry gave no title falls back to the board task's title on the row.
  title: flight.title === flight.runTaskId ? null : flight.title,
  executor: flight.executor, stage: "preparing", since: null, review: flight.review, position: null,
});

export function DispatchFlightDeck({ className = "", children }: { className?: string; children: ReactNode }) {
  const deckRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<SVGSVGElement>(null);
  const trackerRef = useRef<DispatchFlightTracker | null>(null);
  /** Flight ids whose run the registry still lists as active; a particle waiting at the hub gives up when its run is gone. */
  const liveRuns = useRef<Set<string>>(new Set());
  const cancels = useRef<Set<() => void>>(new Set());
  /** Today's slot number per board task, from the last fresh dispatch answer; the short flight's tag carries it. */
  const slotNumbers = useRef<Map<string, number>>(new Map());
  const dispatch = useDispatchState();
  const { recentEvents } = useLiveBoardState();
  const { now } = useBridgeActivity();
  const reduced = useReducedMotion();
  const [prep, setPrep] = useState<readonly DispatchPrep[]>([]);
  const [entering, setEntering] = useState<ReadonlySet<string>>(NONE);
  const [launching, setLaunching] = useState<ReadonlySet<string>>(NONE);
  /** Preparation rows of dispatches that have launched and whose particle has not reached the hub yet. */
  const [departing, setDeparting] = useState<readonly DispatchPrep[]>([]);
  const lastPrep = useRef<readonly DispatchPrep[]>([]);
  /** Launches whose departure row has not been rendered yet. */
  const takeoff = useRef<DispatchFlight[]>([]);

  const { state, updatedAt, error } = dispatch;
  useEffect(() => {
    const tracker = (trackerRef.current ??= createDispatchFlightTracker());
    const executors = state?.executors;
    const runs = executors?.runs ?? [];
    // An answer can arrive after the activity provider's last one-second tick; judged against that older tick it would look future-dated, and so like a gap.
    const registryFresh = state != null && dispatchStateIsFresh({ updatedAt, error }, Math.max(now, Date.now()));
    slotNumbers.current = slotNumbersFrom(state, registryFresh);
    const result = tracker.observe({
      registryFresh,
      runs,
      queue: executors?.cliQueue ?? [],
      events: recentEvents.flatMap((e) => (e.type === "task.started" ? [{ type: e.type, at: e.at, taskId: e.taskId }] : [])),
    });
    liveRuns.current = new Set(runs.filter((r) => r.status === "active").map((r) => `${r.taskId}@${r.startedAt}`));
    const wasPreparing = lastPrep.current;
    lastPrep.current = result.prep;
    setPrep((prev) => (JSON.stringify(prev) === JSON.stringify(result.prep) ? prev : result.prep));
    // An entrance is motion; with reduced motion the row is simply there.
    if (result.arrivals.length && !reduced) setEntering((prev) => new Set([...prev, ...result.arrivals]));
    if (!result.launches.length || reduced) return;
    const deck = deckRef.current;
    const layer = layerRef.current;
    if (!deck || !layer) return;
    for (const flight of result.launches) {
      setLaunching((prev) => new Set([...prev, flight.taskId]));
      // Every launch leaves from a row of its own task. A launch seen without its preparation (the run went from
      // nothing to launched between two answers, or its task is not among the rows the board shows) gets that row now.
      const row = wasPreparing.find((entry) => entry.runTaskId === flight.runTaskId) ?? departureRow(flight);
      setDeparting((prev) => [...prev.filter((entry) => entry.key !== row.key), row]);
      takeoff.current.push(flight);
    }
  }, [state, updatedAt, error, recentEvents, now, reduced]);

  // A flight is measured from its task's row, so it starts in the commit that put that row on the page: the one
  // that rendered `departing` with it. Until then the launch waits here.
  useEffect(() => {
    const deck = deckRef.current;
    const layer = layerRef.current;
    if (!deck || !layer) return;
    const ready = takeoff.current.filter((flight) => departing.some((row) => row.runTaskId === flight.runTaskId));
    if (!ready.length) return;
    takeoff.current = takeoff.current.filter((flight) => !ready.includes(flight));
    for (const flight of ready) {
      // A flight can end before runFlight returns (nothing to fly to), so the handle is filled in afterwards.
      const handle: { cancel: (() => void) | null; done: boolean } = { cancel: null, done: false };
      handle.cancel = runFlight(deck, layer, flight, {
        onLeft: () => {
          setLaunching((prev) => without(prev, flight.taskId));
          setDeparting((prev) => (prev.some((entry) => entry.runTaskId === flight.runTaskId) ? prev.filter((entry) => entry.runTaskId !== flight.runTaskId) : prev));
        },
        isLive: () => liveRuns.current.has(flight.id),
        slotNumber: () => slotNumbers.current.get(flight.taskId) ?? null,
        onDone: () => { handle.done = true; if (handle.cancel) cancels.current.delete(handle.cancel); },
      });
      if (!handle.done) cancels.current.add(handle.cancel);
    }
  }, [departing]);

  // Reduced motion switched on mid-flight, or the deck leaving the page: stop every particle.
  useEffect(() => {
    if (!reduced) return;
    takeoff.current = [];
    for (const cancel of [...cancels.current]) cancel();
    setEntering(NONE);
    setLaunching(NONE);
    setDeparting([]);
  }, [reduced]);
  useEffect(() => {
    const running = cancels.current;
    return () => { for (const cancel of [...running]) cancel(); };
  }, []);

  const settle = useCallback((key: string) => setEntering((prev) => without(prev, key)), []);
  const value = useMemo(() => {
    // A task dispatched again while its last particle is still leaving is shown once, as being prepared.
    const leaving = departing.filter((row) => !prep.some((entry) => entry.key === row.key));
    return { prep: leaving.length ? [...prep, ...leaving] : prep, entering, settle, launching };
  }, [prep, departing, entering, settle, launching]);

  return (
    <Context.Provider value={value}>
      <div ref={deckRef} className={`dispatch-flight-deck ${className}`}>
        {children}
        <svg ref={layerRef} className="dispatch-flight-layer" aria-hidden="true" />
      </div>
    </Context.Provider>
  );
}

// ── The particle ─────────────────────────────────────────────────────────────

interface Point { x: number; y: number }

const SVG_NS = "http://www.w3.org/2000/svg";
/** Head colours: a building run is the Ops map's cyan, a review run its violet (dispatch-map.tsx, ROLE_COLOR), one step lighter so the head reads over the wire. */
const FLIGHT_COLOR = { building: "#67e8f9", reviewing: "#c4b5fd" } as const;
/**
 * Design timings, chosen by eye: fast enough to read as a shot, slow enough to
 * follow. The legs are timed by their length, inside a floor and a ceiling.
 * With Tactical on the left and the Ops hub on the left of its map, the
 * crossing on the 1440px desktop is short (about 120px, from the row's right
 * edge to the hub), so it runs at its floor.
 */
const CROSS = { msPerPx: 1.7, minMs: 650, maxMs: 1500, easing: "cubic-bezier(.5,0,.9,.6)" } as const;
/**
 * The divert is slower per pixel: it runs along a wire the eye is meant to
 * trace. Its floor is 700ms because the wire to the nearest executor is short
 * now (about 160px on the desktop) and was over too quickly at the earlier 520ms.
 */
const DIVERT = { msPerPx: 3.2, minMs: 700, maxMs: 1500, easing: "cubic-bezier(.2,.6,.3,1)" } as const;
/**
 * The short flight's two legs (lift-off at the row, entry at the hub). Each is
 * at most 120px: longer than the 90px tail, so the whole particle is seen, and
 * no longer than the stretch between the hub and the first executor's mark on
 * a stacked map (124px at 390px wide), so the entry starts above the runs. The
 * tag lies over that mark for the half second it is shown. Slower per pixel
 * than the crossing, because a leg this short would otherwise be over in a blink.
 */
const SHORT_LEG_PX = 120;
const SHORT = { msPerPx: 4, minMs: 360, maxMs: 520, easing: "cubic-bezier(.4,0,.8,.7)" } as const;
/** The tag comes up quickly, before the particle has moved far; it goes out with the strike's ring. */
const TAG_FADE_MS = 160;
/** Length of the tail in px, and the three strokes that fade it out behind the head. */
const TAIL_PX = 90;
const TAIL_STROKES = [
  { length: TAIL_PX, width: 1.5, opacity: 0.25 },
  { length: TAIL_PX * 0.55, width: 2.25, opacity: 0.5 },
  { length: TAIL_PX * 0.22, width: 3, opacity: 0.95 },
] as const;
/** Share of a leg's time the head needs to reach the end; the rest lets the tail run in behind it. */
const HEAD_SHARE = 0.8;
const BURST_MS = 520;

function svg<K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const escapeAttr = (value: string) => value.replace(/["\\]/g, "\\$&");

/**
 * Draw one flight. Returns a function that stops it and removes what it drew.
 * `onLeft` fires when the particle has left the Tactical row (or never could),
 * `onDone` when nothing of the flight is left on screen.
 */
function runFlight(
  deck: HTMLElement,
  layer: SVGSVGElement,
  flight: DispatchFlight,
  hooks: { onLeft: () => void; isLive: () => boolean; slotNumber: () => number | null; onDone: () => void },
): () => void {
  const group = svg("g", { class: "dispatch-flight", "data-flight": flight.id, "data-executor": flight.executor });
  group.style.color = flight.review ? FLIGHT_COLOR.reviewing : FLIGHT_COLOR.building;
  const animations = new Set<Animation>();
  let observer: MutationObserver | null = null;
  /** The short flight's label at the hub; it lives on the deck, beside the layer. */
  let tag: HTMLElement | null = null;
  let finished = false;
  let left = false;
  const leave = () => { if (!left) { left = true; hooks.onLeft(); } };
  const finish = () => {
    if (finished) return;
    finished = true;
    observer?.disconnect();
    for (const animation of animations) animation.cancel();
    group.remove();
    tag?.remove();
    leave();
    hooks.onDone();
  };

  const map = deck.querySelector<HTMLElement>(".dispatch-map");
  // No Ops map on the page, or a browser without the Web Animations API: there is nothing to fly to or with.
  if (!map || typeof group.animate !== "function") { finish(); return finish; }
  layer.append(group);

  const deckBox = () => deck.getBoundingClientRect();
  /** Offset of the map's own coordinate system (its wires are drawn in it) inside the deck. */
  const mapOffset = (): Point => {
    const d = deckBox();
    const m = map.getBoundingClientRect();
    return { x: m.left + map.clientLeft - d.left, y: m.top + map.clientTop - d.top };
  };
  const hubPoint = (): Point | null => {
    const spoke = map.querySelector<SVGPathElement>('path[data-wire="spoke"]');
    const offset = mapOffset();
    if (spoke) { const p = spoke.getPointAtLength(0); return { x: p.x + offset.x, y: p.y + offset.y }; }
    // Before the map has measured its wires: the centre of the hub's main ring, from its own drawing.
    const hubSvg = map.querySelector<SVGSVGElement>(".dispatch-hub > svg");
    const ring = hubSvg?.querySelector("circle");
    if (!hubSvg || !ring) return null;
    const box = hubSvg.getBoundingClientRect();
    const view = hubSvg.viewBox.baseVal;
    const d = deckBox();
    return {
      x: box.left - d.left + box.width * (ring.cx.baseVal.value / view.width),
      y: box.top - d.top + box.height * (ring.cy.baseVal.value / view.height),
    };
  };

  /**
   * Animate a tailed particle along `d` (in the group's coordinates). `onHead` fires when the head reaches the end.
   * `anchor` is where the path's own origin lies in the deck. Given as a function, it is read again on every frame,
   * so a leg drawn in the Ops map's coordinates stays on the map's wires when the map moves under it (stacked,
   * Tactical is above Ops, and its height changes as the launched task changes lane).
   */
  const fly = (d: string, anchor: Point | (() => Point), timing: { msPerPx: number; minMs: number; maxMs: number; easing: string }, onHead: (end: Point) => void) => {
    let offset = typeof anchor === "function" ? anchor() : anchor;
    const leg = svg("g", { transform: `translate(${offset.x} ${offset.y})` });
    if (typeof anchor === "function" && typeof requestAnimationFrame === "function") {
      const follow = () => {
        if (finished || !leg.isConnected) return;
        const now = anchor();
        if (now.x !== offset.x || now.y !== offset.y) { offset = now; leg.setAttribute("transform", `translate(${now.x} ${now.y})`); }
        requestAnimationFrame(follow);
      };
      requestAnimationFrame(follow);
    }
    const probe = svg("path", { d, fill: "none" });
    leg.append(probe);
    group.append(leg);
    const length = probe.getTotalLength();
    const end = probe.getPointAtLength(length);
    probe.remove();
    const headMs = clamp(length * timing.msPerPx, timing.minMs, timing.maxMs);
    const totalMs = headMs / HEAD_SHARE;
    // Longer than the path plus the tail, so the pattern never comes round a second time.
    const gap = length + TAIL_PX + 10;
    const tails: Animation[] = [];
    for (const stroke of TAIL_STROKES) {
      // The pattern starts with an empty dash so every stroke ends at the same head position.
      const path = svg("path", {
        d, fill: "none", stroke: "currentColor", "stroke-width": stroke.width, "stroke-opacity": stroke.opacity,
        "stroke-dasharray": `0 ${TAIL_PX - stroke.length} ${stroke.length} ${gap}`, "stroke-dashoffset": TAIL_PX, class: "dispatch-flight-tail",
      });
      leg.append(path);
      const animation = path.animate([
        { strokeDashoffset: `${TAIL_PX}px`, easing: timing.easing },
        { strokeDashoffset: `${TAIL_PX - length}px`, offset: HEAD_SHARE, easing: "linear" },
        { strokeDashoffset: `${-length}px` },
      ], { duration: totalMs, fill: "forwards" });
      animations.add(animation);
      tails.push(animation);
    }
    // The head: a dash of no length with round caps is a dot, and it rides the same path.
    const head = svg("path", {
      d, fill: "none", stroke: "#f8fafc", "stroke-width": 5, "stroke-linecap": "round",
      "stroke-dasharray": `0.01 ${gap}`, "stroke-dashoffset": 0, class: "dispatch-flight-head",
    });
    leg.append(head);
    const headAnimation = head.animate([{ strokeDashoffset: "0px" }, { strokeDashoffset: `${-length}px` }], { duration: headMs, easing: timing.easing, fill: "forwards" });
    animations.add(headAnimation);
    headAnimation.onfinish = () => {
      if (finished) return;
      head.remove();
      onHead({ x: end.x + offset.x, y: end.y + offset.y });
    };
    // The leg is gone once its tail has run in (the tails share one duration).
    return { drained: tails[0].finished.then(() => { leg.remove(); }, () => {}) };
  };

  /** A ring that opens and fades where the particle struck. */
  const burst = (at: Point, name: "strike" | "land") => {
    const ring = svg("circle", { cx: at.x, cy: at.y, r: name === "strike" ? 30 : 12, fill: "none", stroke: "currentColor", "stroke-width": 2, class: "dispatch-flight-burst", "data-burst": name });
    group.append(ring);
    const animation = ring.animate([{ transform: "scale(.2)", opacity: 0.95 }, { transform: "scale(1)", opacity: 0 }], { duration: BURST_MS, easing: "ease-out", fill: "forwards" });
    animations.add(animation);
    return animation.finished.then(() => { ring.remove(); }, () => {});
  };

  const divert = (): boolean => {
    const wires = map.querySelector(`[data-wires="${escapeAttr(flight.executor)}"]`);
    const spoke = wires?.querySelector<SVGPathElement>('path[data-wire="spoke"]');
    if (!spoke) return false;
    const branch = wires?.querySelector<SVGPathElement>(`[data-run-wire="${escapeAttr(flight.runTaskId)}"] path[data-wire="run"]`);
    // The branch starts on the logo, where the spoke ends: joined, the two existing wires are one path.
    // Its opening move becomes a line to the same point, so the rest of its commands follow on unchanged.
    const d = `${spoke.getAttribute("d")}${branch ? ` ${(branch.getAttribute("d") ?? "").replace(/^\s*M/, "L")}` : ""}`;
    group.dataset.phase = "divert";
    const { drained } = fly(d, mapOffset, DIVERT, (end) => {
      group.dataset.phase = "landed";
      void Promise.all([burst(end, "land"), drained]).then(finish);
    });
    return true;
  };

  const strike = (at: Point) => {
    leave();
    strikeHub();
    void burst(at, "strike");
    if (divert()) return;
    // The executor's wire is not on the map yet: wait at the hub rather than guess a lane.
    group.dataset.phase = "holding";
    const hold = svg("circle", { cx: at.x, cy: at.y, r: 7, fill: "currentColor", class: "dispatch-flight-hold module-breathe" });
    group.append(hold);
    const retry = () => {
      if (finished) return;
      if (!hooks.isLive()) { finish(); return; }
      if (divert()) { observer?.disconnect(); hold.remove(); }
    };
    observer = new MutationObserver(retry);
    observer.observe(map, { subtree: true, childList: true, attributes: true, attributeFilter: ["d", "data-wires", "data-run-wire"] });
  };

  const hub = hubPoint();
  if (!hub) { finish(); return finish; }
  // The task's own row: the one under "preparing for dispatch" (the deck renders it before a flight starts).
  // The board's core stands in only when the board is drawing no rows (still loading).
  const own = escapeAttr(flight.taskId);
  const origin = deck.querySelector<HTMLElement>(`[data-lane="prep"] [data-flight-origin="${own}"]`)
    ?? deck.querySelector<HTMLElement>(`[data-flight-origin="${own}"]`)
    ?? deck.querySelector<HTMLElement>('[data-flight-origin="board"]');
  if (!origin) {
    // No Tactical board on the page: the dispatch still reaches the hub and its executor.
    strike(hub);
    return finish;
  }
  const d0 = deckBox();
  const box = origin.getBoundingClientRect();
  const centre: Point = { x: box.left - d0.left + box.width / 2, y: box.top - d0.top + box.height / 2 };
  // Leave from the edge of the row that faces the hub: its right edge when the stations sit side by side (Tactical
  // is on the left), its lower edge when they stack (Tactical is above).
  const sideways = Math.abs(centre.x - hub.x) > Math.abs(centre.y - hub.y);
  const from: Point = sideways
    ? { x: centre.x + (hub.x < centre.x ? -1 : 1) * box.width / 2, y: centre.y }
    : { x: centre.x, y: centre.y + (hub.y < centre.y ? -1 : 1) * box.height / 2 };
  const round = (n: number) => Math.round(n * 10) / 10;
  const screen = { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight };
  const onScreen = (p: Point) => p.x + d0.left >= 0 && p.x + d0.left <= screen.width && p.y + d0.top >= 0 && p.y + d0.top <= screen.height;

  if (onScreen(from) && onScreen(hub)) {
    // The row and the hub are on screen together: one crossing, from the one to the other.
    const mid: Point = { x: (from.x + hub.x) / 2, y: (from.y + hub.y) / 2 };
    const crossing = sideways
      ? `M${round(from.x)} ${round(from.y)} C${round(mid.x)} ${round(from.y)} ${round(mid.x)} ${round(hub.y)} ${round(hub.x)} ${round(hub.y)}`
      : `M${round(from.x)} ${round(from.y)} C${round(from.x)} ${round(mid.y)} ${round(hub.x)} ${round(mid.y)} ${round(hub.x)} ${round(hub.y)}`;
    group.dataset.phase = "crossing";
    fly(crossing, { x: 0, y: 0 }, CROSS, strike);
    return finish;
  }

  // The short version, for a screen that cannot show the row and the hub together (a phone, where the stations
  // stack, or a board scrolled apart). A crossing drawn there would enter from outside the screen with nothing to
  // say whose it is. Instead each end plays where it can be seen: the particle lifts off its row and fades, then
  // arrives at the hub from a short way out, in the direction of the row, under a tag that names the task. From the
  // hub on it is the same flight: the strike, the executor's wire, the run node.
  const span = Math.hypot(hub.x - from.x, hub.y - from.y);
  const toward: Point = span ? { x: (hub.x - from.x) / span, y: (hub.y - from.y) / span } : { x: 0, y: -1 };
  /** How far a leg may run from `p` along `dir`: its design length, half the way at most, and never off a screen that shows `p`. */
  const reach = (p: Point, dir: Point) => {
    const edge = (at: number, step: number, size: number) => (step > 0 ? (size - at) / step : step < 0 ? at / -step : Infinity);
    const room = onScreen(p) ? Math.min(edge(p.x + d0.left, dir.x, screen.width), edge(p.y + d0.top, dir.y, screen.height)) : Infinity;
    return Math.max(0, Math.min(SHORT_LEG_PX, span / 2, room));
  };
  const line = (a: Point, b: Point) => `M${round(a.x)} ${round(a.y)} L${round(b.x)} ${round(b.y)}`;
  const away: Point = { x: -toward.x, y: -toward.y };
  const entryReach = reach(hub, away);
  const enter = () => {
    group.dataset.phase = "entry";
    // The hub as it is now: the lift-off has played since the flight was planned.
    const hubNow = hubPoint() ?? hub;
    const entryFrom: Point = { x: hubNow.x + away.x * entryReach, y: hubNow.y + away.y * entryReach };
    tag = document.createElement("div");
    tag.className = "dispatch-flight-tag";
    tag.setAttribute("aria-hidden", "true");
    tag.dataset.flightTag = flight.id;
    tag.style.color = group.style.color;
    const kind = document.createElement("span");
    kind.textContent = flight.review ? "QA dispatch" : "dispatch";
    const title = document.createElement("span");
    title.textContent = flight.title;
    tag.append(kind, title);
    // The task's slot tag, when it holds a number today, in the colour of the stage this dispatch puts it in
    // (in QA review, or working): the tag the run node on Ops and the row on Tactical wear.
    const number = hooks.slotNumber();
    if (number != null) {
      const badge = slotBadge(number, flight.review ? "review" : "working");
      const slot = document.createElement("span");
      slot.className = "dispatch-run-slot";
      slot.dataset.slotStage = badge.stage;
      slot.style.setProperty("--module-color", badge.color);
      slot.textContent = badge.tag;
      kind.after(slot);
    }
    deck.append(tag);
    // Beside the point the particle enters from, on the far side from the hub, and inside the deck.
    const above = entryFrom.y < hubNow.y;
    tag.style.left = `${round(clamp(entryFrom.x - tag.offsetWidth / 2, 8, Math.max(8, deck.clientWidth - tag.offsetWidth - 8)))}px`;
    tag.style.top = `${round(above ? entryFrom.y - tag.offsetHeight - 6 : entryFrom.y + 6)}px`;
    const shown = tag;
    animations.add(shown.animate([{ opacity: 0 }, { opacity: 1 }], { duration: TAG_FADE_MS, easing: "ease-out", fill: "forwards" }));
    fly(line(entryFrom, hubNow), { x: 0, y: 0 }, SHORT, (at) => {
      const fade = shown.animate([{ opacity: 1 }, { opacity: 0 }], { duration: BURST_MS, easing: "ease-in", fill: "forwards" });
      animations.add(fade);
      void fade.finished.then(() => { shown.remove(); }, () => {});
      strike(at);
    });
  };
  if (onScreen(from)) {
    const liftReach = reach(from, toward);
    group.dataset.phase = "liftoff";
    fly(line(from, { x: from.x + toward.x * liftReach, y: from.y + toward.y * liftReach }), { x: 0, y: 0 }, SHORT, enter);
  } else {
    enter();
  }
  return finish;
}
