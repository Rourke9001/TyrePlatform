// The phone's photograph store (TYRE-152, spec D7): each photograph held,
// compressed, until the API acknowledges it, and sent apart from its
// inspection (ADR-0026). A queue, not a sync engine (rule 7).

import type { Table } from "dexie";

import type { CaptureConfig } from "./captureContext";
import { cellKey, clearDraft, db, loadDraft } from "./draft";
import { compressPhoto } from "./photoCompress";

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

// The tenant's photograph settings as the phone uses them (FR-CFG-020,
// NFR-CST-006, FR-OFF-017). No figure is a constant here (rule 5).
export interface PhotoSettings {
  requirement: "optional" | "on_exception" | "mandatory";
  maxPerPosition: number;
  maxDimensionPx: number;
  jpegQualityPct: number;
}

// Null when an older API served no figure, so the caller decides what that
// means; a requirement the phone does not know reads as optional (spec D6).
export function photoSettings(config: CaptureConfig): PhotoSettings | null {
  const { photoRequirement, photoMaxPerPosition, photoMaxDimensionPx, photoJpegQualityPct } =
    config;
  if (
    photoRequirement === undefined ||
    photoMaxPerPosition === undefined ||
    photoMaxDimensionPx === undefined ||
    photoJpegQualityPct === undefined
  ) {
    return null;
  }
  const requirement =
    photoRequirement === "on_exception" || photoRequirement === "mandatory"
      ? photoRequirement
      : "optional";
  return {
    requirement,
    maxPerPosition: photoMaxPerPosition,
    maxDimensionPx: photoMaxDimensionPx,
    jpegQualityPct: photoJpegQualityPct,
  };
}

// FR-OFF-008. estimate() is missing before iOS 17, and its absence reads as
// enough room: a write that then fails reports itself (Lead's call 14).
export async function photoRoom(bytes: number): Promise<"enough" | "short"> {
  const storage = navigator.storage as StorageManager | undefined;
  if (storage?.estimate === undefined) return "enough";
  const { quota, usage } = await storage.estimate();
  if (quota === undefined || usage === undefined) return "enough";
  return quota - usage < bytes ? "short" : "enough";
}

// Asked once a page, never relied on: WebKit grants persistence by its own
// heuristics (Lead's call 14).
let persistAsked = false;
function askToPersist(): void {
  const storage = navigator.storage as StorageManager | undefined;
  if (persistAsked || storage?.persist === undefined) return;
  persistAsked = true;
  void storage.persist().catch(() => undefined);
}

function countAt(
  inspectionClientUuid: string,
  vehicleId: string,
  positionId: string,
): Promise<number> {
  return photoTable()
    .where("[inspectionClientUuid+vehicleId+positionId]")
    .equals([inspectionClientUuid, vehicleId, positionId])
    .count();
}

export type AddPhotoResult =
  | { ok: true; clientUuid: string }
  | {
      ok: false;
      reason:
        | "no_draft"
        | "limit"
        | "undecodable"
        | "encode_failed"
        | "too_large"
        | "no_room"
        | "write_failed";
    };

// A photograph for the open draft's cell, refused with a reason rather than
// a throw. Compression and the room check run outside the transaction, since
// an await on anything but IndexedDB commits a Dexie transaction; the
// transaction then re-reads the draft and recounts before it writes.
export async function addPhoto(
  file: Blob,
  vehicleId: string,
  positionId: string,
  settings: PhotoSettings,
  compress: typeof compressPhoto = compressPhoto,
): Promise<AddPhotoResult> {
  const capturedAt = new Date().toISOString();
  const draft = await loadDraft();
  if (!draft) return { ok: false, reason: "no_draft" };
  if ((await countAt(draft.clientUuid, vehicleId, positionId)) >= settings.maxPerPosition) {
    return { ok: false, reason: "limit" };
  }
  const compressed = await compress(file, {
    maxDimensionPx: settings.maxDimensionPx,
    qualityPct: settings.jpegQualityPct,
  });
  if (!compressed.ok) return compressed;
  const { bytes } = compressed;
  if ((await photoRoom(bytes.byteLength)) === "short") return { ok: false, reason: "no_room" };
  askToPersist();

  try {
    return await db.transaction(
      "rw",
      db.drafts,
      photoTable(),
      async (): Promise<AddPhotoResult> => {
        const current = await loadDraft();
        if (current?.clientUuid !== draft.clientUuid) return { ok: false, reason: "no_draft" };
        if ((await countAt(current.clientUuid, vehicleId, positionId)) >= settings.maxPerPosition) {
          return { ok: false, reason: "limit" };
        }
        const clientUuid = crypto.randomUUID();
        await photoTable().add({
          clientUuid,
          inspectionClientUuid: current.clientUuid,
          vehicleId,
          positionId,
          capturedAt,
          bytes,
          sizeBytes: bytes.byteLength,
          fleetNumber: current.fleetNumber,
          driverSubject: current.driverSubject,
          legacy: current.legacy,
          state: "held",
          addedAt: Date.now(),
          attempts: 0,
          nextAttemptAt: 0,
          lastStatus: null,
          lastCode: null,
          lastError: null,
        });
        return { ok: true, clientUuid };
      },
    );
  } catch {
    return { ok: false, reason: "write_failed" };
  }
}
