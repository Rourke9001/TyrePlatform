import type { Draft, DraftPosition } from "../capture/draft";
import {
  cellOf,
  loadDraft,
  saveCell,
  withoutSpareAbsent,
  withPosition,
  withSpareAbsent,
} from "../capture/draft";

// One change to the stored inspection, as a screen that has just read it
// makes it.
async function change(vehicleId: string, positionId: string, make: (draft: Draft) => Draft) {
  const draft = await loadDraft();
  if (!draft) throw new Error("The test has no inspection in progress.");
  await saveCell(draft.clientUuid, cellOf(draft, make(draft), vehicleId, positionId));
}

export const savePosition = (position: DraftPosition) =>
  change(position.vehicleId, position.positionId, (d) => withPosition(d, position));

export const markSpareAbsent = (vehicleId: string, positionId: string) =>
  change(vehicleId, positionId, (d) => withSpareAbsent(d, vehicleId, positionId));

export const unmarkSpareAbsent = (vehicleId: string, positionId: string) =>
  change(vehicleId, positionId, (d) => withoutSpareAbsent(d, vehicleId, positionId));
