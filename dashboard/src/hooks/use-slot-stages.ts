/**
 * useSlotStages: today's slot tag and current stage for any task, for the
 * Tactical rows and the Ops run nodes (lib/slot-stage.ts holds the rules).
 *
 * It starts no request loop of its own. The numbers ride the deck-wide
 * dispatch-state poll, the stage comes from the shared board snapshot, the
 * bridge activity and the flight deck's preparation list.
 */
"use client";

import { useMemo } from "react";
import { useBridgeActivity } from "@/components/bridge/activity-provider";
import { useDispatchFlightDeck } from "@/components/bridge/dispatch-flight-deck";
import { useBoardState } from "@/hooks/use-board-state";
import { dispatchStateIsFresh, useDispatchState } from "@/hooks/use-dispatch-state";
import { RECENT_RESULT_MS, createSlotLookup, slotNumbersFrom, type SlotLookup } from "@/lib/slot-stage";
import { getBoardLaneId, type BoardLaneId } from "@/lib/task-board";

export function useSlotStages(): SlotLookup {
  const { state, updatedAt, error } = useDispatchState();
  const { activeItems, items, now: activityNow } = useBridgeActivity();
  const { projects } = useBoardState();
  const { prep, launching } = useDispatchFlightDeck();
  // A dispatch answer can arrive after the activity provider's last tick (the Ops station reads the clock the same way).
  const now = Math.max(activityNow, Date.now());
  const fresh = dispatchStateIsFresh({ updatedAt, error }, now);

  const numbers = useMemo(() => slotNumbersFrom(state, fresh), [state, fresh]);
  const lanes = useMemo(() => {
    const map = new Map<string, BoardLaneId>();
    for (const project of projects ?? []) for (const task of project.tasks ?? []) map.set(task.id, getBoardLaneId(task));
    return map;
  }, [projects]);

  return useMemo(() => {
    const results = items.filter((item) => item.channel === "completed" && item.taskId && now - Date.parse(item.at) >= 0 && now - Date.parse(item.at) < RECENT_RESULT_MS);
    return createSlotLookup(numbers, { prep, launching, live: activeItems, results, lanes });
  }, [numbers, lanes, prep, launching, activeItems, items, now]);
}
