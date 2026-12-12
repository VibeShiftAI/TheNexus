"use client";

import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import Link from "next/link";
import { ArrowUpRight, Clock, Cpu, Gavel, Landmark, Pause, X } from "lucide-react";
import { effectiveReferenceVoices, inAutoArbiterRotation, isAggregatorVoice, pinnableArbiterSeats, type ArbiterSeat, type CouncilArbiterState, type CouncilSessionSummary, type CouncilBench } from "@/lib/council";
import { formatDuration, gateStatusLabel, slotTag, type CliLaneView } from "@/lib/cli-lane";
import { taskActivityHref, type ActivityItem } from "@/lib/bridge-activity";
import type { DispatchStateResponse } from "./dispatch-station";
import type { ExecutorId } from "./executor-detail";
import { CapacityGateDetails } from "./capacity-gate";
import { ChatSessionCore } from "./chat-session-core";
import { deriveChatActivity, type ChatActivityView } from "@/lib/chat-activity";
import { activeModelName } from "@/lib/active-model";
import { ROLE_LABEL, UNKNOWN_MODEL, deriveProviderRuns, modelProvenance, providerTally, type OpsRunNode, type OpsRunRole } from "@/lib/ops-graph";
import { providerLogo } from "@/lib/provider-logos";
import { ProviderLogo } from "./provider-logo";
import { SlotStageTag } from "./slot-stage-tag";
import { slotBadge, type SlotBadge, type SlotLookup } from "@/lib/slot-stage";
import type { LocalRunRow } from "@/lib/local-activity";
import { MODEL_NOT_REPORTED, agentRunSentence, describeAgentRun, startedClock, type AgentRunLink, type AgentRunLookup, type AgentRunView } from "@/lib/agent-run";

/**
 * Providers with a fixed place in the reading order. `mark` is the glyph a
 * provider keeps when the repo holds no vendor logo for it (see
 * public/brand/NOTICE.md); the four named vendors draw their logo instead.
 */
const PROVIDER_STYLE = [
  { id: "antigravity", label: "Antigravity", mark: "A" },
  { id: "codex", label: "Codex", mark: "C" },
  { id: "claude-code", label: "Claude Code", mark: "✳" },
  { id: "openrouter", label: "OpenRouter", mark: "↗" },
] as const;
const PROVIDER_ORDER: readonly string[] = PROVIDER_STYLE.map(p => p.id);
const colorStyle = (color: string) => ({ "--module-color": color } as CSSProperties);

const ROLE_COLOR: Record<OpsRunRole, string> = {
  building: "#22d3ee",
  reviewing: "#a78bfa",
  council: "#fbbf24",
  agent: "#2dd4bf",
};
/** The local model: green while it serves a call, slate while it does not. */
const LOCAL_COLOR = { live: "#34d399", still: "#64748b" };

/** Logo edge in px. The octagonal chip it replaces was 35px (globals.css, .dispatch-chip before this change). */
const LOGO_PX = 20;
/** Corner radius of a branch wire where it turns off the trunk into a run node, in px. */
const WIRE_BEND_PX = 6;

/**
 * Trouble an executor is in, drawn on its logo now that the node carries no
 * status text: a ring and a corner badge (globals.css, .dispatch-logo[data-trouble]).
 * The words stay in the button's aria-label and title.
 */
type ProviderTrouble = "failed" | "suspended" | "delayed";
const TROUBLE_ICON: Record<ProviderTrouble, typeof X> = { failed: X, suspended: Pause, delayed: Clock };
/** The council seat's state on the logo's corner mark (globals.css, .dispatch-seat[data-council]). */
const COUNCIL_MARK: Record<string, string> = { "verdict writer": "writer", deliberating: "deliberating", reported: "reported", "council seat": "seat" };

