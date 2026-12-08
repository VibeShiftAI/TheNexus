/**
 * What a background agent run is doing, for the dispatch panel.
 *
 * A system agent run (Praxis agent-dispatch.ts: the document-decisions agent,
 * a wake-up, the morning routine, service recovery, ...) is not a board task,
 * so it has no task title or slot to name it. Its caller declares a purpose
 * when it starts the run, and Praxis carries it on the run record as
 * `agentRun` (Praxis src/agent-run-purpose.ts): which agent it is, a plain
 * summary, the subject it works on and what started it. GET
 * /api/dispatch/state serves it on `executors.runs[]`, and
 * /api/praxis/dispatch-state passes it through unchanged.
 *
 * Rules:
 *   - Only the declared record is read. Nothing is inferred from the run's
 *     title ("Agent: <label>"), its generated id, or any log text.
 *   - A run whose caller declared nothing says so: "Purpose not declared".
 *     It never reads "unknown".
 *   - A subject links to its own page where the dashboard has one.
 *
 * Pure functions, no React.
 */

import { taskActivityHref } from "@/lib/bridge-activity";

/** The subject kinds Praxis declares (agent-run-purpose.ts AGENT_RUN_SUBJECT_KINDS). */
export type AgentRunSubjectKind =
  | "task"
  | "document"
  | "project"
  | "question"
  | "questionnaire"
  | "mail-draft"
  | "service"
  | "schedule"
  | "wakeup";

export interface AgentRunSubject {
  kind: AgentRunSubjectKind;
  id?: string;
  title?: string;
  projectId?: string;
  projectName?: string;
}

export interface AgentRunPurpose {
  summary: string;
  subject?: AgentRunSubject;
  trigger?: string;
}

/** The `agentRun` field of a run record. `purpose: null` means the caller declared none. */
export interface AgentRunDescription {
  agent: string;
  purpose: AgentRunPurpose | null;
}

/** What the panel says in place of a purpose the caller did not declare. */
export const PURPOSE_NOT_DECLARED = "Purpose not declared";

/** What the panel calls an agent run that carries no agent record (a Praxis from before 2026-12-07). */
export const UNNAMED_AGENT = "System agent";

/**
 * What an agent run shows when its record names no model. Praxis records the
 * model it starts the agent's CLI with; a run from an older Praxis, or a Codex
 * run with no default model configured, has none on its record.
 */
export const MODEL_NOT_REPORTED = "model not reported";

const SUBJECT_KINDS: readonly AgentRunSubjectKind[] = [
  "task", "document", "project", "question", "questionnaire", "mail-draft", "service", "schedule", "wakeup",
];

/** The word for each kind, shown before the subject's name. */
export const SUBJECT_KIND_LABEL: Record<AgentRunSubjectKind, string> = {
  task: "Task",
  document: "Document",
  project: "Project",
  question: "Inbox question",
  questionnaire: "Questionnaire",
  "mail-draft": "Email draft",
  service: "Service",
  schedule: "Schedule",
  wakeup: "Wake-up",
};

/**
 * Ids shown in place of a missing name are cut to their first 8 characters,
 * the short form the task board already shows for task ids
 * (app/task-board/page.tsx and components/compact-task-board.tsx, `id.slice(0, 8)`).
 */
const SHORT_ID_LENGTH = 8;

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const flat = value.replace(/\s+/g, " ").trim();
  return flat || undefined;
}

function parseSubject(raw: unknown): AgentRunSubject | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const kind = value.kind;
  if (typeof kind !== "string" || !(SUBJECT_KINDS as readonly string[]).includes(kind)) return undefined;
  const id = text(value.id);
  const title = text(value.title);
  const projectId = text(value.projectId);
  const projectName = text(value.projectName);
  return {
    kind: kind as AgentRunSubjectKind,
    ...(id ? { id } : {}),
    ...(title ? { title } : {}),
    ...(projectId ? { projectId } : {}),
    ...(projectName ? { projectName } : {}),
  };
}

/**
 * The run's `agentRun` field, re-checked field by field (it crosses a process
 * boundary). Null when there is no agent name; a purpose without a summary is
 * kept as not declared.
 */
export function parseAgentRun(raw: unknown): AgentRunDescription | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const agent = text(value.agent);
  if (!agent) return null;
  const purposeRaw = value.purpose;
  let purpose: AgentRunPurpose | null = null;
  if (purposeRaw && typeof purposeRaw === "object" && !Array.isArray(purposeRaw)) {
    const p = purposeRaw as Record<string, unknown>;
    const summary = text(p.summary);
    if (summary) {
      const subject = parseSubject(p.subject);
      const trigger = text(p.trigger);
      purpose = { summary, ...(subject ? { subject } : {}), ...(trigger ? { trigger } : {}) };
    }
  }
  return { agent, purpose };
}

