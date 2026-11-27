/** Read-only presentation of human obligations; activity flags are historical evidence. */
export interface AlertRequest {
  id: string;
  taskId?: string;
  question: string;
  priority?: string;
  requestedAt?: string;
  ttlSeconds?: number;
  options?: string[];
  metadata?: Record<string, unknown>;
  resolution?: { choice?: string; freeText?: string; resolvedAt?: string } | null;
}
export interface AlertEvent {
  id: number;
  event_type: string;
  title: string;
  message?: string | null;
  task_id?: string | null;
  metadata: Record<string, unknown> | string;
  requires_action: number;
  action_taken?: number;
}
export interface AlertEvidence {
  hitls: Record<string, AlertRequest | null | undefined>;
  tasks: Record<string, { status?: string } | null | undefined>;
  pending?: AlertRequest[];
  pendingKnown?: boolean;
}
export interface AlertActionView {
  state: 'pending' | 'resolved' | 'historical' | 'unknown';
  label: string;
  instruction: string;
  /** Kind-specific guidance worth a line on the pending card itself; absent for ordinary questions. */
  guidance?: string;
  reason?: string;
  question?: string;
  answer?: string;
  href: string;
  linkLabel: string;
  relatedLinks?: { href: string; label: string }[];
}
export const EMPTY_ALERT_EVIDENCE: AlertEvidence = { hitls: {}, tasks: {} };
export function selectPendingAlert<T extends AlertRequest>(requests: T[], recentFailure: boolean): T | undefined {
  const live = requests.filter(request => !isAlertRequestExpired(request));
  return live.find(request => request.priority === 'critical') ?? (recentFailure ? undefined : live[0]);
}
/** Matches Praxis hitl/ttl.ts, including its strict boundary and invalid-date fallback. */
export function isAlertRequestExpired(request: Pick<AlertRequest, 'requestedAt' | 'ttlSeconds'>, now = Date.now()): boolean {
  if (!request.ttlSeconds) return false;
  const at = Date.parse(request.requestedAt ?? '');
  return !Number.isNaN(at) && now - at > request.ttlSeconds * 1000;
}

export function safeAlertHref(value: string): string | undefined {
  if (/[\u0000-\u0020\u007f\\]/.test(value) || /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(value)) return undefined;
  if (value.startsWith('/') && !value.startsWith('//')) return value;
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) ? value : undefined; }
  catch { return undefined; }
}

