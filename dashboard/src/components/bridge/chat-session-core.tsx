"use client";
import {useRef,useState,useSyncExternalStore,type CSSProperties} from 'react';
import Link from 'next/link';
import {ArrowUpRight,Check,MessageCircle,Radio} from 'lucide-react';
import {HudModal} from './hud';
import type {ChatActivityView} from '@/lib/chat-activity';
import {hubStrikeCount,subscribeHubStrikes} from '@/lib/hub-strike';
import {useReducedMotion} from '@/hooks/use-reduced-motion';

/**
 * The PRAXIS CHAT trace in the Ops hub, drawn as a heart monitor.
 *
 * A bright point sweeps the trace left to right with a fading trail, leaves at
 * the right edge and comes back in at the left. The trace's length is
 * normalised to 100 (pathLength), the sweep's dash pattern repeats every 148
 * and one cycle moves it exactly 148 (globals.css, chat-pulse-sweep), so the
 * end of a cycle and the start of the next are the same picture: there is no
 * restart to see. (Before, the trace used the wires' shared keyframe, which
 * moves 60 a cycle against this trace's 78-unit pattern, and jumped 18 units
 * at every loop.)
 *
 * The beat follows the real chat phase: how tall the complex is and how often
 * the sweep comes round. A dispatch particle striking the hub
 * (lib/hub-strike.ts) adds one tall beat of its own.
 */
// deriveChatActivity reports 'idle' when there is no turn; its inferred return type leaves that phase out.
type PulsePhase = ChatActivityView['phase'] | 'idle';
/**
 * `height` scales the complex (1 = full), `sweepMs` is one sweep; null draws a
 * still trace. Design values: a resting rate of about 14 sweeps a minute when
 * idle, rising with each phase to about 70 a minute while the reply streams.
 */
const PULSE: Record<PulsePhase,{height:number;sweepMs:number|null}> = {
  idle:{height:.3,sweepMs:4200},
  sending:{height:.55,sweepMs:2100},
  received:{height:.55,sweepMs:2100},
  working:{height:1,sweepMs:1300},
  replying:{height:1,sweepMs:860},
  completed:{height:.3,sweepMs:null},
  failed:{height:0,sweepMs:null},
  delayed:{height:0,sweepMs:null},
};
/** A heartbeat in a 64x30 box on the y=15 baseline: a small P wave, the QRS spike, a T wave. */
function tracePath(height:number) {
  const y=(dy:number)=>Math.round((15+dy*height)*10)/10;
  return `M2 15 H13 Q15.5 ${y(-5)} 18 15 H22 L24 ${y(3)} L27.5 ${y(-12)} L31 ${y(11)} L33.5 15 H39 Q43 ${y(-7)} 47 15 H62`;
}
/** The beat a dispatch strike adds: the spike alone, full height. */
const STRIKE_BEAT='M22 15 L24 18 L27.5 2 L31 27 L33.5 15';
/** Trail strokes behind the sweeping point, longest and faintest first; lengths in the trace's 100 units. */
const TRAIL=[{length:24,width:1.5,opacity:.3},{length:13,width:1.75,opacity:.6},{length:5,width:2,opacity:1}] as const;
const TRAIL_MAX=TRAIL[0].length;
/** Pattern period: the trace (100), the trail (24) and a rest of the same length before the point returns. */
const SWEEP_PERIOD=100+TRAIL_MAX*2;