export interface DispatchMapProps {
  view: CliLaneView;
  available: boolean;
  activeItems: ActivityItem[];
  /** Recent terminal results only; the owner expires them using the shared clock. */
  recentItems: ActivityItem[];
  council: CouncilSessionSummary | null;
  councilAvailable: boolean;
  bench?: CouncilBench | null;
  memory?: NonNullable<DispatchStateResponse["system"]>["memory"];
  /** `busy`: a local model call is in flight now. `rows`: the jobs and calls drawn under the node. */
  local: { summary: string; busy: boolean; rows?: LocalRunRow[] };
  arbiter?: CouncilArbiterState | null;
  onSetArbiter?: (seat: ArbiterSeat) => void;
  onInspect: (id: ExecutorId) => void;
  chat?: ChatActivityView;
  /**
   * The slot tag of a task or run id, coloured by the task's stage (hooks/use-slot-stages.ts): the lookup the
   * Tactical rows use, so a task wears one colour on both stations. Without it, or for a run it does not know, the
   * tag takes its stage from the run itself (see runSlot).
   */
  slotOf?: SlotLookup;
  /** Clock for the council seats' elapsed time; the run clocks arrive already derived on `view`. */
  now?: number;
  /**
   * Board names for the ids an agent run's purpose declares (a project's name,
   * a task's title), when the purpose itself carries none. Without it the
   * panel shows the declared ids.
   */
  agentLookup?: AgentRunLookup;
}

interface Point { x: number; y: number }
/** Where the nodes sit, in px from the map's top-left corner. Measured, because a provider's height follows its runs. */
interface Layout {
  hub: Point | null;
  council: Point | null;
  local: NodeLayout | null;
  providers: Record<string, NodeLayout>;
}
interface NodeLayout { logo: Point; runs: Record<string, Point> }

