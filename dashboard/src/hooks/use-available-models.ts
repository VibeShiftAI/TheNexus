"use client";

/**
 * useAvailableModels: the model registry (every model each executor CLI
 * offers, GET /api/model-control/available-models), shared by every model
 * picker. Mounted pickers share one snapshot and one request; a mount after
 * REFRESH_MS reads the registry again, since Praxis rewrites it each morning,
 * and so does the window coming back into view. A registry that is missing,
 * expired or has a CLI list Praxis could not refresh is never reused, so the
 * next mount or return reads it again (after the operator runs the refresh, for
 * one).
 *
 * The snapshot also says why there is no list: `missingReason` is the
 * server's 404 explanation (server/services/model-registry.js
 * registryMissingReason) and `error` is why the request itself failed.
 * modelCatalogStatus reads one CLI's entry (Praxis's stale reason, its last
 * good read) into the shape ModelCatalogNote shows.
 */

import { useEffect, useSyncExternalStore } from "react";
import { REGISTRY_EXECUTORS, registryModels, type AvailableModels, type RegistryExecutor } from "@/lib/model-control";
import { executorLabel } from "@/lib/cli-lane";

export interface AvailableModelsState {
  /** The registry; null while loading or when Praxis has not written one yet. */
  registry: AvailableModels | null;
  /** True once a load has settled, so "no registry" reads differently from "loading". */
  loaded: boolean;
  /** The server's explanation when it has no registry to serve (its 404 body), else null. */
  missingReason: string | null;
  /** Why the last request failed (network, an unexpected status or body), else null. */
  error: string | null;
  /**
   * When `registry` was read (epoch ms), else null. Its age is judged at this
   * time, not at render: a page left open for a day has not seen the registry
   * Praxis wrote this morning, so it cannot call it expired.
   */
  readAt: number | null;
}

// Unchanged: pickers mounted within five minutes of a good read reuse it.
const REFRESH_MS = 5 * 60_000;
const INITIAL_STATE: AvailableModelsState = { registry: null, loaded: false, missingReason: null, error: null, readAt: null };

let state: AvailableModelsState = INITIAL_STATE;
let loadedAt = 0;
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();
let stopWatching: (() => void) | null = null;

/**
 * Read the registry again when the window comes back into view (focus, or the
 * tab becoming visible), so a page left open overnight catches up with the
 * list Praxis wrote this morning. Only while a picker is mounted; a good read
 * younger than REFRESH_MS is still reused.
 */
