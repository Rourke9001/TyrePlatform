import { useRef } from "react";
import type { Dispatch, SetStateAction } from "react";

import type { Cell, CellKey, Draft, DraftPosition } from "./draft";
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

export function useEntryHandlers(deps: {
  draft: Draft | null;
  setDraft: Dispatch<SetStateAction<Draft | null>>;
  setActiveKey: Dispatch<SetStateAction<CellKey | null>>;
  rig: RigPosition[];
  doneCells: ReadonlySet<CellKey>;
  absent: ReadonlySet<CellKey>;
  onEntry: () => void;
  onEnded: () => void;
}) {
  const { draft, setDraft, setActiveKey, rig, doneCells, absent, onEntry, onEnded } = deps;
  const unsaved = useRef(new Map<CellKey, { clientUuid: string; cell: Cell }>());

  function change(before: Draft, after: Draft, vehicleId: string, positionId: string) {
    const { clientUuid } = after;
    const key = cellKey(vehicleId, positionId);
    const cell = cellOf(before, after, vehicleId, positionId);
    const waiting = unsaved.current.get(key);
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
    const finished = cellKey(position.vehicleId, position.positionId);
    const outstanding = new Set([...doneCells, ...absent]).add(finished);
    setActiveKey(nextOutstanding(rig, outstanding, finished)?.key ?? null);
  }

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
