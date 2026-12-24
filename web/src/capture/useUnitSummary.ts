// Writes the rig's per-unit totals into the draft once capture holds its
// contexts, for Today, which may not (spec D7, Lead's call 15).

import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";

import type { CaptureContext } from "./captureContext";
import { InspectionEnded, saveUnits, type Draft, type DraftUnit } from "./draft";
import { completenessByUnit } from "./rig";
import { writeFailed } from "./storageFaults";

function same(a: readonly DraftUnit[], b: readonly DraftUnit[] | null): boolean {
  return b !== null && JSON.stringify(a) === JSON.stringify(b);
}

export function useUnitSummary(
  contexts: CaptureContext[] | null,
  draft: Draft | null,
  setDraft: Dispatch<SetStateAction<Draft | null>>,
): void {
  // The summary being written, so a re-render while it is pending does not
  // write it again.
  const pending = useRef<string | null>(null);
  const clientUuid = draft?.clientUuid ?? null;
  const units = draft?.units ?? null;
  useEffect(() => {
    if (contexts === null || clientUuid === null) return;
    // The capture screen's totals before anything is read or marked absent;
    // Today takes the absent spares off from the draft (tally.ts).
    const next = completenessByUnit(contexts, new Set(), new Set()).map((u) => ({
      vehicleId: u.vehicleId,
      fleetNumber: u.fleetNumber,
      positions: u.total,
    }));
    const key = JSON.stringify(next);
    if (same(next, units) || pending.current === key) return;
    pending.current = key;
    saveUnits(clientUuid, next).then(
      // The functional form: a keystroke saved while this write was pending
      // is in the state it updates (red team M11). Cleared once written, so
      // a new draft on the same rig after a discard is written too (CR-5).
      () => {
        pending.current = null;
        setDraft((d) => (d ? { ...d, units: next } : d));
      },
      // An inspection ended in another window is said at the driver's next
      // change, not from this write that they did not make.
      (error: unknown) => {
        pending.current = null;
        if (!(error instanceof InspectionEnded)) writeFailed();
      },
    );
  }, [contexts, clientUuid, units, setDraft]);
}
