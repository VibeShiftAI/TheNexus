// Token usage stats + the Praxis usage monitor / model-routing view.
import { API_URL, authFetch } from './shared';

export interface TokenUsageEntry {
    timestamp: string;
    provider: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    cost: number;
    projectId: string | null;
    task: string | null;
}

export interface UsageStats {
    totals: {
        inputTokens: number;
        outputTokens: number;
        totalTokens: number;
        estimatedCostUSD: number;
    };
    byProvider: Record<string, {
        inputTokens: number;
        outputTokens: number;
        totalTokens: number;
        cost: number;
        callCount: number;
    }>;
    byModel: Record<string, {
        inputTokens: number;
        outputTokens: number;
        totalTokens: number;
        cost: number;
        callCount: number;
    }>;
    recentUsage: TokenUsageEntry[];
    projectStats?: {
        inputTokens: number;
        outputTokens: number;
        totalTokens: number;
        cost: number;
        callCount: number;
    };
}

// ═══════════════════════════════════════════════════════════════
// USAGE STATS API
// ═══════════════════════════════════════════════════════════════
export async function getUsageStats(options?: {
    projectId?: string;
    provider?: string;
    days?: number;
}): Promise<UsageStats> {
    const params = new URLSearchParams();
    if (options?.projectId) params.set('projectId', options.projectId);
    if (options?.provider) params.set('provider', options.provider);
    if (options?.days) params.set('days', options.days.toString());

    const baseUrl = API_URL.replace('/projects', '');
    const url = params.toString()
        ? `${baseUrl}/ai/usage?${params.toString()}`
        : `${baseUrl}/ai/usage`;

    const res = await authFetch(url);
    if (!res.ok) {
        const errorText = await res.text();
        throw new Error(`Failed to get usage stats (${res.status}): ${errorText.slice(0, 100)}. Make sure to restart the backend server.`);
    }
    return res.json();
}

/**
 * Reset all usage statistics (requires confirmation)
 */
export async function resetUsageStats(): Promise<{ success: boolean; message: string }> {
    const baseUrl = API_URL.replace('/projects', '');
    const res = await authFetch(`${baseUrl}/ai/usage/reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: 'RESET_ALL_USAGE_STATS' })
    });
    if (!res.ok) {
        const error = await res.json();
        throw new Error(error.error || 'Failed to reset usage stats');
    }
    return res.json();
}


// ── Usage monitor / model routing (Praxis via /api/usage-monitor proxy) ────

export interface UsageWindow {
    startedAt: number;
    endsAt: number;
    events: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
}

export interface UsageRateLimit {
    ts: number;
    windowMinutes: number | null;
    usedPercent: number;
    resetsAt: number | null;
    planType?: string;
    /** Set when a provider reports more than one window of the same length. */
    windowId?: string;
    windowLabel?: string;
    quotaState?: "available" | "exhausted";
    source?: string;
}

/** What Praxis adds to each family from the provider's own meter reports. */
export interface UsageMeterFields {
    meterStatus?: "reported" | "no_meter";
    meterSource?: string;
    /** When Praxis last heard from the provider's meter; null when it never has. */
    lastObservedAt?: number | null;
    meterNote?: string;
    /** The nearest sign of a spent quota when there is no reading (Praxis src/usage/provider-meters.ts nearestSignal). */
    nearestSignal?: string;
}

/** How the last `agy usage --json` check went (Praxis src/usage/usage-monitor.ts getUsageReport). */
export interface AntigravityProbeFields {
    /** unavailable: the last check failed; reported: it answered; unobserved: no result on record. */
    probeStatus?: "unavailable" | "reported" | "unobserved";
    /** When the last check ended (the failure, else the last good read); null when there is none. */
    lastAttemptAt?: number | null;
}

export interface UsageFamilyState {
    today: {
        events: number;
        inputTokens: number;
        outputTokens: number;
        cacheReadTokens: number;
        cacheWriteTokens: number;
        byModel: Record<string, { events: number; inputTokens: number; outputTokens: number }>;
        estCostUsd: number | null;
        pricedSubtotalUsd?: number;
        unpricedEvents?: number;
    };
    window: UsageWindow | null;
    rateLimits: UsageRateLimit[];
    limit: { coolingDown: boolean; lastHitAt: number | null; resetAt: number | null };
}

export interface RoutingDecision {
    ts: string;
    task_id: string | null;
    task_title: string | null;
    complexity: number | null;
    /** The router's risk score (1-5); null on a decision made before risk was scored (2026-12-03): not scored, never low. */
    risk?: number | null;
    /** Who scored the risk: the scorer model, or "heuristic" (beside a council complexity, or the scorer was unavailable). */
    risk_scorer?: string | null;
    /** The ladder position the pick was made at: the higher of complexity and risk, except on a retry. Null on older decisions. */
    ladder_position?: number | null;
    confidence: number | null;
    scorer: string | null;
    executor: string | null;
    model: string | null;
    thinking_level: string | null;
    applied: number;
    rationale: string | null;
}

export interface UsageMonitorState {
    generatedAt: number;
    families: {
        claude: UsageFamilyState & UsageMeterFields;
        codex: UsageFamilyState & UsageMeterFields;
        /** Account allowance as reported by the signed-in CLI. */
        antigravity?: { rateLimits: UsageRateLimit[] } & UsageMeterFields & AntigravityProbeFields;
    };
    recentDecisions: RoutingDecision[];
}

export async function getUsageMonitorState(): Promise<UsageMonitorState> {
    const baseUrl = API_URL.replace(/\/projects$/, '');
    const res = await authFetch(`${baseUrl}/usage-monitor/state`);
    if (!res.ok) throw new Error("Failed to load usage monitor state");
    return res.json();
}