function sameLayout(a: Layout | null, b: Layout): boolean {
  return a != null && JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Hub to provider: leaves the hub sideways and lands on the logo level. The
 * curve never turns back on itself sideways (its x runs one way from the hub
 * to the logo), which is what lets a dispatch read left to right.
 */
function spokePath(hub: Point, logo: Point): string {
  return `M${hub.x} ${hub.y} C${logo.x} ${hub.y} ${hub.x} ${logo.y} ${logo.x} ${logo.y}`;
}

/**
 * Provider to one run node: straight down from the logo (the trunk), then
 * right into the node. The logo sits at the start of its row and the run list
 * is inset past it, so the wire only ever goes down and to the right.
 */
function branchPath(logo: Point, run: Point): string {
  const r = WIRE_BEND_PX;
  return `M${logo.x} ${logo.y} V${run.y - r} Q${logo.x} ${run.y} ${logo.x + r} ${run.y} H${run.x}`;
}

/**
 * The slot tag of a run or a queue entry. The lookup knows the task's stage;
 * when there is none, or it does not know this task, the entry itself says
 * enough: a queue entry is waiting for a lane, a run still dispatching is
 * being prepared, a review run is in QA review, any other run is working.
 */
function entrySlot(slotOf: SlotLookup | undefined, taskId: string | null, tag: string | null, own: SlotBadge["stage"]): SlotBadge | null {
  if (!tag) return null;
  return slotOf?.(taskId) ?? slotBadge(Number(tag.slice(1)), own);
}

/**
 * One topology, read left to right: the resource gate (the hub) on the left,
 * the providers in one column to its right, each provider's runs beneath it,
 * and the local model last in that column with its own work beneath it; council above. Work arrives at the hub from the Tactical board
 * on its left and goes on rightwards to an executor.
 */
export function DispatchMap({ view, available, activeItems, recentItems, council: reportedCouncil, councilAvailable, bench, memory, local, arbiter, onSetArbiter, onInspect, chat = deriveChatActivity({snapshot:null,local:null,conversationId:null,now:0}), slotOf, now = Date.now(), agentLookup }: DispatchMapProps) {
  const [capacityOpen, setCapacityOpen] = useState(false);
  const mapRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<Layout | null>(null);
  const council = councilAvailable ? reportedCouncil : null;
  const gate = view.gate;
  const mem = available && memory?.availPct != null ? Math.max(0, Math.min(100, memory.availPct)) : null;
  const working = available ? activeItems : [];
  const localBusy = available && local.busy;
  const localRows = available ? local.rows ?? [] : [];
  const localSummary = available ? local.summary : "Signal delayed";
  // A stale dispatch signal marks the local node as it marks every executor (ring and clock badge).
  const localTrouble: ProviderTrouble | null = available ? null : "delayed";
  const councilBusy = Boolean(council);
  const running = available ? gate.active : null;
  const limit = available ? gate.limit : null;
  const gateColor = !available ? "#64748b" : gate.burst === false || gate.saturated ? "#fbbf24" : "#22d3ee";
  const memColor = mem == null ? "#475569" : mem < 10 ? "#fb7185" : mem < 30 ? "#fbbf24" : "#34d399";
  const voices = council ? [...effectiveReferenceVoices(council.voices), ...council.voices.filter(isAggregatorVoice)] : [];
  const reported = voices.filter(v => v.status === "success").length;
  const providerIds = [...new Set([...view.executors.map(e => e.name), ...working.flatMap(r => r.executor ? [r.executor] : [])])];
  providerIds.sort((a, b) => {
    const rank = (id: string) => PROVIDER_ORDER.includes(id) ? PROVIDER_ORDER.indexOf(id) : PROVIDER_ORDER.length;
    return rank(a) - rank(b);
  });
  const displayVoices = council ? voices.map((v, i) => ({
    key: `${v.name}:${i}`, label: activeModelName(v.model) ?? [...(bench?.references ?? []), ...(bench ? [bench.aggregator] : [])].find(s => s.id === v.model)?.label ?? v.model ?? v.name,
    id: v.name, status: v.status, aggregator: isAggregatorVoice(v),
  })) : bench ? [...bench.references.map(v => ({key: v.id, id: v.id, label: v.label, status: "idle", aggregator: false})), {key: "aggregator", id: bench.aggregator.id, label: bench.aggregator.label, status: "idle", aggregator: true}] : [];
  const nodes = providerIds.map((id) => {
    const known = PROVIDER_STYLE.find(p => p.id === id);
    const p = {id, label: known?.label ?? view.executors.find(e => e.name === id)?.label ?? id, mark: known?.mark ?? id.slice(0, 1).toUpperCase()};
    const lane = view.executors.find(e => e.name === p.id);
    const seats = voices.filter(v => p.id === "openrouter" ? !v.name.startsWith("cli:") : v.name.match(/^cli:([\w-]+)/)?.[1] === p.id);
    // One child per live run: every registry run on this lane, every stream
    // item the registry has not listed yet, every sitting council seat.
    const runs = deriveProviderRuns({
      laneRuns: available ? lane?.runs ?? [] : [],
      streamRuns: working.filter(r => r.executor === p.id),
      seats,
      council: council ? { topic: council.topic, createdAt: council.createdAt } : null,
      now,
    });
    const speaking = seats.some(v => v.status === "running");
    const terminal = available ? recentItems.find(r => r.executor === p.id) : undefined;
    const work = runs.filter(r => r.role !== "council");
    const qa = work.some(r => r.role === "reviewing");
    const failed = lane?.suspended || (!work.length && terminal?.status === "failed");
    const color = failed ? "#fb7185" : qa ? "#a78bfa" : work.length ? "#22d3ee" : terminal?.channel === "qa" ? "#a78bfa" : terminal ? "#34d399" : speaking ? "#fbbf24" : "#64748b";
    // Same precedence as the status words below: a stale signal outranks what it last said.
    const trouble: ProviderTrouble | null = !available ? "delayed" : lane?.suspended ? "suspended" : failed ? "failed" : null;
    return { ...p, runs, work, lane, seats, speaking, terminal, qa, color, trouble, busy: runs.length > 0 };
  });

  // The wires follow the nodes: a provider is as tall as its run list, so the
  // drawing reads positions back from the laid-out DOM instead of assuming rows.
  const layoutKey = [...nodes.map(n => `${n.id}:${n.runs.map(r => r.key).join(",")}`), `local:${localRows.map(r => r.key).join(",")}`].join("|");
  useLayoutEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const measure = () => {
      const base = map.getBoundingClientRect();
      const at = (el: Element, fx: number, fy: number): Point => {
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.left - base.left - map.clientLeft + r.width * fx), y: Math.round(r.top - base.top - map.clientTop + r.height * fy) };
      };
      const one = (selector: string, fx: number, fy: number) => { const el = map.querySelector(selector); return el ? at(el, fx, fy) : null; };
      const node = (el: Element | null): NodeLayout | null => {
        const logo = el?.querySelector(".dispatch-logo");
        if (!el || !logo) return null;
        // A run is wired at the middle of its left edge; the trunk drops from the logo, in the inset the run list leaves under it.
        const runs: Record<string, Point> = {};
        for (const run of el.querySelectorAll<HTMLElement>("[data-run], [data-local-run]")) runs[run.dataset.run ?? run.dataset.localRun ?? ""] = at(run, 0, 0.5);
        return { logo: at(logo, 0.5, 0.5), runs };
      };
      const next: Layout = { hub: one(".dispatch-hub > svg", 0.5, 85 / 180), council: one(".dispatch-council-wrap", 0.5, 1), local: node(map.querySelector(".dispatch-local")), providers: {} };
      for (const el of map.querySelectorAll<HTMLElement>("[data-provider]")) {
        const placed = node(el);
        if (placed) next.providers[el.dataset.provider ?? ""] = placed;
      }
      setLayout(prev => sameLayout(prev, next) ? prev : next);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(map);
    for (const el of map.querySelectorAll("[data-provider], .dispatch-local, .dispatch-hub, .dispatch-council-wrap")) observer.observe(el);
    return () => observer.disconnect();
  }, [layoutKey]);

  const hub = layout?.hub ?? null;

  return (
    <div className="dispatch-map-frame">
    <div ref={mapRef} className="dispatch-map" data-live={available} data-runs={nodes.reduce((n, p) => n + p.runs.length, 0)}>
      <svg aria-hidden="true" className="dispatch-wires">
        <defs>
          <radialGradient id="dispatch-field"><stop stopColor="#164e63" stopOpacity=".24" /><stop offset="1" stopColor="#020617" stopOpacity="0" /></radialGradient>
          {/* The hub sits at the map's left edge now, so its field is cut at the map's own box instead of spilling over the station beside it. */}
          <clipPath id="dispatch-field-clip"><rect x="0" y="0" width="100%" height="100%" /></clipPath>
        </defs>
        {hub && <g clipPath="url(#dispatch-field-clip)">
          <ellipse cx={hub.x} cy={hub.y} rx="220" ry="140" fill="url(#dispatch-field)" />
          {[56, 88, 116].map(r => <ellipse key={r} cx={hub.x} cy={hub.y} rx={r * 1.45} ry={r} fill="none" stroke="#334155" strokeOpacity=".22" strokeDasharray="2 8" />)}
        </g>}
        {hub && nodes.map(n => {
          const at = layout?.providers[n.id];
          if (!at) return null;
          const spoke = spokePath(hub, at.logo);
          const councilFrom = layout?.council;
          return <g key={n.id} data-wires={n.id}>
            <path data-wire="spoke" d={spoke} fill="none" stroke={n.busy ? n.color : "#334155"} strokeOpacity={n.busy ? .7 : .55} strokeWidth={n.busy ? 1.5 : 1} />
            {n.busy && <path data-wire="spoke-flow" d={spoke} fill="none" stroke={n.color} strokeWidth="3" strokeDasharray="2 28" className="module-flow" />}
            {councilFrom && <path data-wire="council" d={`M${councilFrom.x} ${councilFrom.y} Q${at.logo.x} ${councilFrom.y} ${at.logo.x} ${at.logo.y - LOGO_PX}`} fill="none" stroke={n.speaking ? "#fbbf24" : "#334155"} strokeOpacity={n.speaking ? .6 : .2} strokeDasharray="3 7" className={n.speaking ? "module-flow" : undefined} />}
            {n.runs.map(run => {
              const to = at.runs[run.key];
              if (!to) return null;
              const d = branchPath(at.logo, to);
              // data-run-wire names the branch so the dispatch particle can follow it (dispatch-flight-deck.tsx).
              return <g key={run.key} data-run-wire={run.key}>
                <path data-wire="run" d={d} fill="none" stroke={ROLE_COLOR[run.role]} strokeOpacity=".55" strokeWidth="1" />
                <path data-wire="run-flow" d={d} fill="none" stroke={ROLE_COLOR[run.role]} strokeWidth="2.5" strokeLinecap="round" strokeDasharray="2 28" className="module-flow" />
              </g>;
            })}
          </g>;
        })}
        {/* The local model's spoke takes the same curve as an executor's, dashed so it does not read as a dispatch lane (no run is
            dispatched to it). Dash period 10: the shared module-flow keyframe moves a wire 60 units a cycle, so every flowing dash
            period must divide 60 or the loop jumps. */}
        {hub && layout?.local && <path data-wire="local" d={spokePath(hub, layout.local.logo)} fill="none" stroke={localBusy ? LOCAL_COLOR.live : "#334155"} strokeOpacity={localBusy ? .8 : .55} strokeWidth={localBusy ? 1.5 : 1} strokeDasharray="3 7" className={localBusy ? "module-flow" : undefined} />}
        {/* Its rows branch as an executor's runs do. Work flows only along the branch of a row with a call in flight. */}
        {layout?.local && localRows.map(row => {
          const to = layout.local?.runs[row.key];
          if (!layout.local || !to) return null;
          const d = branchPath(layout.local.logo, to);
          return <g key={row.key} data-local-run-wire={row.key}>
            <path data-wire="local-run" d={d} fill="none" stroke={row.live ? LOCAL_COLOR.live : LOCAL_COLOR.still} strokeOpacity=".55" strokeWidth="1" />
            {row.live && <path data-wire="local-run-flow" d={d} fill="none" stroke={LOCAL_COLOR.live} strokeWidth="2.5" strokeLinecap="round" strokeDasharray="2 28" className="module-flow" />}
          </g>;
        })}
      </svg>

      <div className="dispatch-council-wrap">
      <Link href="/council" className="dispatch-council group" data-active={councilBusy} title={council?.topic ?? "Open council sessions and full transcripts"}>
        <Landmark size={15} />
        <span>{!councilAvailable ? "Council signal delayed" : council ? council.phase === "deliberation" ? "Council deliberating" : council.phase === "setup" ? "Council convening" : "Council synthesizing" : "Council chamber"}</span>
        <span className="dispatch-quorum" aria-label={council ? `${reported} of ${voices.length} voices reported` : "Council standing by"}>
          {displayVoices.map((v, i) => <i key={i} data-status={v.status} />)}
        </span>
        <ArrowUpRight size={12} />
      </Link>
      <div className="dispatch-voices" aria-label="Council seats">
        {displayVoices.map(v => <Link key={v.key} href="/council" className="dispatch-voice" data-status={v.status} title={`${v.id}${v.aggregator ? " · verdict writer" : " · council reference"}${council ? ` · ${v.status}` : " · configured seat"}`}>
          {v.aggregator ? <Gavel size={10}/> : <span className="dispatch-voice-gem"/>}<span>{v.label}</span>
        </Link>)}
        {!displayVoices.length && <span className="text-[10px] text-slate-500">Council roster unavailable</span>}
      </div>
      </div>

      <div className="dispatch-column">
        {nodes.map(n => {
          const seatId = `cli:${n.id}` as ArbiterSeat;
          const pin = arbiter?.preference === seatId;
          const next = arbiter?.preference === "auto" && arbiter.next === seatId;
          const workLabel = !available ? "Signal delayed" : n.lane?.suspended ? "Suspended" : n.work.length ? providerTally(n.work) : n.terminal ? n.terminal.status === "failed" ? "Run failed" : n.terminal.channel === "qa" ? "Review recorded" : "Completed" : "Standing by";
          const councilLabel = n.seats.length ? n.seats.some(isAggregatorVoice) ? "verdict writer" : n.speaking ? "deliberating" : n.seats.every(v => v.status === "success") ? "reported" : "council seat" : null;
          // The node shows the logo alone, so the wire passes straight through
          // it; the name, status and council seat are spoken and on hover.
          const status = `${workLabel}${councilLabel ? `; council ${councilLabel}` : ""}`;
          const TroubleIcon = n.trouble ? TROUBLE_ICON[n.trouble] : null;
          return <div key={n.id} data-provider={n.id} data-active={n.busy} data-expanded={n.runs.length > 0} data-trouble={n.trouble ?? undefined} className="dispatch-provider" style={colorStyle(n.color)}>
            <button type="button" onClick={() => onInspect(n.id)} className="dispatch-provider-button" aria-label={`Inspect ${n.label}: ${status}`} title={`${n.label}: ${status}. Open ${n.label} runs and reports`}>
              <span className="dispatch-logo" data-vendor={providerLogo(n.id) != null} data-trouble={n.trouble ?? undefined}>
                {providerLogo(n.id) ? <ProviderLogo provider={n.id} size={LOGO_PX} /> : <span className="dispatch-logo-glyph" aria-hidden="true">{n.mark}</span>}
                {TroubleIcon && <span className="dispatch-logo-badge" data-trouble={n.trouble} aria-hidden="true"><TroubleIcon size={8} strokeWidth={3} /></span>}
                {/* The council seat caption became this corner mark: it costs no height, and its words are in the button's label and title. */}
                <span className="dispatch-seat" data-council={councilLabel ? COUNCIL_MARK[councilLabel] : undefined} aria-hidden="true">{councilLabel && (councilLabel === "verdict writer" ? <Gavel size={8} /> : <Landmark size={8} />)}</span>
              </span>
            </button>
            {/* A pin for each seat Praxis accepts (Antigravity since 2026-12-10); "auto" never hands the verdict to a seat outside its rotation, so that seat's title says who auto alternates. */}
            {arbiter && onSetArbiter && pinnableArbiterSeats(arbiter).includes(seatId) && <button type="button" className="dispatch-arbiter" data-selected={pin || next} aria-pressed={pin} aria-label={pin ? `Release ${n.label} arbiter pin` : `Pin ${n.label} as council arbiter`} title={inAutoArbiterRotation(arbiter, seatId) ? pin ? "Pinned verdict writer · click for auto rotation" : next ? "Next verdict writer · click to pin" : "Pin as verdict writer" : pin ? "Pinned verdict writer · click for auto rotation, which alternates Claude Code and Codex" : "Pin as verdict writer · auto rotation alternates Claude Code and Codex"} onClick={() => onSetArbiter(seatId)}><Gavel size={11} /></button>}
            {n.runs.length > 0 && <ul className="dispatch-runs" aria-label={`${n.label} runs`}>
              {n.runs.map(run => <li key={run.key}><RunNode run={run} provider={n.label} slot={entrySlot(slotOf, run.taskId, run.slot, run.phase === "dispatching" ? "preparing" : run.role === "reviewing" ? "review" : "working")} agentLookup={agentLookup} onOpen={() => onInspect(n.id)} /></li>)}
            </ul>}
          </div>;
        })}
        {/* The local model, drawn as an executor is: its logo alone, on a spoke from the hub, its summary spoken and on hover.
            It is not a dispatch lane: the arbiter cannot pin it, and its rows never count as CLI runs (data-runs, the lane readout). */}
        <div data-local="local-llm" data-active={localBusy} data-trouble={localTrouble ?? undefined} className="dispatch-provider dispatch-local" data-expanded={localRows.length > 0} style={colorStyle(localBusy ? LOCAL_COLOR.live : LOCAL_COLOR.still)}>
          <button type="button" onClick={() => onInspect("local-llm")} className="dispatch-provider-button" aria-haspopup="dialog" aria-label={`Inspect Local LLM: ${localSummary}`} title={`Local LLM: ${localSummary}. Open the local model inspector`}>
            <span className="dispatch-logo" data-vendor={providerLogo("local-llm") != null} data-trouble={localTrouble ?? undefined}>
              {providerLogo("local-llm") ? <ProviderLogo provider="local-llm" size={LOGO_PX} /> : <Cpu size={LOGO_PX - 4} aria-hidden="true" />}
              {localTrouble && <span className="dispatch-logo-badge" data-trouble={localTrouble} aria-hidden="true"><Clock size={8} strokeWidth={3} /></span>}
            </span>
          </button>
          {localRows.length > 0 && <ul className="dispatch-runs" aria-label="Local LLM work">
            {localRows.map(row => <li key={row.key}><LocalRunNode row={row} onOpen={() => onInspect("local-llm")} /></li>)}
          </ul>}
        </div>
      </div>

      <div className="dispatch-hub" style={colorStyle(gateColor)}>
        <svg viewBox="0 0 160 180" aria-hidden="true">
          <circle cx="80" cy="85" r="55" fill="#04111c" stroke="#164e63" strokeWidth=".5" />
          <circle cx="80" cy="85" r="43" fill="none" stroke={gateColor} strokeOpacity=".25" strokeDasharray="1 5" />
          <circle cx="80" cy="85" r="57" fill="none" stroke="#1e293b" strokeWidth="5" />
          {limit != null && limit > 0 && Array.from({length: limit}, (_, i) => <circle key={i} cx="80" cy="85" r="57" fill="none" stroke={i < (running ?? 0) ? "#67e8f9" : gateColor} strokeOpacity={i < (running ?? 0) ? 1 : .25} strokeWidth="5" strokeLinecap="round" strokeDasharray={`${Math.max(1, 358 / limit - Math.min(12, 358 / limit * .4))} 358`} transform={`rotate(${-90 + i * 360 / limit} 80 85)`} className={i < (running ?? 0) ? "module-breathe" : undefined} />)}
          <circle cx="80" cy="85" r="70" fill="none" stroke="#1e293b" strokeWidth="2" strokeDasharray="330 440" transform="rotate(135 80 85)" />
          <circle cx="80" cy="85" r="70" fill="none" stroke={memColor} strokeWidth="2.5" strokeLinecap="round" strokeDasharray={`${330 * (mem ?? 0) / 100} 440`} transform="rotate(135 80 85)" />
        </svg>
        <ChatSessionCore chat={chat}/>
        <button type="button" className="dispatch-capacity-readout" onClick={() => setCapacityOpen(true)} aria-haspopup="dialog" aria-expanded={capacityOpen} aria-label={`Inspect executor capacity: ${limit ?? "unknown"} at a time. ${available ? gateStatusLabel(gate) : "Signal delayed"}`}>
          <span>{running ?? "—"}/{limit ?? "—"} lanes · {!available ? "delayed" : gate.burst ? "burst" : limit === 1 ? "serial" : "capacity"}</span>
          <span style={{color:memColor}}>{mem != null ? `${Math.round(mem)}% memory free` : "Memory unreported"}</span>
        </button>
      </div>

      <div className="dispatch-queue" aria-label="Dispatch queue">
        {!available ? <span className="text-slate-500">Dispatch signal delayed — showing last known capacity in details.</span> : <>
          {view.stalledCount > 0 && <Link href="/ops" className="text-rose-300">{view.stalledCount} stalled · inspect</Link>}
          {!view.queue.length && !view.stalledCount && <span className="text-slate-600">Dispatch queue clear</span>}
          {view.queue.slice(0, 2).map(q => { const slot = entrySlot(slotOf, q.taskId, slotTag(q.slotNumber), "waiting"); return <Link key={q.position} href={q.taskId ? taskActivityHref(q.taskId) : "/ops"} title={`${q.executorLabel ?? "Executor pending"} · waiting ${formatDuration(q.waitingMs) ?? "unknown"}`}><span className="text-cyan-400">{String(q.position).padStart(2, "0")}</span>{slot && <SlotStageTag badge={slot} />}<span className="truncate">{q.title ?? "Queued work"}</span><span className="shrink-0 text-slate-500">{formatDuration(q.waitingMs)}</span></Link>; })}
          {view.queue.length > 2 && <Link href="/ops">+{view.queue.length - 2} queued · open queue</Link>}
        </>}
      </div>
      {capacityOpen && <CapacityGateDetails gate={gate} onClose={() => setCapacityOpen(false)} />}
    </div>
    </div>
  );
}

