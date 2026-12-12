"use client";

import { useEffect, useState } from "react";
import { dispatchStateIsFresh } from "@/hooks/use-dispatch-state";
import type { OvernightProgress } from "@/lib/local-activity";
import { readOvernightProgress } from "@/lib/overnight-ingestion";

/**
 * Overnight steps for the Local rows, read once per dispatch update and only
 * while `wanted` says a row on screen can use them. A reading ages out on the
 * same clock as the dispatch signal it was read beside, so a failing or hung
 * read never leaves an old step on a live row.
 */
export function useOvernightProgress(wanted: boolean, updatedAt: string | null, now: number): OvernightProgress | null {
  const [reading, setReading] = useState<{ at: string; progress: OvernightProgress | null } | null>(null);
  useEffect(() => {
    if (!wanted || !updatedAt) return;
    // Updates can arrive faster than answers: keep whichever answer belongs to the newest update.
    const settle = (progress: OvernightProgress | null) => {
      setReading(prev => prev && prev.at > updatedAt ? prev : { at: updatedAt, progress });
    };
    readOvernightProgress().then(settle, () => settle(null));
  }, [wanted, updatedAt]);
  return wanted && reading && dispatchStateIsFresh({ updatedAt: reading.at, error: false }, now) ? reading.progress : null;
}
