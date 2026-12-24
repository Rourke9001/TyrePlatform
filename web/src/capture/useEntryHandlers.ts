import { useRef } from "react";
import type { Dispatch, SetStateAction } from "react";

import type { Draft, DraftPosition } from "./draft";
import {
  cellKey,
  markSpareAbsent,
  savePosition,
  unmarkSpareAbsent,
  withoutSpareAbsent,
  withPosition,
  withSpareAbsent,
} from "./draft";
import type { CapturePosition } from "./captureContext";
import type { RigPosition } from "./rig";
import { nextOutstanding } from "./rig";
import { writeFailed } from "./storageFaults";

// Owns entering a reading and marking a spare absent: the three ways the
// draft's positions change once capture has started (FR-OFF-005,
// TYRE-155/FR-INS-066).
export function useEntryHandlers(deps: {
  // The inspection on screen.
  clientUuid: string | undefined;
  setDraft: Dispatch<SetStateAction<Draft | null>>;
  setActiveKey: Dispatch<SetStateAction<string | null>>;
  rig: RigPosition[];
  doneCells: ReadonlySet<string>;
  absent: ReadonlySet<string>;
}) {
  const { clientUuid, setDraft, setActiveKey, rig, doneCells, absent } = deps;
  // Each cell whose latest save has not landed, for Submit to save again.
  // Named by inspection, because one mount can hold several in turn and two of
  // them on one vehicle share their cells.
  const unsaved = useRef(new Map<string, { clientUuid: string; position: DraftPosition }>());

  // FR-OFF-005: written per keystroke, plus once more for auto-advance,
  // with an identical payload, so nothing may depend on the write count.
  function handleChange(position: DraftPosition) {
    if (clientUuid === undefined) return;
    setDraft((d) => (d ? withPosition(d, position) : d));
    const cell = cellKey(position.vehicleId, position.positionId);
    const latest = { clientUuid, position };
    unsaved.current.set(cell, latest);
    void savePosition(position).then(
      () => {
        if (unsaved.current.get(cell) === latest) unsaved.current.delete(cell);
      },
      () => writeFailed(),
    );
  }

  function unsavedOf(inspection: string): DraftPosition[] {
    return [...unsaved.current.values()]
      .filter((u) => u.clientUuid === inspection)
      .map((u) => u.position);
  }

  function handleDone(position: DraftPosition) {
    handleChange(position);
    // Finishing a position opens the next outstanding one directly (against
    // NFR-USE-001a's budget). doneCells still lacks the just-finished cell
    // this render (setDraft has not committed), so it's added here to stop
    // the flow reopening a closed sheet.
    const finished = cellKey(position.vehicleId, position.positionId);
    const outstanding = new Set([...doneCells, ...absent]).add(finished);
    setActiveKey(nextOutstanding(rig, outstanding, finished)?.key ?? null);
  }

  // TYRE-155 / FR-INS-066: the one action on a spare sheet, recorded as an
  // observation rather than left as a gap the review screen cannot explain.
  // Marking one advances the same way finishing a reading does: the cell is
  // settled, so the walk moves on to whatever is still outstanding; taking a
  // mark back does not, since the driver is staying on this sheet to enter it.
  function handleAbsent(position: CapturePosition, isAbsent: boolean) {
    const cell = cellKey(position.vehicleId, position.id);
    void (
      isAbsent
        ? markSpareAbsent(position.vehicleId, position.id)
        : unmarkSpareAbsent(position.vehicleId, position.id)
    )
      .then(() => {
        // A reading that never saved goes with the mark too, or Submit would
        // bring it back.
        if (isAbsent) unsaved.current.delete(cell);
        const settle = isAbsent ? withSpareAbsent : withoutSpareAbsent;
        setDraft((d) => (d ? settle(d, position.vehicleId, position.id) : d));
        if (isAbsent) {
          const settled = new Set([...doneCells, ...absent]).add(cell);
          setActiveKey(nextOutstanding(rig, settled, cell)?.key ?? null);
        }
      })
      .catch(() => writeFailed());
  }

  return { handleChange, handleDone, handleAbsent, unsavedOf };
}