/**
 * One live run under its provider: slot tag (in the colour of the task's
 * stage, which the label and the title also say in words), model, effort,
 * role, live phase and elapsed time, on one row where the width allows. The task title is not
 * drawn (the slot identifies the work); it stays in the hover title, the
 * aria-label and the drill-down. A run without a slot leads with its role word
 * instead, so the node never opens on an empty head and the role is not said twice.
 * A system agent run leads with its agent's name instead, and its declared
 * purpose follows the node on a line of its own (AgentRunPurposeLine).
 */
function RunNode({ run, provider, slot, agentLookup, onOpen }: { run: OpsRunNode; provider: string; slot: SlotBadge | null; agentLookup?: AgentRunLookup; onOpen: () => void }) {
  const elapsed = formatDuration(run.elapsedMs);
  const role = ROLE_LABEL[run.role];
  // An agent run is not a board task: it says which agent it is and what it is doing in place of a task
  // title it does not have, read from the purpose its caller declared on the run record alone.
  const agent = run.role === "agent" ? describeAgentRun(run.agentRun, agentLookup) : null;
  const since = agent ? startedClock(run.startedAt) : null;
  const what = agent ? agentRunSentence(agent) : run.title;
  // An agent run whose record names no model says so in words rather than "unknown".
  const unreported = agent != null && !run.model;
  const provenance = unreported ? "Model not reported: Praxis recorded none for this agent run" : modelProvenance(run);
  const spoken = [
    slot ? `Slot ${slot.number}` : null,
    what,
    `${role} on ${provider}`,
    run.model ? `model ${run.model}${run.effort ? `, effort ${run.effort}` : ""}` : unreported ? MODEL_NOT_REPORTED : "model unknown",
    elapsed ? `running ${elapsed}` : "just dispatched",
    agent && since ? `started ${since}` : null,
    slot ? `stage: ${slot.label}` : null,
  ].filter(Boolean).join("; ");
  const started = agent ? [since ? `Started ${since}` : "Start time not reported"] : [];
  const node = <button type="button" className="dispatch-run" data-run={run.key} data-role={run.role} style={colorStyle(ROLE_COLOR[run.role])} onClick={onOpen} aria-label={`${spoken}. Open ${provider} runs`} title={[what, provenance, ...started, ...(slot ? [slot.spoken] : [])].join("\n")}>
    {slot ? <SlotStageTag badge={slot} /> : agent ? <span className="dispatch-run-standin dispatch-run-agent">{agent.agent}</span> : <span className="dispatch-run-standin dispatch-run-role">{role}</span>}
    <span className="dispatch-run-model" data-known={run.model != null}>{run.model ?? (unreported ? MODEL_NOT_REPORTED : UNKNOWN_MODEL)}</span>
    {run.effort && <span className="dispatch-run-effort">{run.effort}</span>}
    {slot && <span className="dispatch-run-role">{role}</span>}
    {/* The live phase Praxis reports for the run (testing, writing, ...). A council seat has none of its own. */}
    {run.phase && run.role !== "council" && run.phase !== role && <span className="dispatch-run-phase">{run.phase}</span>}
    <span className="dispatch-run-elapsed" title={elapsed ? undefined : "Just dispatched: Praxis has not listed a start time yet"}>{elapsed ?? "new"}</span>
  </button>;
  return agent ? <>{node}<AgentRunPurposeLine view={agent} since={since} /></> : node;
}

