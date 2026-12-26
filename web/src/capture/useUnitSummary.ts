import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";

import type { CaptureContext } from "./captureContext";
import { InspectionEnded, saveUnits, type Draft, type DraftUnit } from "./draft";
import { capturedPositions } from "./rig";
import { writeFailed } from "./storageFaults";

function same(a: readonly DraftUnit[], b: readonly DraftUnit[] | null): boolean {
  return b !== null && JSON.stringify(a) === JSON.stringify(b);
}

export function useUnitSummary(
  contexts: CaptureContext[] | null,
  draft: Draft | null,
  setDraft: Dispatch<SetStateAction<Draft | null>>,
): void {
  const pending = useRef<string | null>(null);
  const clientUuid = draft?.clientUuid ?? null;
  const units = draft?.units ?? null;
  useEffect(() => {
    if (contexts === null || clientUuid === null) return;
    const next = contexts.map((c) => ({
      vehicleId: c.vehicleId,
      fleetNumber: c.fleetNumber,
      positions: capturedPositions(c).length,
    }));
    const key = JSON.stringify(next);
    if (same(next, units) || pending.current === key) return;
    pending.current = key;
    saveUnits(clientUuid, next).then(
      () => {
        pending.current = null;
        setDraft((d) => (d ? { ...d, units: next } : d));
      },
      (error: unknown) => {
        pending.current = null;
        if (!(error instanceof InspectionEnded)) writeFailed();
      },
    );
  }, [contexts, clientUuid, units, setDraft]);
}
