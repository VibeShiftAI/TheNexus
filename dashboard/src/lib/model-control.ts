import { getAuthHeader } from "@/lib/auth";

export interface ModelControlOption {
    value: string;
    label: string;
    description?: string;
    resolvedLabel?: string;
    source?: string;
}

export interface ResolvedModelControl {
    requestedAssignment?: string | null;
    resolvedModelId?: string;
    provider?: string;
    apiModelId?: string;
    label?: string;
    source?: string;
    localOnlyActive?: boolean;
    localOnlyReason?: string | null;
    fallbackUsed?: boolean;
    fallbackReason?: string | null;
}

export interface ModelControlProbeResult {
    mode: "resolve" | "live";
    live: boolean;
    resolved: ResolvedModelControl;
    response?: string;
    usage?: Record<string, unknown> | null;
    snapshot?: ModelExecutionSnapshot | null;
}

export interface ModelControlAlias {
    alias: string;
    target: string;
    description?: string | null;
    is_active?: boolean;
    project_id?: string;
}

export interface ModelControlModel {
    id: string;
    name?: string;
    display_name?: string;
    provider?: string;
    api_model_id?: string;
    apiModelId?: string;
    capabilities?: Record<string, boolean>;
    parameters?: Record<string, unknown>;
    default_parameters?: Record<string, unknown>;
    family?: string;
    version_sort?: string;
    availability_status?: string;
    discovered_at?: string;
    last_seen_at?: string;
    is_active?: boolean;
}

export interface ModelControlOptionsResponse {
    models?: ModelControlModel[];
    aliases?: ModelControlAlias[];
    projectAliases?: ModelControlAlias[];
    localOnly?: { enabled: boolean; reason: string | null };
    policy?: ModelControlPolicy | null;
    projectPolicy?: ModelControlPolicy | null;
    /** Default model for Praxis claude-code dispatches (api model id). */
    claudeDefault?: string;
    /** Default model for Praxis codex dispatches ("" = codex CLI default). */
    codexDefault?: string;
    /** Default model for Praxis antigravity dispatches — an `agy models` display name ("" = agy CLI default). */
    antigravityDefault?: string;
    /**
     * Per-model default thinking level ({ apiModelId: level }). Applied by
     * Praxis when a dispatch carries no explicit thinking level. Antigravity
     * models are absent by design — agy has no reasoning-effort knob.
     */
    thinkingLevels?: Record<string, string>;
    /** Backend chain for Praxis's autonomous system-agent runs. */
    agentBackend?: AgentBackendConfig;
    /** Backend fronting Praxis interactive chat (permanent CLI session or legacy loop). */
    chatBackend?: ChatBackend;
    /** Key-aware routing: which dispatch routes have a live credential right now. */
    credentials?: CredentialRoutingState | null;
    /**
     * Codex entries from the model registry (the same list /codex-models
     * serves). Pickers read the whole registry through getAvailableModels.
     */
    codexModels?: CodexModelOption[];
    /** Every current CLI model as a role assignment, from the model registry. */
    cliAssignments?: CliAssignmentOption[];
}

/** A `cli:<backend>[/<model>]` role assignment the role picker can offer. */
export interface CliAssignmentOption {
    value: string;
    label: string;
    backend: string;
    /** Efforts the CLI accepts for this model ([] for the bare CLI default). */
    efforts: string[];
}

/** One Codex model the dropdowns can offer and the codex CLI will accept as --model. */
export interface CodexModelOption {
    id: string;
    label: string;
    defaultEffort?: string | null;
    efforts?: string[];
    /** Provider flagged this slug for retirement; upgradeTo is its replacement. */
    deprecated?: boolean;
    upgradeTo?: string;
}

// ─── Key-aware routing ────────────────────────────────────────────────────
// Which routes can actually spend a credential, so a dead key is excluded in
// the picker rather than discovered as a 402 halfway through a run. Server
// truth: server/services/provider-credentials.js.

/**
 * Why a route is excluded. `null` on a healthy route. `missing_key` is the
 * certainty (no provider key present at all); the rest are inferred from
 * observed dispatch failures.
 */
export type CredentialFailureCode = "missing_key" | "usage_limit" | "no_credit" | "unauthorized";

export interface CredentialModelBlock {
    model: string;
    code: CredentialFailureCode | string;
    reason: string;
    /** ISO time the provider says the window reopens, when it advertised one. */
    until: string | null;
    observedAt: string | null;
}