export function ChatSessionCore({chat}:{chat:ChatActivityView}) {
  const [open,setOpen]=useState(false);
  const color=chat.phase==='failed'?'#fb7185':chat.phase==='completed'?'#6ee7b7':chat.phase==='received'?'#c4b5fd':chat.active?'#67e8f9':'#94a3b8';
  const pulse=PULSE[chat.phase as PulsePhase];
  const d=tracePath(pulse.height);
  // Strikes since this hub was drawn: an old strike never replays on a remount.
  const strikes=useSyncExternalStore(subscribeHubStrikes,hubStrikeCount,()=>0);
  const strikesAtMount=useRef(strikes);
  // Reduced motion: no sweep and no beat are drawn at all; the still trace keeps the phase's height.
  const reduced=useReducedMotion();
  const sweepMs=reduced?null:pulse.sweepMs;
  const beat=!reduced && strikes>strikesAtMount.current?strikes:0;
  return <>
    <button type="button" className="dispatch-chat-core" data-phase={chat.phase} data-active={chat.active} style={{color}} aria-label={`Inspect Praxis chat: ${chat.label}`} aria-haspopup="dialog" aria-expanded={open} onClick={()=>setOpen(true)}>
      {beat>0 && <span key={beat} className="chat-pulse-ring" aria-hidden="true"/>}
      <span className="dispatch-chat-name">PRAXIS CHAT</span>
      <span className="dispatch-chat-signal" aria-hidden="true">
        <svg viewBox="0 0 64 30" className="chat-pulse" data-sweep={sweepMs!=null} style={sweepMs!=null?{'--chat-pulse-ms':`${sweepMs}ms`} as CSSProperties:undefined}>
          <path className="chat-pulse-base" d={d} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" opacity={chat.active?'.3':'.16'}/>
          {sweepMs!=null && <g className="chat-pulse-sweep">
            {/* Each trail stroke opens with an empty dash, so all of them end at the same point however long they are. */}
            {TRAIL.map(t=><path key={t.length} d={d} pathLength={100} fill="none" stroke="currentColor" strokeWidth={t.width} strokeLinejoin="round" strokeOpacity={t.opacity} strokeDasharray={`0 ${TRAIL_MAX-t.length} ${t.length} ${SWEEP_PERIOD-TRAIL_MAX}`} className="chat-pulse-trail"/>)}
            {/* The leading point: a dash of no length with round caps is a dot. */}
            <path d={d} pathLength={100} fill="none" stroke="#f8fafc" strokeWidth="3" strokeLinecap="round" strokeDasharray={`0.01 ${SWEEP_PERIOD-.01}`} className="chat-pulse-lead"/>
          </g>}
          {beat>0 && <path key={beat} d={STRIKE_BEAT} pathLength={100} fill="none" stroke="#f8fafc" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" className="chat-pulse-beat"/>}
        </svg>
        {pulse.sweepMs==null && <span>{chat.phase==='completed'?<Check size={16}/>:<MessageCircle size={16}/>}</span>}
      </span>
      <span className="dispatch-chat-label">{chat.label}</span>
    </button>
    {open && <HudModal title="Praxis chat session" icon={<Radio size={15}/>} accent="cyan" onClose={()=>setOpen(false)}>
      <div className="space-y-4">
        <div><p className="text-lg font-semibold" style={{color}}>{chat.label}</p><p className="mt-1 text-sm text-slate-400">{chat.detail}</p></div>
        {chat.turn && <>
          {chat.turn.preview && <blockquote className="rounded border border-slate-700/60 bg-slate-950/50 p-3 text-sm text-slate-300">{chat.turn.preview}</blockquote>}
          <dl className="grid grid-cols-2 gap-3 text-xs"><div><dt className="text-slate-500">{chat.acceptedAt?'Message receipt':'Send started'}</dt><dd className="mt-1 text-slate-300">{new Date(chat.acceptedAt??chat.turn.receivedAt).toLocaleTimeString()}</dd></div><div><dt className="text-slate-500">Last response update</dt><dd className="mt-1 text-slate-300">{new Date(chat.turn.updatedAt).toLocaleTimeString()}</dd></div></dl>
        </>}
        <Link href="/#station-core" onClick={()=>setOpen(false)} className="inline-flex items-center gap-1 text-sm text-cyan-300">Open Praxis conversation <ArrowUpRight size={14}/></Link>
      </div>
    </HudModal>}
  </>;
}
