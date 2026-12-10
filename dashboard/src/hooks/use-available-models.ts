"use client";

/**
 * useAvailableModels: the model registry (every model each executor CLI
 * offers, GET /api/model-control/available-models), shared by every model
 * picker. Mounted pickers share one snapshot and one request; a mount after
 * REFRESH_MS reads the registry again, since Praxis rewrites it each morning.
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
}

// Unchanged: pickers mounted within five minutes of a good read reuse it.
const REFRESH_MS = 5 * 60_000;
const INITIAL_STATE: AvailableModelsState = { registry: null, loaded: false, missingReason: null, error: null };

let state: AvailableModelsState = INITIAL_STATE;
let loadedAt = 0;
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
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

/**
 * One read of the registry. Unlike lib/model-control getAvailableModels, a
 * 404 keeps the server's reason, so a picker can say what is missing.
 */
async function readRegistry(): Promise<RegistryRead> {
  const response = await fetch("/api/model-control/available-models", { credentials: "include", cache: "no-store" });
  if (response.status === 404) {
    const body = await response.json().catch(() => null);
    const reason = typeof body?.error === "string" && body.error.trim() ? body.error.trim() : "the Nexus API has no model registry to serve";
    return { registry: null, missingReason: reason };
  }
  if (!response.ok) throw new Error(`the Nexus API answered ${response.status}`);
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
      // A missing registry is not cached: the next mount asks again.
      loadedAt = registry ? Date.now() : 0;
      publish({ registry, loaded: true, missingReason, error: null });
    })
    .catch((error: unknown) => {
      // Keep the last good registry; the next mount tries again.
      const message = error instanceof Error && error.message ? error.message : "the request did not complete";
      publish({ registry: state.registry, loaded: true, missingReason: state.missingReason, error: message });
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

/** Test seam: forget the cached registry. */
export function resetAvailableModels() {
  state = INITIAL_STATE;
  loadedAt = 0;
  inFlight = null;
  listeners.clear();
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
 * How old a registry may be before its lists count as expired: Praxis
 * rewrites it at its daily check and, when it starts, whenever it is more
 * than a day old (Praxis src/models/registry.ts ensureModelRegistry, maxAgeMs
 * 24 hours). An older file means no rewrite has happened since.
 */
const REGISTRY_MAX_AGE_MS = 24 * 3_600_000;

/**
 * One CLI's model list state, or null when there is nothing to say yet
 * (still loading) or the executor has no registry list (OpenRouter, the
 * hosted Gemini API, a local model). A list Praxis marked stale, and every
 * list in a registry older than a day, reads as stale.
 */
export function modelCatalogStatus(
  available: Pick<AvailableModelsState, "registry" | "loaded" | "missingReason" | "error">,
  executor: string | null | undefined,
  now: number = Date.now(),
): ModelCatalogStatus | null {
  if (!isRegistryExecutor(executor)) return null;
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
  // The same models the pickers offer (registryPickerOptions reads this list).
  if (!registryModels(registry, executor).length) {
    const reason = entry.stale
      ? `Praxis could not read it (${entry.stale}) and has no earlier list to keep`
      : `the model registry lists no ${cli} models`;
    return { kind: "missing", executor, cli, cause: "empty", reason };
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
