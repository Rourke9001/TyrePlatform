// The phone's photograph store (TYRE-152, spec D7): each photograph held,
// compressed, until the API acknowledges it, and sent apart from its
// inspection (ADR-0026). A queue, not a sync engine (rule 7).

import type { Table } from "dexie";

import { ApiError } from "../api/client";
import { PHOTO_REFUSAL_CODES, uploadPhoto } from "../api/photos";
import { sender, type Sender } from "../api/token";

import type { CaptureConfig } from "./captureContext";
import { cellKey, clearDraft, db, InspectionEnded, loadDraft } from "./draft";
import { compressPhoto } from "./photoCompress";
import { backoffMs, mayCarry, type SendOptions } from "./sendRules";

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
// neither outlives the other. It deletes only the inspection the driver was
// asked about (FR-OFF-014, TYRE-543).
export async function discardDraft(clientUuid: string): Promise<void> {
  await db.transaction("rw", db.drafts, photoTable(), async () => {
    const draft = await loadDraft();
    if (draft?.clientUuid !== clientUuid) throw new InspectionEnded();
    await dropPhotos(clientUuid);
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

// FR-OFF-008. estimate() is missing before iOS 17, and its absence or its
// rejection reads as enough room: a write that then fails reports itself
// (Lead's call 14).
export async function photoRoom(bytes: number): Promise<"enough" | "short"> {
  const storage = navigator.storage as StorageManager | undefined;
  if (storage?.estimate === undefined) return "enough";
  let estimate: StorageEstimate;
  try {
    estimate = await storage.estimate();
  } catch {
    return "enough";
  }
  const { quota, usage } = estimate;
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

export type AddPhotoFailure = Extract<AddPhotoResult, { ok: false }>["reason"];

export interface HeldPhoto {
  clientUuid: string;
  bytes: ArrayBuffer;
}

// The open draft's photographs at one cell, oldest first, for the tyre
// sheet's thumbnails (spec D4).
export async function heldPhotosAt(
  inspectionClientUuid: string,
  vehicleId: string,
  positionId: string,
): Promise<HeldPhoto[]> {
  const rows = await photoTable()
    .where("[inspectionClientUuid+vehicleId+positionId]")
    .equals([inspectionClientUuid, vehicleId, positionId])
    .toArray();
  return rows
    .sort((a, b) => a.addedAt - b.addedAt)
    .map((r) => ({ clientUuid: r.clientUuid, bytes: r.bytes }));
}

// The sheet's Remove: only a photograph still with its draft. One the
// outbox has released is the driver's work in flight (discardPhoto's rule).
export async function removeHeldPhoto(clientUuid: string): Promise<void> {
  await db.transaction("rw", photoTable(), async () => {
    const row = await photoTable().get(clientUuid);
    if (!row) return;
    if (row.state !== "held") {
      throw new Error(
        "Only a photograph still with its inspection on this phone can be removed here.",
      );
    }
    await photoTable().delete(clientUuid);
  });
}

// The review's counts by cell, through the cell index, so no bytes load.
export async function heldPhotoCounts(inspectionClientUuid: string): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const { cell } of await cellsOf(inspectionClientUuid))
    out.set(cell, (out.get(cell) ?? 0) + 1);
  return out;
}

// A photograph for a cell of the inspection on screen, refused with a reason
// rather than a throw. "no_draft" is that inspection ended, as mutate's
// InspectionEnded is for a reading (TYRE-543). Compression and the room check run outside the transaction, since
// an await on anything but IndexedDB commits a Dexie transaction; the
// transaction then re-reads the draft and recounts before it writes.
export async function addPhoto(
  inspectionClientUuid: string,
  file: Blob,
  vehicleId: string,
  positionId: string,
  settings: PhotoSettings,
  compress: typeof compressPhoto = compressPhoto,
): Promise<AddPhotoResult> {
  const capturedAt = new Date().toISOString();
  if ((await loadDraft())?.clientUuid !== inspectionClientUuid) {
    return { ok: false, reason: "no_draft" };
  }
  if ((await countAt(inspectionClientUuid, vehicleId, positionId)) >= settings.maxPerPosition) {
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
        if (current?.clientUuid !== inspectionClientUuid) return { ok: false, reason: "no_draft" };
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
  } catch (error) {
    // FR-OFF-008: the browser's own quota refusing the write is the phone
    // short of space, which photoRoom's estimate may not have seen.
    return { ok: false, reason: quotaRefused(error) ? "no_room" : "write_failed" };
  }
}

// Dexie names the error as IndexedDB did, or carries it as the inner cause
// of the transaction's abort.
function quotaRefused(error: unknown): boolean {
  const named = (e: unknown) =>
    typeof e === "object" && e !== null && "name" in e && e.name === "QuotaExceededError";
  return (
    named(error) ||
    (typeof error === "object" && error !== null && "inner" in error && named(error.inner))
  );
}

// What ends a photograph's retries (spec D7 and its rider). The route's own
// refusals, and a 400, 403 or 422 whatever its code, since waiting changes
// none and a photograph that retried one for good would have no Remove while
// sign-out is refused (U270). The two 403s the outbox retries retry here
// too. A bare 404 or 405 is an API revision without the route, as during a
// release, and a bare conflict is two tabs racing; both retry.
export function classifyPhoto(error: unknown): "failed" | "retry" {
  if (!(error instanceof ApiError)) return "retry";
  const codes: readonly string[] = PHOTO_REFUSAL_CODES;
  if (error.code !== null && codes.includes(error.code)) return "failed";
  if (
    error.status === 403 &&
    (error.code === "tenant_inactive" || error.code === "not_provisioned")
  ) {
    return "retry";
  }
  return [400, 403, 422].includes(error.status) ? "failed" : "retry";
}

async function recordPhotoFailure(row: PhotoRow, error: unknown): Promise<void> {
  const attempts = row.attempts + 1;
  const failed = classifyPhoto(error) === "failed";
  await photoTable().update(row.clientUuid, {
    state: failed ? "failed" : "queued",
    attempts,
    nextAttemptAt: failed ? 0 : Date.now() + backoffMs(attempts),
    lastStatus: error instanceof ApiError ? error.status : null,
    lastCode: error instanceof ApiError ? error.code : null,
    lastError: error instanceof Error ? error.message : String(error),
  });
}

// The order a flush sends in: a row a reload left in sending first, then the
// queued oldest first, by key alone so no bytes are loaded.
async function sendOrder(): Promise<string[]> {
  const keysIn = (state: PhotoState) =>
    photoTable()
      .where("[state+addedAt]")
      .between([state, -Infinity], [state, Infinity])
      .primaryKeys();
  return [...(await keysIn("sending")), ...(await keysIn("queued"))];
}

async function drain(opts: SendOptions, credential: () => Promise<Sender>): Promise<void> {
  for (const key of await sendOrder()) {
    const row = await photoTable().get(key);
    if (!row || row.state === "held" || row.state === "failed") continue;
    if (!opts.force && !opts.ignoreBackoff && Date.now() < row.nextAttemptAt) continue;
    let who: Sender;
    try {
      who = await credential();
    } catch (error) {
      await recordPhotoFailure(row, error);
      continue;
    }
    // U104: against the credential about to be attached; a refusal leaves
    // the row as it was.
    if (!mayCarry(row, who.subject)) continue;
    if ((await photoTable().update(key, { state: "sending" })) === 0) continue;
    try {
      await uploadPhoto(
        {
          inspectionClientUuid: row.inspectionClientUuid,
          photoClientUuid: row.clientUuid,
          vehicleId: row.vehicleId,
          positionId: row.positionId,
          capturedAt: row.capturedAt,
          bytes: row.bytes,
        },
        who,
      );
      // 201 or 200 alike: the server has it, which is all the queue asks.
      await photoTable().delete(key);
    } catch (error) {
      await recordPhotoFailure(row, error);
    }
  }
}

// One drain at a time on this page, one photograph at a time within it. A
// flush that overlaps joins the running one; one carrying force or
// ignoreBackoff runs once more after it, at most one waiting.
let running: Promise<void> | null = null;
let again: Promise<void> | null = null;
let againOpts: SendOptions = {};

// After the outbox, on each of its triggers (flushOutbox), and after Send.
// Never background sync (rule 7).
export function flushPhotos(
  opts: SendOptions = {},
  credential: () => Promise<Sender> = sender,
): Promise<void> {
  if (running === null) {
    // Every trigger calls this with void, so an IndexedDB fault is logged
    // here rather than left unhandled; the rows stay for the next flush.
    running = drain(opts, credential)
      .catch(() => {
        console.error("the photograph queue could not be read or written");
      })
      .finally(() => {
        running = null;
      });
    return running;
  }
  if (!opts.force && !opts.ignoreBackoff) return running;
  againOpts = {
    force: (againOpts.force ?? false) || opts.force,
    ignoreBackoff: (againOpts.ignoreBackoff ?? false) || opts.ignoreBackoff,
  };
  again ??= running.then(() => {
    const o = againOpts;
    againOpts = {};
    again = null;
    return flushPhotos(o, credential);
  });
  return again;
}

// FR-OFF-013's Remove for a photograph: only one the server refused; one
// queued or sending is the driver's work in flight.
export async function discardPhoto(clientUuid: string): Promise<void> {
  await db.transaction("rw", photoTable(), async () => {
    const row = await photoTable().get(clientUuid);
    if (!row) return;
    if (row.state !== "failed") {
      throw new Error(
        "Only a photograph the office has refused can be removed; this one is not refused.",
      );
    }
    await photoTable().delete(clientUuid);
  });
}

// Every photograph on the phone, a draft's included, for the sign-out
// refusal and the install hint (U270, PD-S3). By count, so no bytes load.
export function photoCount(): Promise<number> {
  return photoTable().count();
}

// U104: the drivers whose photographs are held here. A legacy row carries
// no subject, so it is in no one's name, as a legacy inspection is not.
export async function photoStamps(): Promise<string[]> {
  return (await photoTable().orderBy("driverSubject").uniqueKeys()) as string[];
}

export interface PhotoSummary {
  waiting: number;
  failed: { clientUuid: string; fleetNumber: string | null }[];
  // The stamps of the photographs a 401 holds, for the band's sign-in line.
  signIn: { driverSubject: string | null; legacy: boolean }[];
}

// Through the indexes, so no bytes load: a stamped row is not legacy, since
// only a row written before the stamp is (draft.ts, version 2), and the rare
// unstamped one is read whole. A 401 always retries, so none is failed.
async function signInHolds(): Promise<PhotoSummary["signIn"]> {
  const keys = new Set(await photoTable().where("lastStatus").equals(401).primaryKeys());
  if (keys.size === 0) return [];
  const out: PhotoSummary["signIn"] = [];
  await photoTable()
    .orderBy("driverSubject")
    .eachKey((subject, cursor) => {
      if (keys.delete(cursor.primaryKey))
        out.push({ driverSubject: subject as string, legacy: false });
    });
  for (const row of await photoTable().bulkGet([...keys])) {
    if (row) out.push({ driverSubject: row.driverSubject, legacy: row.legacy });
  }
  return out;
}

// What the outbox band says of photographs. Waiting is what the next flush
// may send: the queued and sending rows, and the held rows of an inspection
// in the outbox that is not refused, since the acknowledgement releases
// them. A draft's photograph is not waiting, and Sync now would send nothing
// of it.
export async function photoSummary(): Promise<PhotoSummary> {
  const inState = (state: PhotoState) =>
    photoTable().where("[state+addedAt]").between([state, -Infinity], [state, Infinity]);
  const outboxKeys = (await db
    .table("outbox")
    .where("state")
    .anyOf("queued", "sending")
    .primaryKeys()) as string[];
  const [queued, sending, held, failed, signIn] = await Promise.all([
    inState("queued").count(),
    inState("sending").count(),
    outboxKeys.length === 0
      ? Promise.resolve(0)
      : photoTable().where("inspectionClientUuid").anyOf(outboxKeys).count(),
    inState("failed").toArray(),
    signInHolds(),
  ]);
  return {
    waiting: queued + sending + held,
    failed: failed.map((r) => ({ clientUuid: r.clientUuid, fleetNumber: r.fleetNumber })),
    signIn,
  };
}
