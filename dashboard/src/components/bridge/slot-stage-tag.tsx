/**
 * A task's slot tag (S5), coloured by the stage the task is in right now.
 *
 * One shape for every place a slot is drawn on the bridge: the Ops run nodes
 * and queue, the Tactical rows and the dispatch flight's tag (globals.css,
 * .dispatch-run-slot). The colour is never the only signal: the tag's title
 * and its accessible name say the stage in words ("Slot 5: working"), so the
 * row or run it sits in reads the stage aloud with the number.
 */
import type { CSSProperties } from "react";
import type { SlotBadge } from "@/lib/slot-stage";

export function SlotStageTag({ badge }: { badge: SlotBadge }) {
  return (
    <span className="dispatch-run-slot" role="img" aria-label={badge.spoken} title={badge.spoken} data-slot-stage={badge.stage} style={{ "--module-color": badge.color } as CSSProperties}>
      {badge.tag}
    </span>
  );
}
