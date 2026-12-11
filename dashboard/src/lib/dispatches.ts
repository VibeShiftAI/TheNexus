/**
 * Dispatch history + manual dispatch API client for the task screen.
 *
 * History rows live in the Nexus DB (server/routes/dispatches.js), written by
 * Praxis's executor seam. Dispatch/follow-up actions relay through the Nexus
 * server to Praxis (:4000 /api/praxis/* → :54322).
 */

import type { UsageSource } from './usage-source';
import { authFetch } from './nexus/shared';
import { operatorFetch } from './local-operator-session';

export type DispatchOutcome =
    | 'running'
    | 'success'
    | 'failure'
    | 'timeout'
    | 'needs_input'
    | 'cancelled';

export type DispatchExecutor = 'antigravity' | 'codex' | 'claude-code' | 'openrouter';

export interface TaskDispatch {
    id: string;
    task_id: string;
    project_id: string | null;
    kind: 'dispatch' | 'follow_up';
    parent_id: string | null;
    executor: DispatchExecutor | string;
    model: string | null;
    /** Tokens this run consumed, when recorded (else null). */
    tokens?: number | null;
    /** 1 when `tokens` is an estimate from text volume rather than an exact count. */
    tokens_estimated?: number | null;
    /** measured | estimated | unavailable | unknown, as the server marks `tokens`. */
    tokens_source?: UsageSource;
    prompt: string | null;
    instructions: string | null;
    output: string | null;
    error: string | null;
    outcome: DispatchOutcome | string;
    session_id: string | null;
    workspace: string | null;
    log_path: string | null;
    started_at: string;
    completed_at: string | null;
}

/** Executors whose runs take a follow-up prompt: the ones Praxis resumes (FOLLOW_UP_EXECUTORS, Praxis src/executors/follow-up.ts). */
export const RESUMABLE_EXECUTORS = new Set(['claude-code', 'codex']);

export function canFollowUp(dispatch: TaskDispatch): boolean {
    return (
        dispatch.outcome !== 'running' &&
        Boolean(dispatch.session_id) &&
        Boolean(dispatch.workspace) &&
        RESUMABLE_EXECUTORS.has(dispatch.executor)
    );
}

export async function getTaskDispatches(taskId: string, limit = 50, includeId?: string | null): Promise<TaskDispatch[]> {
    const res = await fetch(
        `/api/dispatches?task_id=${encodeURIComponent(taskId)}&limit=${limit}${includeId ? `&include_id=${encodeURIComponent(includeId)}` : ""}&_cb=${Date.now()}`,
        { cache: 'no-store' },
    );
    if (!res.ok) throw new Error(`Failed to load dispatch history (${res.status})`);
    const body = (await res.json()) as { dispatches?: TaskDispatch[] };
    return body.dispatches ?? [];
}

export interface DispatchTaskInput {
    taskId: string;
    executor?: string;
    model?: string;
    /** Provider for an explicitly selected provider-backed model route. */
    provider?: string;
    instructions?: string;
    force?: boolean;
    /**
     * A HUMAN pressed the button.
     *
     * Praxis's autonomy pause gate is DEFAULT-DENY — a caller is treated as
     * autonomous unless it says otherwise, so a dispatch path added later is
     * paused-safe by omission. Operator-initiated dispatches pass, because
     * pausing autonomy is not the same as taking the controls away.
     *
     * Deliberately NOT defaulted here. The claim "a person did this" has to be
     * made at the call site where the person actually is (the Dispatch button),
     * not buried in a shared helper where a future automated caller would
     * inherit it silently.
     */
    operator?: boolean;
}

export interface DispatchTaskResult {
    ok: boolean;
    reply: string;
    /** True when Praxis refused (duplicate run, terminal status, …). */
    refused: boolean;
}

/** Immediately dispatch a task to a CLI executor via Praxis. */
export async function dispatchTask(input: DispatchTaskInput): Promise<DispatchTaskResult> {
    const res = await (input.operator ? operatorFetch : authFetch)('/api/praxis/dispatch/task', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            taskId: input.taskId,
            ...(input.executor ? { executor: input.executor } : {}),
            ...(input.model ? { model: input.model } : {}),
            ...(input.provider ? { provider: input.provider } : {}),
            ...(input.instructions ? { instructions: input.instructions } : {}),
            ...(input.force ? { force: true } : {}),
            ...(input.operator ? { operator: true } : {}),
        }),
    });
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; reply?: string; error?: string };
    if (res.status === 409) {
        return { ok: false, refused: true, reply: body.reply || 'Praxis refused the dispatch.' };
    }
    if (!res.ok) throw new Error(body.error || `Dispatch failed (${res.status})`);
    return { ok: body.ok !== false, refused: false, reply: body.reply || 'Dispatched.' };
}

export interface FollowUpInput {
    taskId: string;
    projectId?: string | null;
    executor: string;
    sessionId: string;
    prompt: string;
    workspace: string;
    model?: string | null;
    parentDispatchId?: string | null;
}

/** Send a follow-up prompt into a finished dispatch's saved CLI session. */
export async function sendFollowUp(input: FollowUpInput): Promise<{ dispatchId: string }> {
    const res = await fetch('/api/praxis/dispatch/follow-up', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
    });
    const body = (await res.json().catch(() => ({}))) as { dispatchId?: string; error?: string };
    if (!res.ok || !body.dispatchId) {
        throw new Error(body.error || `Follow-up failed (${res.status})`);
    }
    return { dispatchId: body.dispatchId };
}