function watchForReturn() {
  if (stopWatching || typeof window === "undefined" || typeof document === "undefined") return;
  const onReturn = () => {
    if (listeners.size > 0 && document.visibilityState !== "hidden") void loadAvailableModels();
  };
  window.addEventListener("focus", onReturn);
  document.addEventListener("visibilitychange", onReturn);
  stopWatching = () => {
    window.removeEventListener("focus", onReturn);
    document.removeEventListener("visibilitychange", onReturn);
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  watchForReturn();
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): AvailableModelsState {
  return state;
}

function publish(next: AvailableModelsState) {
  state = next;
  for (const listener of [...listeners]) listener();
}

type RegistryRead = { registry: AvailableModels; missingReason: null } | { registry: null; missingReason: string };

/** The `error` text of a JSON error body, or null. */
async function errorText(response: Response): Promise<string | null> {
  const body = await response.json().catch(() => null);
  return typeof body?.error === "string" && body.error.trim() ? body.error.trim() : null;
}

/**
 * One read of the registry. A 404 keeps the server's reason, so a picker can say what is missing;
 * any other failure (a 503 when Praxis rewrote the file mid-read) is a failed request, which keeps
 * the list on screen and carries the server's words when it sent some.
 */
async function readRegistry(): Promise<RegistryRead> {
  const response = await fetch("/api/model-control/available-models", { credentials: "include", cache: "no-store" });
  if (response.status === 404) {
    return { registry: null, missingReason: (await errorText(response)) ?? "the Nexus API has no model registry to serve" };
  }
  if (!response.ok) {
    const said = await errorText(response);
    throw new Error(`the Nexus API answered ${response.status}${said ? `: ${said}` : ""}`);
  }
  const data = await response.json();
  if (data?.schemaVersion === 1 && data.executors && typeof data.executors === "object") {
    return { registry: data as AvailableModels, missingReason: null };
  }
  throw new Error(`the Nexus API sent a registry this dashboard does not read (schemaVersion ${String(data?.schemaVersion ?? "missing")})`);
}

/** Fetch the registry into the shared snapshot. Concurrent callers share one request. */
export function loadAvailableModels(): Promise<void> {
  if (inFlight) return inFlight;
  if (state.loaded && loadedAt && Date.now() - loadedAt < REFRESH_MS) return Promise.resolve();
  inFlight = readRegistry()
    .then(({ registry, missingReason }) => {
      const readAt = Date.now();
      // Only a registry with every CLI's list current is reused. A missing or
      // expired one, or one with a list Praxis could not refresh, is read again
      // at the next mount or return, so its note clears once Praxis catches up.
      loadedAt = registry && !needsAnotherRead(registry, readAt) ? readAt : 0;
      publish({ registry, loaded: true, missingReason, error: null, readAt: registry ? readAt : null });
    })
    .catch((error: unknown) => {
      // Keep the last good registry and when it was read; the next mount or
      // return tries again. A failed request says nothing about whether the
      // server has a registry now, so an earlier 404 reason is dropped.
      loadedAt = 0;
      const message = error instanceof Error && error.message ? error.message : "the request did not complete";
      publish({ registry: state.registry, loaded: true, missingReason: null, error: message, readAt: state.readAt });
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

export function useAvailableModels(): AvailableModelsState {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  useEffect(() => {
    void loadAvailableModels();
  }, []);
  return snapshot;
}

/** Test seam: forget the cached registry and stop watching the window. */
export function resetAvailableModels() {
  state = INITIAL_STATE;
  loadedAt = 0;
  inFlight = null;
  listeners.clear();
  stopWatching?.();
  stopWatching = null;
}

/** Why a CLI's model list is missing, which decides the next step ModelCatalogNote offers. */
export type ModelCatalogMissingCause =
  /** The server has no registry file, or cannot read it (missingReason). */
  | "no-registry"
  /** The dashboard's request failed, so it cannot tell. */
  | "load-failed"
  /** The registry has no entry for this CLI. */
  | "no-entry"
  /** The entry offers no models (a stale entry that never had any, or an empty list). */
  | "empty";

/** One CLI's model list as a picker should describe it. `cli` is the display name ("Antigravity"). */
export type ModelCatalogStatus =
  | { kind: "fresh"; executor: RegistryExecutor; cli: string }
  | {
      kind: "stale";
      executor: RegistryExecutor;
      cli: string;
      /** Praxis's words for why the list could not be refreshed (registry entry `stale`). */
      reason: string;
      /** The last good read (registry entry `fetchedAt`); null when there has never been one. */
      fetchedAt: string | null;
    }
  | { kind: "missing"; executor: RegistryExecutor; cli: string; reason: string; cause: ModelCatalogMissingCause };

function isRegistryExecutor(executor: string | null | undefined): executor is RegistryExecutor {
  return Boolean(executor) && (REGISTRY_EXECUTORS as string[]).includes(executor as string);
}

/**
 * How old a registry may be before its lists count as expired. Praxis
 * rewrites it at its daily check and, when it starts, whenever it is more
 * than a day old (Praxis src/models/registry.ts ensureModelRegistry, maxAgeMs
 * 24 hours). The daily check is not exactly 24 hours apart, though: it runs at
 * 5:15 AM ET (src/maintenance/executor-discovery.ts, "15 5 * * *" in
 * America/New_York), so the day clocks fall back is 25 hours long, and it waits
 * up to 15 minutes for busy CLIs (maxWaitMs, line 601) and updates them before
 * it writes the file (line 686), so the write lands a little later some days.
 * 26 hours covers those; an older file means a daily check did not write it.
 */
const REGISTRY_MAX_AGE_MS = 26 * 3_600_000;

export interface ModelCatalogStatusOptions {
  /** When to judge the registry's age (epoch ms). Defaults to when it was read (`readAt`), else now. */
  now?: number;
  /**
   * The picker offers only current models (chat suggestions, Call-site roles),
   * so a list holding older models alone is as good as no list.
   */
  currentOnly?: boolean;
}

/**
 * One CLI's model list state, or null when there is nothing to say yet
 * (still loading) or the executor has no registry list (OpenRouter, the
 * hosted Gemini API, a local model). A list Praxis marked stale, and every
 * list in a registry older than REGISTRY_MAX_AGE_MS (26 hours) when it was
 * read, reads as stale. A bare number for `options` is `now`.
 */
export function modelCatalogStatus(
  available: Pick<AvailableModelsState, "registry" | "loaded" | "missingReason" | "error"> & { readAt?: number | null },
  executor: string | null | undefined,
  options: number | ModelCatalogStatusOptions = {},
): ModelCatalogStatus | null {
  if (!isRegistryExecutor(executor)) return null;
  const { now = available.readAt ?? Date.now(), currentOnly = false } = typeof options === "number" ? { now: options } : options;
  const cli = executorLabel(executor) ?? executor;
  const { registry } = available;
  if (!registry) {
    if (!available.loaded) return null;
    if (available.error && !available.missingReason) {
      return { kind: "missing", executor, cli, cause: "load-failed", reason: `the dashboard could not load it (${available.error})` };
    }
    return { kind: "missing", executor, cli, cause: "no-registry", reason: available.missingReason ?? "the Nexus API has no model registry to serve" };
  }
  const entry = registry.executors?.[executor];
  if (!entry) {
    return { kind: "missing", executor, cli, cause: "no-entry", reason: `the model registry Praxis wrote has no ${cli} entry` };
  }
  // The same models the picker offers (registryPickerOptions reads this list;
  // the current-only pickers drop the older ones).
  if (!registryModels(registry, executor).length) {
    const reason = entry.stale
      ? `Praxis could not read it (${entry.stale}) and has no earlier list to keep`
      : `the model registry lists no ${cli} models`;
    return { kind: "missing", executor, cli, cause: "empty", reason };
  }
  if (currentOnly && !registryModels(registry, executor, { currentOnly: true }).length) {
    const refresh = entry.stale ? ` (Praxis could not refresh it: ${entry.stale})` : "";
    return {
      kind: "missing",
      executor,
      cli,
      cause: "empty",
      reason: `the model registry lists only older ${cli} models, and this picker offers current ones${refresh}`,
    };
  }
  if (entry.stale) return { kind: "stale", executor, cli, reason: entry.stale, fetchedAt: entry.fetchedAt ?? null };
  const written = Date.parse(registry.generatedAt ?? "");
  if (Number.isFinite(written) && now - written > REGISTRY_MAX_AGE_MS) {
    return {
      kind: "stale",
      executor,
      cli,
      reason: "Praxis last wrote the model registry more than a day ago, so its daily check has not refreshed it since",
      fetchedAt: entry.fetchedAt ?? registry.generatedAt,
    };
  }
  return { kind: "fresh", executor, cli };
}

/**
 * True when a registry just read would put a note under any picker, so it is not reused. Judged as
 * the current-only pickers judge it: they are the strictest (they also note a list of older models
 * alone), so a registry that is fresh for them is fresh for every picker.
 */
function needsAnotherRead(registry: AvailableModels, readAt: number): boolean {
  const read = { registry, loaded: true, missingReason: null, error: null };
  return REGISTRY_EXECUTORS.some((executor) => modelCatalogStatus(read, executor, { now: readAt, currentOnly: true })?.kind !== "fresh");
}