export function alertMetadata(event: AlertEvent): Record<string, unknown> {
  if (typeof event.metadata !== 'string') return event.metadata ?? {};
  try { const value = JSON.parse(event.metadata); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
  catch { return {}; }
}
export function alertHitlId(event: AlertEvent): string | undefined {
  const value = alertMetadata(event).hitlId;
  return typeof value === 'string' && value.trim() ? value : undefined;
}
export function savedAlertAnswer(request: AlertRequest): string | undefined {
  return [request.resolution?.choice, request.resolution?.freeText].filter(Boolean).join('\n\n') || undefined;
}
/**
 * Card kinds whose only valid answer is one of the request's own option
 * buttons. Praxis refuses anything else for them: `yellow-alert` accepts
 * only hold or transfer (src/yellow-alert.ts resolveExecutorYellowAlert,
 * 409 "Choose hold or transfer."), `quota-yellow-alert` only its acknowledge
 * choice (src/routes/hitl.ts, 400 invalid_choice). Typed text on these cards
 * is a note that travels with the chosen option, never an answer alone.
 */
const CHOICE_ONLY_KINDS: ReadonlySet<string> = new Set(['yellow-alert', 'quota-yellow-alert']);

/**
 * The options one of which must be chosen, when the request's kind accepts
 * nothing else; undefined for cards that take a typed answer. Decided from
 * the card's kind, never from the option labels.
 */
export function requiredChoiceOptions(request: Pick<AlertRequest, 'options' | 'metadata'>): string[] | undefined {
  const kind = request.metadata?.kind;
  if (typeof kind !== 'string' || !CHOICE_ONLY_KINDS.has(kind)) return undefined;
  return Array.isArray(request.options) ? request.options.filter((option): option is string => typeof option === 'string' && option.length > 0) : [];
}

/** The card notice that names the action that works on a choice-only card. */
export function chooseOptionNotice(options: readonly string[], reason?: string): string {
  const quoted = options.map(option => `“${option}”`);
  const list = quoted.length <= 1 ? quoted.join('') : `${quoted.slice(0, -1).join(', ')} or ${quoted[quoted.length - 1]}`;
  const action = list
    ? `This card only accepts one of its options: pick ${list}. Anything you typed is sent with the option you pick.`
    : 'This card only accepts one of its option buttons, and it lists none; refresh the inbox to load its current options.';
  return reason ? `Your answer was not sent (${reason}). ${action}` : action;
}

export function describeHitlAction(request: AlertRequest, _inline = false): AlertActionView {
  const kind = request.metadata?.kind;
  const href = `/inbox#${encodeURIComponent(request.id)}`;
  if (request.resolution) return {
    state: 'resolved', label: 'Request closed',
    instruction: kind === 'yellow-alert' ? '' : savedAlertAnswer(request) ? 'Response recorded. Task outcome is not confirmed by this response.' : 'Request closed without a recorded answer.',
    question: request.question, answer: savedAlertAnswer(request) ?? '(Closed without an answer.)', href, linkLabel: 'View recorded response',
  };
  if (isAlertRequestExpired(request)) return {
    state: 'historical', label: 'Request expired',
    instruction: 'The decision deadline has passed.',
    question: request.question, href, linkLabel: 'View expired request',
  };
  let instruction = '';
  if (kind === 'red-alert') instruction = 'Acknowledgment records that you have seen the alert; it does not repair the issue.';
  if (kind === 'yellow-alert') instruction = '';
  if (kind === 'task-answer-held') instruction = 'Your answer is saved; delivery is still pending.';
  const predictiveRestart = request.id.startsWith('hitl-predictive-action-') && request.question.includes('infra_restart_service');
  if (predictiveRestart) instruction = 'The need for a restart is unverified. Approval may restart the service. “Reject and re-plan” resumes agent planning; it does not simply dismiss the request.';
  const relatedLinks: { href: string; label: string }[] = [];
  if (predictiveRestart || kind === 'red-alert') relatedLinks.push({ href: '/system-monitor', label: 'Review current system status' });
  if (request.taskId && /return_to_authorized|contract.decision/.test(request.question)) relatedLinks.push({ href: `/task/${encodeURIComponent(request.taskId)}#contract-hold`, label: 'Review task contract decision' });
  return {
    state: 'pending', label: predictiveRestart ? 'Restart proposal needs revalidation' : kind === 'yellow-alert' ? 'Executor decision needed' : kind === 'red-alert' ? 'Acknowledgment requested' : kind === 'task-answer-held' ? 'Delivery decision needed' : 'Your input is needed',
    instruction,
    question: request.question,
    reason: typeof request.metadata?.holdReason === 'string' ? request.metadata.holdReason : undefined,
    answer: kind === 'task-answer-held' && typeof request.metadata?.answer === 'string' ? request.metadata.answer : undefined,
    href, linkLabel: kind === 'yellow-alert' ? 'Hold or transfer in Inbox' : kind === 'red-alert' ? 'Acknowledge in Inbox' : kind === 'task-answer-held' ? 'Choose answer delivery' : 'Answer in Inbox',
    // Only guidance that says something the card's controls do not: an
    // acknowledgment that repairs nothing, a saved answer awaiting delivery,
    // a stale restart proposal. The generic "type your answer" line is not
    // shown on the card (2026-10-21: Robert asked for the box to go).
    ...(kind === 'red-alert' || kind === 'task-answer-held' || predictiveRestart ? { guidance: instruction } : {}),
    ...(relatedLinks.length ? { relatedLinks } : {}),
  };
}

function reviewDestination(event: AlertEvent): { href: string; linkLabel: string } {
  if (event.task_id) return { href: `/task/${encodeURIComponent(event.task_id)}`, linkLabel: 'Review current task' };
  if (event.event_type.startsWith('ingestion_')) return { href: '/knowledge-ingestion', linkLabel: 'Review ingestion run history' };
  if (event.event_type.startsWith('feedback.')) return { href: '/mail', linkLabel: 'Review mailbox' };
  if (/^(executor_|cli_gate_|local_llm_|service_|code_freshness_)/.test(event.event_type)) return { href: '/system-monitor', linkLabel: 'Review system status' };
  return { href: '/inbox', linkLabel: 'Check current requests in Inbox' };
}
const TASK_LIFECYCLE = /^(task_(blocked|failed|stale_exit|completed_unreviewed|correction_exhausted|correction_dispatch_failed)|session_resume_(model|settings)_conflict|usage_limit_resume_failed|executor_auth_failure)$/;

export function describeAlertAction(event: AlertEvent, evidence: AlertEvidence = EMPTY_ALERT_EVIDENCE): AlertActionView {
  const hitlId = alertHitlId(event);
  const hitl = hitlId ? evidence.hitls[hitlId] : undefined;
  if (hitl) return describeHitlAction(hitl);
  const destination = hitlId ? { href: `/inbox#${encodeURIComponent(hitlId)}`, linkLabel: 'Check this request in Inbox' } : reviewDestination(event);
  if (event.action_taken) return { state: 'resolved', label: 'Action recorded', instruction: 'An action was recorded. The current outcome is unknown.', ...destination };
  const status = event.task_id ? evidence.tasks[event.task_id]?.status : undefined;
  // A task's terminal state only supersedes its own lifecycle signal. It says
  // nothing about fleet health, third-party replies, or other independent work.
  if (!hitlId && TASK_LIFECYCLE.test(event.event_type) && status && ['completed', 'cancelled', 'archived'].includes(status)) {
    return { state: 'historical', label: 'Historical task alert', instruction: `This task is now ${status}.`, ...destination };
  }
  return {
    state: 'unknown', label: 'Current action status unverified',
    instruction: hitlId ? 'Current request status is unavailable.' : 'Current outcome is unknown.',
    ...destination,
  };
}

type AlertFetcher = (url: string, init?: RequestInit) => Promise<Response>;
export const ALERT_DETAIL_READ_LIMIT = 20;
/** At most one pending snapshot + 20 unique detail reads, four in flight. */
export async function loadAlertEvidence(events: readonly AlertEvent[], fetcher: AlertFetcher = fetch, signal?: AbortSignal): Promise<AlertEvidence> {
  const evidence: AlertEvidence = { hitls: {}, tasks: {} };
  const read = async (url: string): Promise<unknown> => {
    try {
      const timeout = AbortSignal.timeout(5000);
      const res = await fetcher(url, { cache: 'no-store', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      if (!res.ok) return undefined;
      return await res.json();
    } catch { return undefined; }
  };
  if (events.some(event => event.requires_action && alertHitlId(event))) {
    const snapshot = await read('/api/praxis/hitl/pending') as { requests?: unknown } | undefined;
    if (Array.isArray(snapshot?.requests)) {
      evidence.pendingKnown = true;
      evidence.pending = snapshot.requests.filter(isAlertRequest);
      for (const request of evidence.pending) evidence.hitls[request.id] = request;
    }
  }
  const reads = new Map<string, () => Promise<void>>();
  for (const event of events) {
    if (!event.requires_action) continue;
    const id = alertHitlId(event);
    if (id && !evidence.hitls[id]) {
      const url = `/api/praxis/hitl/${encodeURIComponent(id)}`;
      reads.set(url, async () => { const value = await read(url); evidence.hitls[id] = isAlertRequest(value) && value.id === id ? value : undefined; });
    } else if (!id && event.task_id && TASK_LIFECYCLE.test(event.event_type)) {
      const taskId = event.task_id;
      const url = `/api/tasks/${encodeURIComponent(taskId)}`;
      reads.set(url, async () => { const value = await read(url) as { status?: unknown } | undefined; evidence.tasks[taskId] = value && typeof value.status === 'string' ? { status: value.status } : undefined; });
    }
  }
  const queue = [...reads.values()].slice(0, ALERT_DETAIL_READ_LIMIT);
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
    while (queue.length && !signal?.aborted) await queue.shift()!();
  }));
  return evidence;
}
export function isAlertRequest(value: unknown): value is AlertRequest {
  if (!value || typeof value !== 'object') return false;
  const request = value as Partial<AlertRequest>;
  return typeof request.id === 'string' && typeof request.question === 'string';
}