export interface CredentialExecutorLane {
    name: string;
    provider: string;
    /** What this executor actually spends ("Claude subscription"). */
    credential: string;
    /** How it authenticates — `api_key` lanes are excluded when the key is absent. */
    kind: "subscription" | "api_key";
    /** True only for `api_key` lanes; the subscription CLIs need no key. */
    requiresApiKey: boolean;
    /** The env var satisfying an api_key lane, when one is present. */
    keyVar: string | null;
    /** `unknown` = the evidence store is unreadable; treat as allowed, not verified. */
    status: "ok" | "blocked" | "unknown";
    code: CredentialFailureCode | string | null;
    reason: string | null;
    until: string | null;
    observedAt: string | null;
    /** Per-model cooldowns — the lane is live, these specific models are not. */
    blockedModels: CredentialModelBlock[];
}

export interface CredentialProviderLane {
    provider: string;
    credential: string;
    kind: "api_key";
    envVars: string[];
    keyVar: string | null;
    status: "ok" | "missing_key";
    reason: string | null;
}

export interface CredentialRoutingState {
    checkedAt: string;
    executors: CredentialExecutorLane[];
    providers: CredentialProviderLane[];
    evidence: {
        source: string;
        available: boolean;
        windowHours: number;
        rowsScanned: number;
    };
}

export async function getCredentialRouting(): Promise<CredentialRoutingState> {
    const response = await fetch(`/api/model-control/credentials`, {
        credentials: "include",
        headers: { ...getAuthHeader() as any },
        cache: "no-store",
    });
    if (!response.ok) throw new Error(`Failed to load credential routing: ${response.status}`);
    return response.json();
}

export type AgentBackend = "codex" | "claude-code" | "antigravity" | "gemini";
export const AGENT_BACKENDS: AgentBackend[] = ["codex", "claude-code", "antigravity", "gemini"];
export const AGENT_BACKEND_LABELS: Record<AgentBackend, string> = {
    codex: "Codex CLI (ChatGPT subscription)",
    "claude-code": "Claude Code CLI (Claude subscription)",
    antigravity: "Antigravity CLI (signed-in account)",
    gemini: "Gemini API (per-token)",
};

export interface AgentBackendConfig {
    backend: AgentBackend;
    fallbacks: AgentBackend[];
}

export type ChatBackend = "claude-code" | "codex" | "antigravity" | "off";
export const CHAT_BACKENDS: ChatBackend[] = ["claude-code", "codex", "antigravity", "off"];
export const CHAT_BACKEND_LABELS: Record<ChatBackend, string> = {
    "claude-code": "Claude session (Claude subscription)",
    codex: "Codex session (ChatGPT subscription)",
    antigravity: "Antigravity session (signed-in account)",
    off: "Legacy routed LLM (per-token)",
};

/** Human name for a claude-* slug: "claude-fable-5" → "Fable 5", "claude-haiku-4-5-20251001" → "Haiku 4.5". */
export function formatClaudeModelName(slug: string): string {
    const match = slug.trim().match(/^claude-([a-z]+)-(\d+(?:-\d+)?)/);
    if (!match) return slug.trim();
    return `${match[1][0].toUpperCase()}${match[1].slice(1)} ${match[2].replace("-", ".")}`;
}

export interface ModelControlPolicy {
    enabled: boolean;
    requiredCapabilities: string[];
    fallbackChain: string[];
    budget?: {
        dailyTokenLimit?: number | null;
        dailyCostLimit?: number | null;
        autoLocalOnly?: boolean;
        providerLimits?: Record<string, {
            dailyTokenLimit?: number | null;
            dailyCostLimit?: number | null;
        }>;
    };
}

export interface ModelBudgetProviderStatus {
    dailyTokensUsed: number;
    dailyCostUsed: number;
    dailyTokenLimit?: number | null;
    dailyCostLimit?: number | null;
    exceeded: boolean;
    reason?: string | null;
}

export interface ModelBudgetStatus extends ModelBudgetProviderStatus {
    byProvider: Record<string, ModelBudgetProviderStatus>;
}

