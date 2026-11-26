"use client"

import { Breadcrumbs } from "@/components/breadcrumbs";
import { Fragment, useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { Plus, X, Calendar as CalendarIcon, Save, Clock, AlignLeft, CheckCircle2 } from "lucide-react";
import {
    calendarEventsUrl,
    calendarEventTone,
    calendarStatusLabel,
    emptyCalendarEventForm,
    isProjectedTaskEvent,
    parseCalendarEventStatus,
    taskEventTimeLabel,
    toDatetimeLocalValue,
    type CalendarEvent,
    type CalendarEventForm,
} from "@/lib/calendar";
import { ModelAssignmentControl } from "@/components/model-assignment-control";
import { liveItemLabel } from "@/lib/schedule-live-work";
import { LiveWorkStrip } from "@/components/schedule-live-work-strip";
import { FollowUpsSection } from "@/components/schedule-followups";
import { useLiveRefetch } from "@/components/live-board-state";
import { getLiveWork } from "@/lib/nexus/dispatch-insight";
import { taskHref } from "@/lib/task-links";
import { displayEventTitle } from "@/lib/slot-tag";
import {
    applyLiveWorkRead,
    chainFollowUps,
    INITIAL_LIVE_WORK_READ,
    liveWorkAvailability,
    mergeLiveWork,
    type LiveWorkReadState,
} from "@/lib/schedule-live-work";

/** Local [00:00, 24:00) of the day containing `ts`, in epoch ms. */
function dayBounds(ts: number): { start: number; end: number } {
    const d = new Date(ts);
    d.setHours(0, 0, 0, 0);
    const start = d.getTime();
    d.setDate(d.getDate() + 1);
    return { start, end: d.getTime() };
}

export default function CalendarPage() {
    const [events, setEvents] = useState<CalendarEvent[]>([]);
    const [loading, setLoading] = useState(true);
    const [selectedEvent, setSelectedEvent] = useState<CalendarEvent | null>(null);
    const [isEditModalOpen, setIsEditModalOpen] = useState(false);
    const currentEvent = selectedEvent && (events.find((event) => event.id === selectedEvent.id) ?? selectedEvent);
    const projected = currentEvent && isProjectedTaskEvent(currentEvent) ? currentEvent : null;
    // Runtime truth about chat-dispatched work (running / queued / waiting):
    // read alongside the calendar so the grid can badge the same task and the
    // strip can list what has no event yet. Kept apart from `events` so a
    // failed runtime read never blanks the calendar, or the reverse.
    const [liveRead, setLiveRead] = useState<LiveWorkReadState>(INITIAL_LIVE_WORK_READ);
    const [dayStartTs, setDayStartTs] = useState(() => dayBounds(Date.now()).start);

    // Form state
    const [editForm, setEditForm] = useState<CalendarEventForm>(emptyCalendarEventForm());

    const loadEvents = useCallback(async () => {
        // Bounds are taken per read, so the first refetch after local
        // midnight shows the new day; the grid never carries yesterday over.
        const bounds = dayBounds(Date.now());
        const startOfDay = new Date(bounds.start).toISOString();
        const endOfDay = new Date(bounds.end - 1000).toISOString();
        const [calendar, live] = await Promise.allSettled([
            fetch(calendarEventsUrl(startOfDay, endOfDay), { cache: "no-store" }).then(async (res) => {
                if (!res.ok) throw new Error(`Calendar API returned ${res.status}`);
                const data = await res.json();
                return (Array.isArray(data) ? data : []) as CalendarEvent[];
            }),
            getLiveWork(),
        ]);
        if (calendar.status === "fulfilled") {
            setEvents(calendar.value);
            setDayStartTs(bounds.start);
        } else {
            console.error("Failed to load events", calendar.reason);
        }
        setLiveRead((prev) =>
            applyLiveWorkRead(
                prev,
                live.status === "fulfilled"
                    ? { ok: true, response: live.value }
                    : { ok: false, error: live.reason instanceof Error ? live.reason.message : String(live.reason ?? "runtime read failed") },
            ),
        );
        setLoading(false);
    }, []);

    // Reload when a task starts / finishes, the queue moves, or the day plan
    // changes, with the shared subscription's slow fallback poll behind it.
    useLiveRefetch(["schedule", "dispatch", "board"], loadEvents);

    const dayWindow = useMemo(() => dayBounds(dayStartTs), [dayStartTs]);
    const live = useMemo(() => mergeLiveWork(events, liveRead.response, dayWindow), [events, liveRead.response, dayWindow]);
    const availability = liveWorkAvailability(liveRead);
    // Successors Praxis starts itself hang under the block or row they wait
    // on; only loose follow-ups go to the section under the grid.
    const chained = useMemo(() => chainFollowUps(events, live), [events, live]);

    const hours = Array.from({ length: 24 }, (_, i) => i);

    const openEditModal = (event: CalendarEvent | null = null, hour: number | null = null) => {
        if (event) {
            setSelectedEvent(event);
            setEditForm({
                title: event.title,
                start_time: toDatetimeLocalValue(new Date(event.start_time)),
                end_time: event.end_time || "",
                description: event.description || "",
                result: event.result || "",
                status: event.status || "scheduled",
                model_assignment: event.model_assignment || ""
            });
        } else {
            setSelectedEvent(null);
            const now = new Date();
            if (hour !== null) {
                now.setHours(hour, 0, 0, 0);
            }
            const endTime = new Date(now.getTime() + 60 * 60 * 1000);

            setEditForm({
                title: "",
                start_time: toDatetimeLocalValue(now),
                end_time: toDatetimeLocalValue(endTime),
                description: "",
                result: "",
                status: "scheduled",
                model_assignment: ""
            });
        }
        setIsEditModalOpen(true);
    };

    const saveEvent = async () => {
        try {
            const payload = {
                title: editForm.title,
                start_time: new Date(editForm.start_time).toISOString(),
                end_time: editForm.end_time ? new Date(editForm.end_time).toISOString() : null,
                description: editForm.description,
                result: editForm.result,
                status: editForm.status,
                event_type: 'praxis_task',
                model_assignment: editForm.model_assignment || null
            };

            if (selectedEvent) {
                await fetch(`/api/calendar/${selectedEvent.id}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });
            } else {
                await fetch(`/api/calendar`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });
            }
            setIsEditModalOpen(false);
            loadEvents();
        } catch (e) {
            console.error("Failed to save event", e);
        }
    };

    /** A chained successor's strip, stacked right under its predecessor's block. */
    const chainedStyle = (event: CalendarEvent, index: number) => {
        const block = getEventStyle(event);
        const top = parseFloat(block.top) + parseFloat(block.height) + 2 + index * 26;
        return { top: `${top}px`, height: '24px', position: 'absolute' as const, left: '12px', right: '0' };
    };

    // The grid has 80 pixels per hour and reserves at least 30 minutes per block.
    const gridBounds = (event: CalendarEvent) => {
        const start = new Date(event.start_time);
        const end = event.end_time ? new Date(event.end_time) : new Date(start.getTime() + 3600000);
        const startMinutes = start.getHours() * 60 + start.getMinutes();
        const endMinutes = end.getHours() * 60 + end.getMinutes();
        return { top: startMinutes / 60 * 80, height: Math.max(30, endMinutes - startMinutes) / 60 * 80 };
    };

    const getEventStyle = (event: CalendarEvent) => {
        const { top, height } = gridBounds(event);
        return {
            top: `${top}px`,
            height: `${height}px`,
            position: 'absolute' as 'absolute',
            left: '0',
            right: '0'
        };
    };

    const carriedEvents: CalendarEvent[] = [];
    const dayBlocks = [];
    for (const event of events) {
        if (isProjectedTaskEvent(event) && Date.parse(event.start_time) < dayStartTs) {
            carriedEvents.push(event);
        } else {
            const { top, height } = gridBounds(event);
            const successors = chained.byAnchor.get(event.id)?.length ?? 0;
            dayBlocks.push({ event, top, bottom: top + height + successors * 26 });
        }
    }

    // A projected task obscured by another block gets a timestamped row.
    // Compare the space painted on screen, including chained successors.
    dayBlocks.sort((a, b) => a.top - b.top);
    const overlappingTasks: CalendarEvent[] = [];
    const gridEvents: CalendarEvent[] = [];
    let occupiedUntil = -Infinity;
    for (const [index, block] of dayBlocks.entries()) {
        const nextTop = dayBlocks[index + 1]?.top ?? Infinity;
        if (isProjectedTaskEvent(block.event) && (block.top < occupiedUntil || nextTop < block.bottom)) {
            overlappingTasks.push(block.event);
        } else {
            gridEvents.push(block.event);
        }
        occupiedUntil = Math.max(occupiedUntil, block.bottom);
    }
    overlappingTasks.sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time));

    const renderBlocks = (items: CalendarEvent[], listed: boolean) => items.map((event) => (
        <Fragment key={event.id}>
            <div
                className={`pointer-events-auto rounded-md shadow-lg border ${listed ? "px-3 py-1.5" : "p-3"} flex flex-col transition-transform hover:scale-[1.01] hover:z-10 cursor-pointer overflow-hidden ${calendarEventTone(event).block}`}
                style={listed ? undefined : getEventStyle(event)}
                onClick={() => openEditModal(event)}
            >
                <div className="flex justify-between items-start gap-2">
                    {/* A task-bound block keeps its task link: the title opens
                        the task, the rest of the block still opens the editor. */}
                    <h3 className={`font-bold text-sm line-clamp-1 ${calendarEventTone(event).title}`}>
                        {event.task_id ? (
                            <Link
                                href={taskHref(event.task_id)}
                                onClick={(e) => e.stopPropagation()}
                                className="hover:underline"
                                title={`${displayEventTitle(event.title)}: open the task`}
                            >
                                {displayEventTitle(event.title)}
                            </Link>
                        ) : (
                            displayEventTitle(event.title)
                        )}
                    </h3>
                    <span className="shrink-0 text-[10px] uppercase font-bold tracking-wider px-1.5 py-0.5 rounded opacity-70 bg-black/40">
                        {calendarStatusLabel[event.status] ?? event.status}
                    </span>
                </div>
                {listed && (
                    <time dateTime={event.start_time} className="mt-1 text-xs text-slate-300">
                        {taskEventTimeLabel(event)} {new Date(event.start_time).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                    </time>
                )}
                {/* The same task is live in the runtime: say so on this
                    block rather than listing it twice in the strip. */}
                {live.badges.get(event.id) && (
                    <span
                        data-live-badge={live.badges.get(event.id)!.lane}
                        className="mt-1 w-fit max-w-full truncate rounded border border-slate-600/60 bg-black/40 px-1.5 py-0.5 text-[10px] font-semibold text-cyan-200"
                        title={`${live.badges.get(event.id)!.label}: from the Praxis runtime`}
                    >
                        {live.badges.get(event.id)!.label}
                    </span>
                )}

                {!listed && event.description && (
                    <p className="text-xs text-slate-300 mt-1 opacity-80 line-clamp-2 leading-tight">
                        {event.description}
                    </p>
                )}
                {event.model_assignment && (
                    <span className="mt-1 w-fit rounded bg-black/30 px-1.5 py-0.5 text-[10px] text-cyan-200">
                        {event.model_assignment.replace(/^model:/, '').replace(/^alias:/, '')}
                    </span>
                )}
            </div>
            {/* Successors Praxis starts itself when this block's task
                finishes: drawn as the next link right under the block,
                with no time of their own (Robert, 2026-10-17). */}
            {(chained.byAnchor.get(event.id) ?? []).map((row, n) => (
                <div
                    key={row.key}
                    data-live-row={row.lane}
                    data-task-id={row.taskId}
                    data-chained-after={event.id}
                    className="pointer-events-auto flex items-center gap-2 rounded-md border border-dashed border-cyan-500/50 bg-slate-950/90 px-3 text-xs text-slate-300 shadow-lg"
                    style={listed ? undefined : chainedStyle(event, n)}
                    title={`${row.title}: ${liveItemLabel(row.item)}`}
                >
                    <span className="shrink-0 text-[9px] font-semibold uppercase tracking-widest text-cyan-300/80">then</span>
                    <Link href={taskHref(row.taskId)} className="min-w-0 flex-1 truncate font-semibold hover:underline">{row.title}</Link>
                    <span className="shrink-0 rounded border border-cyan-700/60 px-1 text-[9px] font-semibold uppercase tracking-wider text-cyan-200/90">auto start</span>
                </div>
            ))}
        </Fragment>
    ));

    return (
        <main className="min-h-screen bg-slate-950 text-slate-200">
            {/* Header HUD */}
            <header className="sticky top-0 z-50 border-b border-slate-800 bg-slate-950/80 backdrop-blur-md">
                <div className="container mx-auto flex min-h-16 flex-wrap gap-y-2 py-3 items-center justify-between px-6">
                    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-4 gap-y-2">
                        <Breadcrumbs current="Calendar" />
                        <div className="flex items-center gap-2">
                            <CalendarIcon size={20} className="text-cyan-500" />
                            <h1 className="text-xl font-bold tracking-tight text-white">
                                NEXUS <span className="text-cyan-400">CALENDAR</span>
                            </h1>
                        </div>
                    </div>
                    <button
                        onClick={() => openEditModal()}
                        className="flex items-center gap-2 rounded-lg bg-gradient-to-r from-cyan-500 to-purple-500 px-4 py-2 text-sm font-medium text-white hover:from-cyan-600 hover:to-purple-600 shadow-lg shadow-cyan-500/20"
                    >
                        <Plus size={16} />
                        <span>Add Event</span>
                    </button>
                </div>
            </header>

            <div className="container mx-auto p-6 max-w-5xl">
                <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-2xl">
                    <div className="p-4 border-b border-slate-800 bg-slate-800/50 flex justify-between items-center">
                        <h2 className="text-lg font-semibold text-slate-200">Today's Schedule</h2>
                        <span className="text-sm text-slate-400">{new Date(dayStartTs).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</span>
                    </div>

                    {/* Runtime queue positions, executor details and work without a calendar row. */}
                    <LiveWorkStrip merged={live} availability={availability} chained={chained} onChanged={loadEvents} followUpsHref="#followups" />

                    {carriedEvents.length > 0 && (
                        <section className="space-y-1 border-b border-slate-800 p-3" aria-label="Carried over">
                            <h3 className="text-xs font-semibold text-slate-400">Carried over</h3>
                            {renderBlocks(carriedEvents, true)}
                        </section>
                    )}
                    {overlappingTasks.length > 0 && (
                        <section aria-label="Task activity" className="space-y-1 border-b border-slate-800 p-3">
                            <h3 className="text-xs font-semibold text-slate-400">Task activity</h3>
                            {renderBlocks(overlappingTasks, true)}
                        </section>
                    )}
                    <div className="relative overflow-y-auto h-[70vh] bg-slate-900 hide-scrollbar" style={{ position: 'relative' }}>
                        {loading && <div className="p-8 text-center text-slate-500">Loading schedule...</div>}
                        
                        {!loading && (
                            <div className="relative pt-4 pb-20">
                                {/* Time Grid Lines */}
                                {hours.map(hour => (
                                    <div key={hour} className="flex relative items-start h-[80px]">
                                        <div className="w-20 text-right pr-4 text-xs font-medium text-slate-500 -mt-2">
                                            {hour === 0 ? '12 AM' : hour < 12 ? `${hour} AM` : hour === 12 ? '12 PM' : `${hour - 12} PM`}
                                        </div>
                                        <div 
                                            className="flex-1 border-t border-slate-800/60 h-full relative group cursor-pointer"
                                            onClick={() => openEditModal(null, hour)}
                                        >
                                            <div className="absolute inset-0 bg-slate-800/0 group-hover:bg-slate-800/20 transition-colors" />
                                        </div>
                                    </div>
                                ))}

                                {/* Event Blocks Overlay */}
                                <div className="absolute top-4 left-20 right-4 bottom-0 pointer-events-none">
                                    <div className="relative w-full h-full">
                                        {renderBlocks(gridEvents, false)}
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>
                </div>

                {/* Follow-ups of today's plan: successors without a slot. They
                    sit under the grid so the schedule itself comes first, and
                    each can be started or given a slot after the last planned
                    task (Robert, 2026-10-17). */}
                <FollowUpsSection
                    id="followups"
                    rows={chained.loose}
                    availability={availability}
                    onChanged={loadEvents}
                    followupError={liveRead.response?.followupError}
                    className="mt-4 rounded-xl border border-slate-800 bg-slate-900 p-4 shadow-2xl"
                />
            </div>

            {/* Edit / Detail Modal */}
            {isEditModalOpen && (
                <div role="dialog" aria-modal="true" aria-labelledby="calendar-event-heading" className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
                    <div className="w-full max-w-2xl bg-slate-900 border border-slate-700 rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
                        <div className="flex justify-between items-center p-5 border-b border-slate-800 bg-slate-800/40">
                            <h2 id="calendar-event-heading" className="text-lg font-bold text-white flex items-center gap-2">
                                {projected ? displayEventTitle(projected.title) : selectedEvent ? 'Edit Schedule Event' : 'Create Schedule Event'}
                            </h2>
                            <button aria-label="Close event" onClick={() => setIsEditModalOpen(false)} className="p-1 rounded-full text-slate-400 hover:bg-slate-800 hover:text-white">
                                <X size={20} />
                            </button>
                        </div>
                        
                        {projected ? (
                            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-3 overflow-y-auto p-6 text-sm">
                                <dt className="text-slate-400">Status</dt><dd>{calendarStatusLabel[projected.status]}</dd>
                                <dt className="text-slate-400">{taskEventTimeLabel(projected)}</dt>
                                <dd>{new Date(projected.start_time).toLocaleString()}</dd>
                                {projected.end_time && <><dt className="text-slate-400">Ended</dt><dd>{new Date(projected.end_time).toLocaleString()}</dd></>}
                                {projected.description && <><dt className="text-slate-400">Description</dt><dd className="whitespace-pre-wrap">{projected.description}</dd></>}
                                {projected.result && <><dt className="text-slate-400">Result</dt><dd className="whitespace-pre-wrap">{projected.result}</dd></>}
                                {projected.model_assignment && <><dt className="text-slate-400">Model</dt><dd>{projected.model_assignment}</dd></>}
                                <dt className="text-slate-400">Task</dt>
                                <dd><Link className="text-cyan-300 hover:underline" href={taskHref(projected.task_id)}>Open task details</Link></dd>
                            </dl>
                        ) : (<>
                        <div className="p-6 overflow-y-auto flex-1 space-y-6">
                            <div>
                                <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">Title</label>
                                <input 
                                    type="text" 
                                    value={editForm.title}
                                    onChange={e => setEditForm({...editForm, title: e.target.value})}
                                    className="w-full bg-slate-950 border border-slate-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:border-cyan-500"
                                    placeholder="Task or Event Name"
                                />
                            </div>

                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2 flex items-center gap-1"><Clock size={12}/> Start Time</label>
                                    <input 
                                        type="datetime-local" 
                                        value={editForm.start_time}
                                        onChange={e => setEditForm({...editForm, start_time: e.target.value})}
                                        className="w-full bg-slate-950 border border-slate-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:border-cyan-500"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2 flex items-center gap-1"><Clock size={12}/> End Time</label>
                                    <input 
                                        type="datetime-local" 
                                        value={editForm.end_time}
                                        onChange={e => setEditForm({...editForm, end_time: e.target.value})}
                                        className="w-full bg-slate-950 border border-slate-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:border-cyan-500"
                                    />
                                </div>
                            </div>

                            <div>
                                <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2 flex items-center gap-1"><AlignLeft size={12}/> Comments / Instructions for Praxis</label>
                                <textarea 
                                    value={editForm.description}
                                    onChange={e => setEditForm({...editForm, description: e.target.value})}
                                    className="w-full bg-slate-950 border border-slate-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:border-cyan-500 min-h-[100px]"
                                    placeholder="Write instructions or context that Praxis should see before starting this."
                                />
                            </div>

                            <div>
                                <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">Model</label>
                                <ModelAssignmentControl
                                    value={editForm.model_assignment}
                                    role="scheduled_activity"
                                    onChange={(value) => setEditForm({ ...editForm, model_assignment: value })}
                                />
                            </div>
                            
                            <div>
                                <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2 flex items-center gap-1"><CheckCircle2 size={12}/> Task Results / Output</label>
                                <textarea 
                                    value={editForm.result}
                                    onChange={e => setEditForm({...editForm, result: e.target.value})}
                                    className="w-full bg-slate-950 border border-slate-700 rounded-md px-3 py-2 text-emerald-400 focus:outline-none focus:border-cyan-500 min-h-[80px]"
                                    placeholder="Praxis will log the result here once the task finishes."
                                />
                            </div>

                            <div>
                                <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">Status</label>
                                <select 
                                    value={editForm.status}
                                    onChange={e => setEditForm({...editForm, status: parseCalendarEventStatus(e.target.value)})}
                                    className="w-full bg-slate-950 border border-slate-700 rounded-md px-3 py-2 text-slate-200 focus:outline-none focus:border-cyan-500"
                                >
                                    <option value="scheduled">Scheduled</option>
                                    <option value="in_progress">In Progress</option>
                                    <option value="completed">Completed</option>
                                    <option value="skipped">Skipped</option>
                                </select>
                            </div>
                        </div>
                        
                        <div className="p-5 border-t border-slate-800 bg-slate-800/40 flex justify-end gap-3 rounded-b-xl">
                            <button 
                                onClick={() => setIsEditModalOpen(false)}
                                className="px-4 py-2 font-medium text-slate-300 hover:text-white"
                            >
                                Cancel
                            </button>
                            <button 
                                onClick={saveEvent}
                                className="px-6 py-2 rounded-lg bg-gradient-to-r from-cyan-500 to-purple-500 font-bold text-white shadow-lg shadow-cyan-500/20 hover:from-cyan-400 hover:to-purple-400 flex items-center gap-2"
                            >
                                <Save size={16} /> Save Event
                            </button>
                        </div>
                        </>)}
                    </div>
                </div>
            )}

            <style dangerouslySetInnerHTML={{__html: `
            .hide-scrollbar::-webkit-scrollbar {
                display: none;
            }
            .hide-scrollbar {
                -ms-overflow-style: none;
                scrollbar-width: none;
            }
            `}} />
        </main>
    );
}
