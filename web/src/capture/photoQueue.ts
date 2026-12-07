// The phone's photograph store (TYRE-152, spec D7): each photograph held,
// compressed, until the API acknowledges it, and sent apart from its
// inspection (ADR-0026). A queue, not a sync engine (rule 7).

import type { Table } from "dexie";

import { cellKey, clearDraft, db, loadDraft } from "./draft";

// held: its inspection is still a draft or in the outbox. queued: the API
// has acknowledged the inspection. failed: a refusal no retry can change.
// There is no sent state; an acknowledged photograph is deleted.
export type PhotoState = "held" | "queued" | "sending" | "failed";

export interface PhotoRow {
  clientUuid: string;
  inspectionClientUuid: string;
  vehicleId: string;
  positionId: string;
  capturedAt: string;
  // Bytes, never a Blob: WebKit has sent a request body built from a stored
  // Blob empty (Lead's call 12).
  bytes: ArrayBuffer;
  sizeBytes: number;
  fleetNumber: string | null;
  driverSubject: string | null;
  legacy: boolean;
  state: PhotoState;
  addedAt: number;
  attempts: number;
  nextAttemptAt: number;
  lastStatus: number | null;
  lastCode: string | null;
  lastError: string | null;
}

export const photoTable = (): Table<PhotoRow, string> => db.table<PhotoRow, string>("photos");

// Above every id a phone writes (UUIDs), so a range on the cell index takes
// all of one inspection's cells.
const AFTER_ANY_ID = String.fromCharCode(0xffff);

// The inspection's photographs, by primary key, read through the cell index
// so no bytes are loaded.
async function cellsOf(inspectionClientUuid: string): Promise<{ key: string; cell: string }[]> {
  const out: { key: string; cell: string }[] = [];
  await photoTable()
    .where("[inspectionClientUuid+vehicleId+positionId]")
    .between([inspectionClientUuid, "", ""], [inspectionClientUuid, AFTER_ANY_ID, AFTER_ANY_ID])
    .eachKey((indexKey, cursor) => {
      const [, vehicleId, positionId] = indexKey as [string, string, string];
      out.push({ key: cursor.primaryKey, cell: cellKey(vehicleId, positionId) });
    });
  return out;
}

// Queueing a draft: a photograph on a position the payload drops has no
// reading on the server to attach to, so it goes with the draft (Lead's
// call 19). Runs inside the caller's transaction.
export async function keepPhotosOnQueue(
  inspectionClientUuid: string,
  kept: ReadonlySet<string>,
): Promise<void> {
  const dropped = (await cellsOf(inspectionClientUuid))
    .filter((c) => !kept.has(c.cell))
    .map((c) => c.key);
  if (dropped.length > 0) await photoTable().bulkDelete(dropped);
}

// The API has the inspection, so its photographs may send. Runs inside the
// transaction that deletes the outbox entry.
export async function releasePhotos(inspectionClientUuid: string): Promise<void> {
  await photoTable()
    .where("inspectionClientUuid")
    .equals(inspectionClientUuid)
    .modify({ state: "queued" });
}

// A refused inspection removed from the phone takes its photographs with it.
// Runs inside the caller's transaction.
export async function dropPhotos(inspectionClientUuid: string): Promise<void> {
  await photoTable().where("inspectionClientUuid").equals(inspectionClientUuid).delete();
}

// Discarding the draft, and its photographs in the same transaction, so
// neither outlives the other (FR-OFF-014).
export async function discardDraft(): Promise<void> {
  await db.transaction("rw", db.drafts, photoTable(), async () => {
    const draft = await loadDraft();
    if (draft) await dropPhotos(draft.clientUuid);
    await clearDraft();
  });
}