export interface ModelExecutionSnapshot {
    id: string;
    requested_assignment?: string | null;
    resolved_model_id?: string | null;
    provider?: string | null;
    api_model_id?: string | null;
    parameters_summary?: Record<string, unknown> | null;
    source?: string | null;
    local_only_active?: boolean;
    local_only_reason?: string | null;
    fallback_used?: boolean;
    fallback_reason?: string | null;
    project_id?: string | null;
    task_id?: string | null;
    calendar_event_id?: string | null;
    workflow_id?: string | null;
    workflow_run_id?: string | null;
    node_id?: string | null;
    conversation_id?: string | null;
    message_id?: string | null;
    command_id?: string | null;
    created_at?: string | null;
}

export interface ModelExecutionResponse {
    snapshots: ModelExecutionSnapshot[];
    total: number;
    limit: number;
    offset: number;
}

export interface ModelDiscoveryProviderStatus {
    provider: string;
    status: "ok" | "skipped" | "error" | string;
    rawCount: number;
    modelCount: number;
    message?: string;
}

export interface ModelDiscoveryResult {
    models: ModelControlModel[];
    providers: ModelDiscoveryProviderStatus[];
    summary: Record<string, string>;
    elapsedMs: number;
    discoveredAt: string;
}

export async function getModelControlState(projectId?: string | null): Promise<ModelControlOptionsResponse> {
    const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
    const response = await fetch(`/api/model-control/options${query}`, {
        credentials: "include",
        headers: { ...getAuthHeader() as any },
    });
    if (!response.ok) throw new Error(`Failed to load model-control state: ${response.status}`);
    return response.json();
}

/**
 * OpenRouter entries from the roster — the FREE lane's models.
 *
 * Unlike the three CLI executors these are not backed by a subscription, so a
 * dropdown offering one is offering a $0 route. Praxis prices every slug
 * against OpenRouter's catalog before it spawns, so a model that stopped being
 * free is refused at dispatch rather than billed.
 */
export function filterOpenRouterModels(models: ModelControlModel[] | undefined): ModelControlModel[] {
    return (models || []).filter(m => (m.provider || "").toLowerCase() === "openrouter");
}

// ─── Model registry ───────────────────────────────────────────────────────
// The one list of models each executor CLI offers. Praxis builds it from each
// CLI's own model list (data/model-registry.json); the Nexus serves it whole at
// /api/model-control/available-models. Every Claude Code, Codex and
// Antigravity picker reads it; none keeps a model list of its own.

export type RegistryExecutor = "claude-code" | "codex" | "antigravity";
export const REGISTRY_EXECUTORS: RegistryExecutor[] = ["claude-code", "codex", "antigravity"];

/** One model a CLI offers, as the registry records it. */
export interface RegistryModel {
    id: string;
    label: string;
    efforts: string[];
    /** false: the CLI hides it, so it is never offered. */
    listed: boolean;
    /** false: an older model the CLI still accepts. */
    current?: boolean;
    defaultEffort?: string;
    minCliVersion?: string;
    upgradeTo?: string;
    priority?: number;
    /** Antigravity: effort to the display name agy pins ("Gemini 4 Argon (High)"). */
    displayByEffort?: Record<string, string>;
}

export interface RegistryExecutorEntry {
    executor: RegistryExecutor;
    cliVersion?: string;
    source: string;
    fetchedAt?: string;
    /** Set when Praxis could not refresh this CLI's list; says why. */
    stale?: string;
    models: RegistryModel[];
}

export interface AvailableModels {
    schemaVersion: 1;
    generatedAt: string;
    executors: Partial<Record<RegistryExecutor, RegistryExecutorEntry>>;
}

