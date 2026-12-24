import { useRef } from "react";
import type { Dispatch, SetStateAction } from "react";

import type { Cell, Draft, DraftPosition } from "./draft";
import {
  cellKey,
  cellOf,
  InspectionEnded,
  saveCell,
  withCell,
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
  draft: Draft | null;
  setDraft: Dispatch<SetStateAction<Draft | null>>;
  setActiveKey: Dispatch<SetStateAction<string | null>>;
  rig: RigPosition[];
  doneCells: ReadonlySet<string>;
  absent: ReadonlySet<string>;
  // The driver has entered something on the inspection now on screen.
  onEntry: () => void;
  // Called when the phone holds another inspection, or none.
  onEnded: () => void;
}) {
  const { draft, setDraft, setActiveKey, rig, doneCells, absent, onEntry, onEnded } = deps;
  // Each cell whose latest save has not landed, for Submit to save again.
  // Named by inspection, because one mount can hold several in turn and two of
  // them on one vehicle share their cells.
  const unsaved = useRef(new Map<string, { clientUuid: string; cell: Cell }>());

  // The screen changes at once and the save follows. The store takes the saves
  // in the order they were made, so it ends where the screen does (TYRE-543).
  function change(before: Draft, after: Draft, vehicleId: string, positionId: string) {
    const { clientUuid } = after;
    const key = cellKey(vehicleId, positionId);
    const cell = cellOf(before, after, vehicleId, positionId);
    const waiting = unsaved.current.get(key);
    // This save takes the place of one that has not landed, so it carries on
    // the mark that one took back.
    if (waiting?.clientUuid === clientUuid && waiting.cell.takenBack) cell.takenBack = !cell.absent;
    const latest = { clientUuid, cell };
    onEntry();
    setDraft((d) => (d ? withCell(d, cell) : d));
    unsaved.current.set(key, latest);
    void saveCell(clientUuid, cell).then(
      () => {
        if (unsaved.current.get(key) === latest) unsaved.current.delete(key);
      },
      (error: unknown) => {
        if (error instanceof InspectionEnded) onEnded();
        else writeFailed();
      },
    );
  }

  // FR-OFF-005: written per keystroke, plus once more for auto-advance,
  // with an identical payload, so nothing may depend on the write count.
  function handleChange(position: DraftPosition) {
    if (draft === null) return;
    change(draft, withPosition(draft, position), position.vehicleId, position.positionId);
  }

  function unsavedOf(inspection: string): Cell[] {
    return [...unsaved.current.values()]
      .filter((u) => u.clientUuid === inspection)
      .map((u) => u.cell);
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
    if (draft === null) return;
    const { vehicleId, id } = position;
    if (!isAbsent) {
      change(draft, withoutSpareAbsent(draft, vehicleId, id), vehicleId, id);
      return;
    }
    change(draft, withSpareAbsent(draft, vehicleId, id), vehicleId, id);
    const cell = cellKey(vehicleId, id);
    const settled = new Set([...doneCells, ...absent]).add(cell);
    setActiveKey(nextOutstanding(rig, settled, cell)?.key ?? null);
  }

  return { handleChange, handleDone, handleAbsent, unsavedOf };
}
