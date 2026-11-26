import { authFetch } from "@/lib/nexus/shared";

export const calendarStatusLabel = {
  scheduled: "Scheduled",
  in_progress: "In progress",
  completed: "Completed",
  skipped: "Skipped",
  queued: "Queued",
  running: "Running",
  in_review: "In review",
  correcting: "Correcting",
  waiting_on_robert: "Waiting on Robert",
  failed: "Failed",
};

export type CalendarEventStatus = keyof typeof calendarStatusLabel;

export interface CalendarEvent {
  id: string;
  title: string;
  start_time: string;
  end_time: string | null;
  description: string | null;
  result: string | null;
  status: CalendarEventStatus;
  event_type: string | null;
  project_id: string | null;
  task_id: string | null;
  task_start_source?: "dispatch" | "queue" | "board" | "completion" | null;
  model_assignment: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface CalendarEventTone {
  block: string;
  title: string;
}

export interface CalendarEventForm {
  title: string;
  start_time: string;
  end_time: string;
  description: string;
  result: string;
  status: CalendarEventStatus;
  model_assignment: string;
}

/** Includes older off-plan completion rows adopted in place with their original ids. */
export function isProjectedTaskEvent(event: CalendarEvent): event is CalendarEvent & { task_id: string } {
  if (event.event_type !== "praxis_task" || !event.task_id) return false;
  return Boolean(event.task_start_source) || event.id === `praxis-task-${event.task_id}`
    || event.description === `Nexus Task: ${event.task_id}\nCompleted outside the day's plan.`
    || event.description === `Nexus Task: ${event.task_id}\nDispatched outside the day's plan.`;
}

export function taskEventTimeLabel(event: CalendarEvent): string {
  switch (event.task_start_source) {
    case "dispatch": return "Started";
    case "queue": return "Queued";
    case "board": return "Board updated";
    case "completion": return "Completed";
    default: return event.status === "queued" ? "Queued" : "Recorded";
  }
}

export function calendarEventsUrl(start: string, end: string): string {
  return `/api/calendar?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`;
}

/** The slot a follow-up was given, and the planned task it now follows. */
export interface ScheduledFollowUp {
  event: CalendarEvent;
  after: { id: string; title: string; task_id: string | null; end: string } | null;
}

/**
 * Put a prepared follow-up on today's calendar right after the last planned
 * task (POST /api/calendar/follow-ups). The event is an ordinary
 * `praxis_task` slot that Praxis fires through its normal dispatch gates;
 * a task that already has a pending event answers 409 and is not doubled.
 */
export async function scheduleFollowUp(taskId: string): Promise<ScheduledFollowUp> {
  const res = await authFetch("/api/calendar/follow-ups", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ taskId }),
  });
  const data = (await res.json().catch(() => ({}))) as Partial<ScheduledFollowUp> & { error?: string };
  if (!res.ok) throw new Error(data.error || `Scheduling failed (${res.status}). Refresh before trying again.`);
  if (!data.event?.id || data.event.task_id !== taskId) {
    throw new Error("The calendar did not confirm the new event. Refresh before trying again.");
  }
  return { event: data.event, after: data.after ?? null };
}

export function parseCalendarEventStatus(value: string): CalendarEventStatus {
  return Object.hasOwn(calendarStatusLabel, value) ? (value as CalendarEventStatus) : "scheduled";
}

export function emptyCalendarEventForm(): CalendarEventForm {
  return {
    title: "",
    start_time: "",
    end_time: "",
    description: "",
    result: "",
    status: "scheduled",
    model_assignment: "",
  };
}

export function toDatetimeLocalValue(date: Date): string {
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function calendarEventTone(event: Pick<CalendarEvent, "event_type" | "status">): CalendarEventTone {
  if (event.event_type?.startsWith("local_llm:")) {
    const source = event.event_type.split(":")[1] || "adhoc";
    const tones: Record<string, CalendarEventTone> = {
      knowledge: { block: "bg-cyan-500/20 border-cyan-500/50 shadow-cyan-500/10", title: "text-cyan-300" },
      journal: { block: "bg-violet-500/20 border-violet-500/50 shadow-violet-500/10", title: "text-violet-300" },
      synthesis: { block: "bg-fuchsia-500/20 border-fuchsia-500/50 shadow-fuchsia-500/10", title: "text-fuchsia-300" },
      lars: { block: "bg-emerald-500/20 border-emerald-500/50 shadow-emerald-500/10", title: "text-emerald-300" },
      stocks: { block: "bg-amber-500/20 border-amber-500/50 shadow-amber-500/10", title: "text-amber-300" },
      trading: { block: "bg-orange-500/20 border-orange-500/50 shadow-orange-500/10", title: "text-orange-300" },
      youtube: { block: "bg-rose-500/20 border-rose-500/50 shadow-rose-500/10", title: "text-rose-300" },
      adhoc: { block: "bg-blue-500/20 border-blue-500/50 shadow-blue-500/10", title: "text-blue-300" },
    };
    return tones[source] || tones.adhoc;
  }

  if (event.status === "in_progress" || event.status === "running") return { block: "bg-amber-500/20 border-amber-500/50 shadow-amber-500/10", title: "text-amber-300" };
  if (event.status === "completed") return { block: "bg-emerald-500/20 border-emerald-500/50 shadow-emerald-500/10", title: "text-emerald-300" };
  if (event.status === "failed") return { block: "bg-rose-500/20 border-rose-500/50 shadow-rose-500/10", title: "text-rose-300" };
  return { block: "bg-cyan-500/20 border-cyan-500/50 shadow-cyan-500/10", title: "text-cyan-300" };
}
