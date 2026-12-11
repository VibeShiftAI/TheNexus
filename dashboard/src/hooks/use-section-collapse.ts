"use client";

/**
 * The one collapse mechanism for the sections of the project page.
 *
 * Each section's collapsed or expanded choice is kept in the browser, per
 * project and per section, under one localStorage key per project holding a
 * JSON object of section id to "collapsed". Nothing reaches the server. A
 * section that is collapsed keeps its body mounted (the body is only hidden),
 * so typed input, open editors and data polling inside it carry on.
 *
 * `useProjectSectionCollapse(projectId)` is called once per page and returns a
 * factory; `section(id, label)` gives the descriptor a section's header control
 * (SectionCollapseToggle) and body (SectionCollapseBody) read.
 */
import { useCallback, useId, useMemo, useSyncExternalStore } from "react";

/** Storage key prefix; the project id follows it. */
export const SECTION_COLLAPSE_KEY_PREFIX = "nexus.projectSections.";

export function sectionCollapseStorageKey(projectId: string): string {
  return `${SECTION_COLLAPSE_KEY_PREFIX}${projectId}`;
}

/** What a section's header control and body need. */
export interface SectionCollapse {
  sectionId: string;
  /** The section's name as the reader sees it; the control's label names it. */
  label: string;
  collapsed: boolean;
  setCollapsed: (collapsed: boolean) => void;
  toggle: () => void;
  /** id of the section body, for aria-controls. */
  bodyId: string;
}

export interface SectionCollapseOptions {
  /** The state with nothing stored. Sections start expanded unless they started collapsed before this mechanism existed. */
  defaultCollapsed?: boolean;
}

export type SectionCollapseFactory = (sectionId: string, label: string, options?: SectionCollapseOptions) => SectionCollapse;

const listeners = new Set<() => void>();
// Where localStorage refuses a write (private mode, quota), the choice still
// holds for the rest of the visit from memory.
const unsaved = new Map<string, string>();

function notify() {
  for (const listener of listeners) listener();
}

function readStored(key: string): string | null {
  if (unsaved.has(key)) return unsaved.get(key) ?? null;
  try {
    return typeof window === "undefined" ? null : window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function parseStored(raw: string | null): Record<string, boolean> {
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const out: Record<string, boolean> = {};
    for (const [id, collapsed] of Object.entries(value)) if (typeof collapsed === "boolean") out[id] = collapsed;
    return out;
  } catch {
    return {};
  }
}

/** Reads one section's stored choice: true collapsed, false expanded, undefined when nothing is stored. */
export function readSectionCollapsed(projectId: string, sectionId: string): boolean | undefined {
  return parseStored(readStored(sectionCollapseStorageKey(projectId)))[sectionId];
}

/** Stores one section's choice for one project, leaving every other section and project as it was. */
export function writeSectionCollapsed(projectId: string, sectionId: string, collapsed: boolean): void {
  const key = sectionCollapseStorageKey(projectId);
  const next = JSON.stringify({ ...parseStored(readStored(key)), [sectionId]: collapsed });
  try {
    window.localStorage.setItem(key, next);
    unsaved.delete(key);
  } catch {
    unsaved.set(key, next);
  }
  notify();
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  // Another tab changing the same choice is picked up too.
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(SECTION_COLLAPSE_KEY_PREFIX)) onChange();
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(onChange);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

/** One call per page; returns the factory every section of that project's page uses. */
export function useProjectSectionCollapse(projectId: string): SectionCollapseFactory {
  const key = sectionCollapseStorageKey(projectId);
  // The raw stored string is the snapshot: a stable primitive between writes.
  const raw = useSyncExternalStore(subscribe, () => readStored(key), () => null);
  const stored = useMemo(() => parseStored(raw), [raw]);
  const idBase = useId();
  return useCallback<SectionCollapseFactory>((sectionId, label, options) => {
    const collapsed = stored[sectionId] ?? options?.defaultCollapsed ?? false;
    const setCollapsed = (next: boolean) => writeSectionCollapsed(projectId, sectionId, next);
    return {
      sectionId,
      label,
      collapsed,
      setCollapsed,
      toggle: () => setCollapsed(!collapsed),
      bodyId: `${idBase}section-${sectionId}`,
    };
  }, [stored, projectId, idBase]);
}

/**
 * The attributes of the button that collapses and expands a section. A
 * whole-header button (README, Task archive) already shows the section's name
 * and counts, so `nameFromContent` leaves its accessible name to that text
 * instead of replacing it with a label.
 */
export function sectionCollapseButtonProps(collapse: SectionCollapse, options?: { nameFromContent?: boolean }) {
  return {
    type: "button" as const,
    "aria-expanded": !collapse.collapsed,
    "aria-controls": collapse.bodyId,
    "aria-label": options?.nameFromContent ? undefined : `${collapse.collapsed ? "Expand" : "Collapse"} ${collapse.label} section`,
    "data-section-collapse": collapse.sectionId,
    onClick: collapse.toggle,
  };
}