/** The dashboard page of a subject, or null when it has none. */
export function subjectHref(subject: Pick<AgentRunSubject, "kind" | "id">): string | null {
  const id = subject.id;
  if (!id) return null;
  const at = encodeURIComponent(id);
  switch (subject.kind) {
    case "task": return taskActivityHref(id);
    case "document": return `/documents/${at}`;
    case "project": return `/project/${at}`;
    case "question": return `/inbox#${at}`;
    case "mail-draft": return `/mail?draft=${at}`;
    default: return null;
  }
}

/**
 * Names the run record leaves out but the board knows: a project's name and a
 * task's title, looked up by the ids the caller declared. Never used to guess
 * an id.
 */
export interface AgentRunLookup {
  projectName?(projectId: string): string | undefined;
  taskTitle?(taskId: string): string | undefined;
}

/** The lookup over the board snapshot (hooks/use-board-state.ts): project names and task titles by id. */
export function agentRunLookupFromBoard(
  projects: readonly { id: string; name?: string; tasks?: readonly { id: string; title?: string }[] }[] | null | undefined,
): AgentRunLookup {
  const projectNames = new Map<string, string>();
  const taskTitles = new Map<string, string>();
  for (const project of projects ?? []) {
    const name = text(project.name);
    if (name) projectNames.set(project.id, name);
    for (const task of project.tasks ?? []) {
      const title = text(task.title);
      if (title) taskTitles.set(task.id, title);
    }
  }
  return { projectName: (id) => projectNames.get(id), taskTitle: (id) => taskTitles.get(id) };
}

export interface AgentRunLink {
  /** "Document", "Task", ... */
  kind: string;
  label: string;
  href: string | null;
}

/** An agent run, ready to render. */
export interface AgentRunView {
  /** The agent's name as its caller declared it, or UNNAMED_AGENT. */
  agent: string;
  /** The declared summary, or PURPOSE_NOT_DECLARED. */
  summary: string;
  declared: boolean;
  subject: AgentRunLink | null;
  project: AgentRunLink | null;
  trigger: string | null;
}

/** What the run is doing, from its declared record (raw `agentRun`) alone. */
export function describeAgentRun(raw: unknown, lookup: AgentRunLookup = {}): AgentRunView {
  const record = parseAgentRun(raw);
  const purpose = record?.purpose ?? null;
  const subject = purpose?.subject;
  let subjectLink: AgentRunLink | null = null;
  if (subject) {
    const title = subject.title ?? (subject.kind === "task" && subject.id ? lookup.taskTitle?.(subject.id) : undefined);
    const label = title ?? subject.id?.slice(0, SHORT_ID_LENGTH) ?? SUBJECT_KIND_LABEL[subject.kind];
    subjectLink = { kind: SUBJECT_KIND_LABEL[subject.kind], label, href: subjectHref(subject) };
  }
  let projectLink: AgentRunLink | null = null;
  if (subject?.projectId || subject?.projectName) {
    const name = subject.projectName ?? (subject.projectId ? lookup.projectName?.(subject.projectId) : undefined);
    const label = name ?? subject.projectId!.slice(0, SHORT_ID_LENGTH);
    projectLink = { kind: "Project", label, href: subject.projectId ? subjectHref({ kind: "project", id: subject.projectId }) : null };
  }
  return {
    agent: record?.agent ?? UNNAMED_AGENT,
    summary: purpose?.summary ?? PURPOSE_NOT_DECLARED,
    declared: purpose != null,
    subject: subjectLink,
    project: projectLink,
    trigger: purpose?.trigger ?? null,
  };
}

/** The view in one sentence, for an aria-label or a hover title. */
export function agentRunSentence(view: AgentRunView): string {
  const parts = [`${view.agent} agent: ${view.summary}`];
  if (view.subject) parts.push(`${view.subject.kind}: ${view.subject.label}`);
  if (view.project) parts.push(`project ${view.project.label}`);
  if (view.trigger) parts.push(`started because ${view.trigger}`);
  return parts.join("; ");
}

/**
 * The clock time a run started, "14:05", in the viewer's time zone. Null when
 * Praxis sent no usable start time.
 */
export function startedClock(startedAt: string | null | undefined): string | null {
  if (!startedAt) return null;
  const at = Date.parse(startedAt);
  if (!Number.isFinite(at)) return null;
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