/** The whole registry, or null when Praxis has not written one yet (404). */
export async function getAvailableModels(): Promise<AvailableModels | null> {
    const response = await fetch(`/api/model-control/available-models`, {
        credentials: "include",
        headers: { ...getAuthHeader() as any },
        cache: "no-store",
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Failed to load available models: ${response.status}`);
    const data = await response.json();
    return data?.schemaVersion === 1 && data.executors && typeof data.executors === "object"
        ? (data as AvailableModels)
        : null;
}

/** Offerable models for one CLI, current ones first, hidden ones removed; [] without a registry. */
export function registryModels(
    registry: AvailableModels | null | undefined,
    executor: RegistryExecutor,
    { currentOnly = false }: { currentOnly?: boolean } = {},
): RegistryModel[] {
    const models = registry?.executors?.[executor]?.models;
    if (!Array.isArray(models)) return [];
    const visible = models.filter(m => m && m.listed !== false && (!currentOnly || m.current !== false));
    return [...visible.filter(m => m.current !== false), ...visible.filter(m => m.current === false)];
}

/** Claude ids name a version line; a dated id ("claude-haiku-4-5-20251001") is the same model. */
function claudeVersionKey(id: string): string | null {
    const match = id.match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/);
    return match ? `${match[1]}:${Number(match[2])}.${Number(match[3] || 0)}` : null;
}

/** The registry entry an id names (exact id, or a dated Claude alias), searching CLIs in order. */
export function findRegistryModel(
    registry: AvailableModels | null | undefined,
    id: string,
    executors: RegistryExecutor[] = REGISTRY_EXECUTORS,
): RegistryModel | null {
    const text = (id || "").trim();
    if (!text || !registry) return null;
    for (const executor of executors) {
        const models = registry.executors?.[executor]?.models || [];
        const exact = models.find(m => m.id === text);
        if (exact) return exact;
        if (executor === "claude-code") {
            const key = claudeVersionKey(text);
            const alias = key ? models.find(m => claudeVersionKey(m.id) === key) : undefined;
            if (alias) return alias;
        }
    }
    return null;
}

/** Display name for a model id, or null when the registry does not know it. */
export function registryModelLabel(
    registry: AvailableModels | null | undefined,
    id: string,
    executors?: RegistryExecutor[],
): string | null {
    return findRegistryModel(registry, id, executors)?.label || null;
}

/** Efforts the CLI reports for a model, or null when the registry cannot say. */
export function registryModelEfforts(
    registry: AvailableModels | null | undefined,
    id: string,
    executors: RegistryExecutor[] = ["claude-code", "codex"],
): string[] | null {
    const efforts = findRegistryModel(registry, id, executors)?.efforts;
    return Array.isArray(efforts) && efforts.length ? efforts : null;
}

/** One entry for a model dropdown: `value` is what the executor stores. */
export interface RegistryPickerOption {
    value: string;
    label: string;
    /** An older model the CLI still accepts; pickers list these after the current ones. */
    older: boolean;
}

/**
 * Dropdown entries for one CLI, current models first. Claude labels read
 * "Claude Opus 5.5"; Antigravity values are agy display names, one per effort,
 * because agy pins display names, not ids.
 */
/**
 * A model agy lists today with its level in the name ("Gemini 4 Neon (High)"),
 * for notes that say where agy's level lives; null without a registry. Taken
 * from the registry because a hand-written example went stale once agy's
 * model list moved on.
 */
export function agyVariantExample(registry: AvailableModels | null | undefined): string | null {
    for (const model of registryModels(registry, "antigravity", { currentOnly: true })) {
        const name = Object.values(model.displayByEffort || {})[0];
        if (name) return name;
    }
    return null;
}

export function registryPickerOptions(
    registry: AvailableModels | null | undefined,
    executor: RegistryExecutor,
): RegistryPickerOption[] {
    return registryModels(registry, executor).flatMap(model => {
        const older = model.current === false;
        const label = model.label || model.id;
        if (executor === "antigravity") {
            const names = Object.values(model.displayByEffort || {});
            return (names.length ? names : [label]).map(name => ({ value: name, label: name, older }));
        }
        const named = executor === "claude-code" && !/^claude\b/i.test(label) ? `Claude ${label}` : label;
        return [{
            value: model.id,
            label: model.upgradeTo ? `${named} (deprecated → ${model.upgradeTo})` : named,
            older,
        }];
    });
}

/** API model id for a roster entry (dropdown value used for dispatch). */
export function apiModelIdOf(model: ModelControlModel): string {
    return model.api_model_id || model.apiModelId || model.id;
}

export async function getClaudeDefaultModel(): Promise<string> {
    const response = await fetch(`/api/model-control/claude-default`, {
        credentials: "include",
        headers: { ...getAuthHeader() as any },
    });
    if (!response.ok) throw new Error(`Failed to load claude default: ${response.status}`);
    const data = await response.json();
    return data.model || "claude-opus-5-5";
}

export async function setClaudeDefaultModel(model: string): Promise<string> {
    const response = await fetch(`/api/model-control/claude-default`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...getAuthHeader() as any },
        body: JSON.stringify({ model }),
    });
    if (!response.ok) throw new Error(`Failed to update claude default: ${response.status}`);
    const data = await response.json();
    return data.model;
}

/**
 * Per-model default thinking levels. `level` of "" or "default" clears a
 * model's entry (back to whatever the CLI does on its own).
 */
export async function setThinkingLevel(model: string, level: string): Promise<Record<string, string>> {
    const response = await fetch(`/api/model-control/thinking-levels`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...getAuthHeader() as any },
        body: JSON.stringify({ model, level }),
    });
    if (!response.ok) throw new Error(`Failed to update thinking level: ${response.status}`);
    const data = await response.json();
    return (data.levels ?? {}) as Record<string, string>;
}

/** Set the codex-dispatch default model ("" = codex CLI default). */
export async function setCodexDefaultModel(model: string): Promise<string> {
    const response = await fetch(`/api/model-control/codex-default`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...getAuthHeader() as any },
        body: JSON.stringify({ model }),
    });
    if (!response.ok) throw new Error(`Failed to update codex default: ${response.status}`);
    const data = await response.json();
    return data.model ?? "";
}

/** Set the antigravity-dispatch default model — an `agy models` display name ("" = agy CLI default). */
export async function setAntigravityDefaultModel(model: string): Promise<string> {
    const response = await fetch(`/api/model-control/antigravity-default`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...getAuthHeader() as any },
        body: JSON.stringify({ model }),
    });
    if (!response.ok) throw new Error(`Failed to update antigravity default: ${response.status}`);
    const data = await response.json();
    return data.model ?? "";
}

export async function setAgentBackend(config: AgentBackendConfig): Promise<AgentBackendConfig> {
    const response = await fetch(`/api/model-control/agent-backend`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...getAuthHeader() as any },
        body: JSON.stringify(config),
    });
    if (!response.ok) throw new Error(`Failed to update agent backend: ${response.status}`);
    return response.json();
}

export async function setChatBackend(backend: ChatBackend): Promise<ChatBackend> {
    const response = await fetch(`/api/model-control/chat-backend`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...getAuthHeader() as any },
        body: JSON.stringify({ backend }),
    });
    if (!response.ok) throw new Error(`Failed to update chat backend: ${response.status}`);
    const data = await response.json();
    return data.backend as ChatBackend;
}

// ─── Praxis Terminal chat config (backend + model + thinking level) ────────

/**
 * Reasoning-effort tiers. Which of these a given model actually accepts is
 * decided server-side (model-discovery's per-family map) and arrives on
 * ChatConfig.thinkingTiers — never assume the full set is offerable.
 */
export type ChatThinkingLevel =
    | "default" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra";
/** The union of every tier; the offerable subset is per-model. */
export const CHAT_THINKING_LEVELS: ChatThinkingLevel[] = [
    "default", "low", "medium", "high", "xhigh", "max", "ultra",
];
/**
 * What every server understood before per-model tiers existed — the safe
 * fallback when a response carries no thinkingTiers.
 */
export const LEGACY_CHAT_THINKING_LEVELS: ChatThinkingLevel[] = [
    "default", "low", "medium", "high",
];
export const CHAT_THINKING_LABELS: Record<ChatThinkingLevel, string> = {
    default: "Default",
    low: "Low",
    medium: "Medium",
    high: "High",
    xhigh: "X-High",
    max: "Max",
    ultra: "Ultra",
};

export interface ChatConfig {
    backend: ChatBackend;
    /** Chat-only model overrides; empty string = the executor's default-model chain. */
    claudeModel: string;
    codexModel: string;
    antigravityModel?: string;
    thinkingLevel: ChatThinkingLevel;
    /**
     * Tiers the effective chat model supports, in ascending order and always
     * led by "default". Server-derived — render the picker from this, not from
     * CHAT_THINKING_LEVELS. Optional so an older server still renders.
     */
    thinkingTiers?: ChatThinkingLevel[];
}

export async function getChatConfig(): Promise<ChatConfig> {
    const response = await fetch(`/api/model-control/chat-config`, {
        credentials: "include",
        headers: { ...getAuthHeader() as any },
    });
    if (!response.ok) throw new Error(`Failed to load chat config: ${response.status}`);
    return response.json();
}

export async function saveChatConfig(update: Partial<ChatConfig>): Promise<ChatConfig> {
    const response = await fetch(`/api/model-control/chat-config`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...getAuthHeader() as any },
        body: JSON.stringify(update),
    });
    if (!response.ok) throw new Error(`Failed to update chat config: ${response.status}`);
    return response.json();
}

export async function getModelControlOptions(projectId?: string | null): Promise<ModelControlOption[]> {
    const data = await getModelControlState(projectId);

    const projectAliases = (data.projectAliases || []).map(alias => ({
        value: `alias:${alias.alias}`,
        label: alias.alias,
        description: alias.description || alias.target,
        source: "project"
    }));
    const globalAliases = (data.aliases || []).map(alias => ({
        value: `alias:${alias.alias}`,
        label: alias.alias,
        description: alias.description || alias.target,
        source: "global"
    }));
    const models = (data.models || []).map(model => ({
        value: `model:${model.id}`,
        label: model.display_name || model.name || model.id,
        description: `${model.provider || "model"} / ${model.api_model_id || model.apiModelId || model.id}`,
        source: "model"
    }));

    const seen = new Set<string>();
    return [...projectAliases, ...globalAliases, ...models].filter(option => {
        if (seen.has(option.value)) return false;
        seen.add(option.value);
        return true;
    });
}

export async function resolveModelAssignment(input: { model_assignment?: string | null; projectId?: string | null; role?: string }): Promise<ResolvedModelControl> {
    const response = await fetch("/api/model-control/resolve", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...getAuthHeader() as any },
        body: JSON.stringify(input),
    });
    if (!response.ok) throw new Error(`Failed to resolve model assignment: ${response.status}`);
    return response.json();
}

export async function runModelControlProbe(input: {
    mode: "resolve" | "live";
    model_assignment?: string | null;
    projectId?: string | null;
    role?: string;
    prompt?: string;
}): Promise<ModelControlProbeResult> {
    const response = await fetch("/api/model-control/probe", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...getAuthHeader() as any },
        body: JSON.stringify(input),
    });
    if (!response.ok) throw new Error(`Failed to run model-control probe: ${response.status}`);
    return response.json();
}

export async function getModelExecutionSnapshots(filters: {
    projectId?: string | null;
    taskId?: string | null;
    calendarEventId?: string | null;
    workflowId?: string | null;
    provider?: string | null;
    resolvedModelId?: string | null;
    fallbackUsed?: boolean;
    localOnlyActive?: boolean;
    limit?: number;
    offset?: number;
} = {}): Promise<ModelExecutionResponse> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) {
        if (value !== undefined && value !== null && value !== "") {
            params.set(key, String(value));
        }
    }
    const query = params.toString() ? `?${params.toString()}` : "";
    const response = await fetch(`/api/model-control/executions${query}`, {
        credentials: "include",
        headers: { ...getAuthHeader() as any },
        cache: "no-store",
    });
    if (!response.ok) throw new Error(`Failed to load model execution snapshots: ${response.status}`);
    return response.json();
}

export async function runModelDiscovery(): Promise<ModelDiscoveryResult> {
    const response = await fetch("/api/model-control/discover", {
        method: "POST",
        credentials: "include",
        headers: { ...getAuthHeader() as any },
    });
    if (!response.ok) throw new Error(`Failed to run model discovery: ${response.status}`);
    return response.json();
}

export async function getModelBudgetStatus(projectId?: string | null): Promise<ModelBudgetStatus> {
    const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
    const response = await fetch(`/api/model-control/budget-status${query}`, {
        credentials: "include",
        headers: { ...getAuthHeader() as any },
        cache: "no-store",
    });
    if (!response.ok) throw new Error(`Failed to load model budget status: ${response.status}`);
    return response.json();
}

export async function setLocalOnlyMode(enabled: boolean, reason?: string | null): Promise<{ enabled: boolean; reason: string | null }> {
    const response = await fetch("/api/model-control/local-only", {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...getAuthHeader() as any },
        body: JSON.stringify({ enabled, reason: reason || null }),
    });
    if (!response.ok) throw new Error(`Failed to update local-only mode: ${response.status}`);
    return response.json();
}

export async function setGlobalModelPolicy(policy: ModelControlPolicy): Promise<ModelControlPolicy> {
    const response = await fetch("/api/model-control/policy", {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...getAuthHeader() as any },
        body: JSON.stringify(policy),
    });
    if (!response.ok) throw new Error(`Failed to update model policy: ${response.status}`);
    return response.json();
}

export async function setProjectModelPolicy(projectId: string, policy: ModelControlPolicy): Promise<ModelControlPolicy> {
    const response = await fetch(`/api/model-control/projects/${encodeURIComponent(projectId)}/policy`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...getAuthHeader() as any },
        body: JSON.stringify(policy),
    });
    if (!response.ok) throw new Error(`Failed to update project model policy: ${response.status}`);
    return response.json();
}

export async function getLocalOnlyMode(projectId?: string | null): Promise<{ enabled: boolean; reason: string | null }> {
    const data = await getModelControlState(projectId);
    return data.localOnly || { enabled: false, reason: null };
}

/** The server's own sentence for a refused save (local_default edits explain what is missing), else the status. */
async function refusal(response: Response, fallback: string): Promise<Error> {
    const body = await response.json().catch(() => null);
    return new Error(typeof body?.message === "string" && body.message ? body.message : `${fallback}: ${response.status}`);
}

export async function upsertGlobalModelAlias(alias: string, input: { target: string; description?: string | null; is_active?: boolean }): Promise<ModelControlAlias> {
    const response = await fetch(`/api/model-control/aliases/${encodeURIComponent(alias)}`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...getAuthHeader() as any },
        body: JSON.stringify(input),
    });
    if (!response.ok) throw await refusal(response, "Failed to save global alias");
    return response.json();
}

export async function upsertProjectModelAlias(projectId: string, alias: string, input: { target: string; description?: string | null }): Promise<ModelControlAlias> {
    const response = await fetch(`/api/model-control/projects/${encodeURIComponent(projectId)}/aliases/${encodeURIComponent(alias)}`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...getAuthHeader() as any },
        body: JSON.stringify(input),
    });
    if (!response.ok) throw await refusal(response, "Failed to save project alias");
    return response.json();
}

// ─── The local model (task fa032fc0) ─────────────────────────────────────
// Chosen under Model Control from LM Studio's own list of downloaded models.
// Shapes mirror server/services/local-model-selection.js (panel, select,
// restore); Praxis's part mirrors Praxis src/llm/local-model-selection.ts.

/** "tested": the Praxis capability table has an entry. "conservative": Praxis uses its conservative defaults. "unknown": Praxis did not answer. */
export type LocalModelHandling = "tested" | "conservative" | "unknown";

export interface LocalModelOption {
    key: string;
    label: string;
    publisher: string | null;
    sizeBytes: number | null;
    params: string | null;
    quantization: string | null;
    format: string | null;
    maxContext: number | null;
    /** The context length saved in the model's LM Studio load profile; null when none is saved. */
    savedContext: number | null;
    loaded: boolean;
    loadedContext: number | null;
    handling: LocalModelHandling;
    selectable: boolean;
    unavailableReason: string | null;
    active: boolean;
    waiting: boolean;
}

/** A listing row the panel does not offer (an embedding model, or no model key), with why. */
export interface LocalModelHiddenRow {
    key: string | null;
    label: string;
    type: string | null;
    reason: string;
}

/** One piece of local work a switch waits for: a Studio job in Nexus, or a Praxis job or call. */
export interface LocalWorkItem {
    kind: "local_job" | "local_call" | "studio_job";
    label: string;
    id?: string;
    since?: string;
    count?: number;
}

/** A recorded switch (table local_model_switches). */
export interface LocalModelSwitch {
    id: string;
    selection_id: string;
    action: string;
    from_model: string | null;
    from_label: string | null;
    to_model: string;
    to_label: string | null;
    surface: string;
    requested_at: string;
    status: "waiting" | "applied" | "replaced" | string;
    applied_at: string | null;
    replaced_at: string | null;
    details?: { note?: string; savedContext?: number } | null;
}

/** What Praxis answered for GET /local-model, or why it could not be asked. */
export interface PraxisLocalModelState {
    reachable: boolean;
    error?: string;
    active?: string;
    source?: "nexus" | "env_fallback";
    since?: string;
    fallback?: { reason: string; envModel: string; since: string };
    pending?: {
        model: string;
        selectionId: string;
        requestedAt: string | null;
        surface: string | null;
        waitingFor: LocalWorkItem[];
        nexusWaitingFor: LocalWorkItem[];
        applying: boolean;
        lastError?: string;
    };
    lastSync?: { at: string; ok: boolean; trigger: string; error?: string };
    tested?: string[];
}

export interface LocalModelPanel {
    active: { model: string; label: string; rowId: string } | null;
    selection: {
        selectionId: string;
        model: string;
        label: string;
        action: string;
        surface: string | null;
        requestedAt: string | null;
        status: string | null;
        appliedAt: string | null;
    } | null;
    waiting: { model: string; label: string; requestedAt: string | null; studio: LocalWorkItem[]; praxis: LocalWorkItem[] } | null;
    praxis: PraxisLocalModelState;
    options: LocalModelOption[];
    hidden: LocalModelHiddenRow[];
    listing: { ok: boolean; url: string; error?: string };
    restore: { model: string; label: string; available: boolean; reason: string | null } | null;
    history: LocalModelSwitch[];
    machine: { memoryBytes: number };
    /** How often Praxis reads the setting on its own. */
    praxisResyncSeconds?: number;
}

export interface LocalModelChoiceResult {
    result: "waiting" | "applied" | "unchanged";
    model: string;
    selectionId?: string;
    praxisTold?: boolean;
    praxisError?: string;
    panel?: LocalModelPanel;
}

/** A refusal from the local model routes, with the server's code (superseded, no_saved_context, ...) and sentence. */
export class LocalModelRequestError extends Error {
    readonly status: number;
    readonly code: string | null;

    constructor(status: number, code: string | null, message: string) {
        super(message);
        this.name = "LocalModelRequestError";
        this.status = status;
        this.code = code;
    }
}

async function localModelRequest<T>(path: string, init: RequestInit, failure: string): Promise<T> {
    const response = await fetch(`/api/model-control/local-model${path}`, { credentials: "include", cache: "no-store", ...init });
    const body = await response.json().catch(() => null);
    if (!response.ok) {
        const code = typeof body?.error === "string" ? body.error : null;
        const message = typeof body?.message === "string" && body.message ? body.message : `${failure} (${response.status}${code ? `: ${code}` : ""})`;
        throw new LocalModelRequestError(response.status, code, message);
    }
    return body as T;
}

/** Everything the local model part of the alias manager shows. */
export function getLocalModelPanel(): Promise<LocalModelPanel> {
    return localModelRequest("", {}, "Could not load the local model panel");
}

/**
 * Choose the local model. Loads nothing: the switch is recorded and Praxis
 * puts it into effect when no local work runs. `selectionId` is the choice
 * the panel was showing, so a choice made elsewhere in between is refused
 * (409 superseded) instead of overwritten.
 */
export function chooseLocalModel(input: { model: string; selectionId: string | null }): Promise<LocalModelChoiceResult> {
    return localModelRequest("", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: input.model, surface: "model-control", selectionId: input.selectionId }),
    }, "Could not choose the local model");
}

/** Choose again the model the latest choice replaced. */
export function restoreLocalModel(input: { selectionId: string | null }): Promise<LocalModelChoiceResult> {
    return localModelRequest("/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ surface: "model-control", selectionId: input.selectionId }),
    }, "Could not restore the previous local model");
}

export interface ModelControlRole {
    role: string;
    assignment: string;
    description?: string | null;
    is_active?: boolean;
    resolvedProvider?: string | null;
    resolvedModel?: string | null;
    resolvedLabel?: string | null;
    source?: string | null;
}

export async function getModelRoles(): Promise<ModelControlRole[]> {
    const response = await fetch(`/api/model-control/roles`, {
        credentials: "include",
        headers: { ...getAuthHeader() as any },
        cache: "no-store",
    });
    if (!response.ok) throw new Error(`Failed to load model roles: ${response.status}`);
    const data = await response.json();
    return data.roles || [];
}

export async function upsertModelRole(role: string, input: { assignment: string; description?: string | null; is_active?: boolean }): Promise<ModelControlRole> {
    const response = await fetch(`/api/model-control/roles/${encodeURIComponent(role)}`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...getAuthHeader() as any },
        body: JSON.stringify(input),
    });
    if (!response.ok) throw new Error(`Failed to save model role: ${response.status}`);
    return response.json();
}

export function formatResolvedModel(resolved?: ResolvedModelControl | null): string {
    if (!resolved) return "";
    const label = resolved.label || resolved.apiModelId || resolved.resolvedModelId || "model";
    if (resolved.localOnlyActive) return `${label} (local only)`;
    if (resolved.fallbackUsed) return `${label} (fallback)`;
    return label;
}

/**
 * Efforts to offer for a model: the CLI's own list from the registry. A model
 * the registry cannot describe gets low/medium/high, which every Claude and
 * Codex reasoning model accepts and the server never rejects.
 */
export function thinkingLevelOptions(modelId: string, registry: AvailableModels | null = null): string[] {
    return registryModelEfforts(registry, modelId) ?? ["low", "medium", "high"];
}