/**
 * One job or direct call on the local model, drawn as a run node. The source
 * takes a line of its own because no slot number identifies the work. A row
 * with no call in flight says so where the model would be.
 */
function LocalRunNode({ row, onOpen }: { row: LocalRunRow; onOpen: () => void }) {
  const elapsed = formatDuration(row.elapsedMs);
  return <button type="button" className="dispatch-run dispatch-local-run" data-local-run={row.key} data-live={row.live} style={colorStyle(row.live ? LOCAL_COLOR.live : LOCAL_COLOR.still)}
    onClick={onOpen} aria-haspopup="dialog" aria-label={`${[row.name, ...row.detail, elapsed ? `running ${elapsed}` : null].filter(Boolean).join("; ")}. Open the local model inspector`} title={[row.name, ...row.detail].join("\n")}>
    <span className="dispatch-run-standin dispatch-run-agent">{row.name}</span>
    {row.live
      ? <span className="dispatch-run-model" data-known={row.model != null}>{activeModelName(row.model ?? undefined) ?? MODEL_NOT_REPORTED}</span>
      : <span className="dispatch-run-status">{row.status}</span>}
    {row.step && <span className="dispatch-run-phase">{row.step}</span>}
    {row.workerPaused && <span className="dispatch-run-paused">worker paused</span>}
    {elapsed && <span className="dispatch-run-elapsed">{elapsed}</span>}
    {row.source && <span className="dispatch-run-source">{row.source}</span>}
  </button>;
}

/**
 * What an agent run is doing, under its node: the purpose its caller declared
 * (or that it declared none), the subject and its project linked to their
 * pages, and the clock time the run started. It sits outside the node's
 * button because a link cannot sit inside a button.
 */
function AgentRunPurposeLine({ view, since }: { view: AgentRunView; since: string | null }) {
  const link = (target: AgentRunLink, className: string) => target.href
    ? <Link href={target.href} className={className} title={`Open ${target.kind.toLowerCase()}: ${target.label}`}>{target.kind}: {target.label}</Link>
    : <span className={className}>{target.kind}: {target.label}</span>;
  return <div className="dispatch-run-purpose" data-declared={view.declared}>
    <span className="dispatch-run-summary" title={view.trigger ? `Started because ${view.trigger}` : undefined}>{view.summary}</span>
    {view.subject && link(view.subject, "dispatch-run-subject")}
    {view.project && link(view.project, "dispatch-run-project")}
    <span className="dispatch-run-since">{since ? `since ${since}` : "start time not reported"}</span>
  </div>;
}
