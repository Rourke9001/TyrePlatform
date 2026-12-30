import Dexie, { liveQuery, type Table } from "dexie";

import type { ErrorCode } from "../api/apiError";
import { ApiError } from "../api/client";
import { PHOTO_REFUSAL_CODES, uploadPhoto } from "../api/photos";
import { sender, type Sender } from "../api/token";

import type { CaptureConfig } from "./captureContext";
import { cellKey, type CellKey, clearDraft, db, InspectionEnded, loadDraft } from "./draft";
import { compressPhoto } from "./photoCompress";
import { backoffMs, mayCarry, type SendOptions } from "./sendRules";

// A held photograph waits until the server has its inspection, and a failed one
// was refused for good. A sent one is deleted.
type PhotoState = "held" | "queued" | "sending" | "failed";

export interface PhotoRow {
  clientUuid: string;
  inspectionClientUuid: string;
  vehicleId: string;
  positionId: string;
  // Absent on a row stored before photographs named their tyre.
  tyreId?: string | null;
  capturedAt: string;
  // Not a Blob: WebKit can send an empty body for a Blob read back from
  // IndexedDB.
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
  lastCode: ErrorCode | null;
}

export const photoTable = (): Table<PhotoRow, string> => db.table<PhotoRow, string>("photos");

// eachKey reads only the index. toArray would load every photograph's bytes.
async function cellsOf(
  inspectionClientUuid: string,
): Promise<{ key: string; vehicleId: string; cell: CellKey }[]> {
  const out: { key: string; vehicleId: string; cell: CellKey }[] = [];
  await photoTable()
    .where("[inspectionClientUuid+vehicleId+positionId]")
    .between([inspectionClientUuid, Dexie.minKey], [inspectionClientUuid, Dexie.maxKey])
    .eachKey((indexKey, cursor) => {
      const [, vehicleId, positionId] = indexKey as [string, string, string];
      out.push({ key: cursor.primaryKey, vehicleId, cell: cellKey(vehicleId, positionId) });
    });
  return out;
}

export async function deletePhotosOutside(
  inspectionClientUuid: string,
  kept: ReadonlySet<CellKey>,
): Promise<void> {
  const dropped = (await cellsOf(inspectionClientUuid))
    .filter((c) => !kept.has(c.cell))
    .map((c) => c.key);
  if (dropped.length > 0) await photoTable().bulkDelete(dropped);
}

export async function releasePhotos(inspectionClientUuid: string): Promise<void> {
  await photoTable()
    .where("inspectionClientUuid")
    .equals(inspectionClientUuid)
    .modify({ state: "queued" });
}

export async function dropPhotos(inspectionClientUuid: string): Promise<void> {
  await photoTable().where("inspectionClientUuid").equals(inspectionClientUuid).delete();
}

export async function discardDraft(clientUuid: string): Promise<void> {
  await db.transaction("rw", db.drafts, photoTable(), async () => {
    const draft = await loadDraft();
    if (draft?.clientUuid !== clientUuid) throw new InspectionEnded();
    await dropPhotos(clientUuid);
    await clearDraft();
  });
}

export interface PhotoSettings {
  requirement: "optional" | "on_exception" | "mandatory";
  maxPerPosition: number;
  maxDimensionPx: number;
  jpegQualityPct: number;
}

export function photoSettings(config: CaptureConfig): PhotoSettings | null {
  const { photoRequirement, photoMaxPerPosition, photoMaxDimensionPx, photoJpegQualityPct } =
    config;
  if (
    photoRequirement == null ||
    photoMaxPerPosition == null ||
    photoMaxDimensionPx == null ||
    photoJpegQualityPct == null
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

export interface HeldPhoto extends Pick<PhotoRow, "tyreId"> {
  clientUuid: string;
  bytes: ArrayBuffer;
}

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
    .map((r) => ({ clientUuid: r.clientUuid, tyreId: r.tyreId, bytes: r.bytes }));
}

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

export function ofAnotherTyre(photoOf: PhotoRow["tyreId"], tyreId: string | null): boolean {
  return photoOf != null && photoOf !== tyreId;
}

export interface CellPhotoTyres {
  vehicleId: string;
  tyreIds: PhotoRow["tyreId"][];
}

// No index holds the tyre, so this reads whole rows, one at a time to hold the bytes of
// one photograph at most.
export async function heldPhotoTyres(
  inspectionClientUuid: string,
): Promise<Map<CellKey, CellPhotoTyres>> {
  const out = new Map<CellKey, CellPhotoTyres>();
  await photoTable()
    .where("inspectionClientUuid")
    .equals(inspectionClientUuid)
    .each(({ vehicleId, positionId, tyreId }) => {
      const cell = cellKey(vehicleId, positionId);
      out.set(cell, { vehicleId, tyreIds: [...(out.get(cell)?.tyreIds ?? []), tyreId] });
    });
  return out;
}

export function watchPhotoTyres(
  inspectionClientUuid: string,
  onRead: (photos: Map<CellKey, CellPhotoTyres> | null) => void,
): () => void {
  const watching = liveQuery(() =>
    heldPhotoTyres(inspectionClientUuid).catch(() => null),
  ).subscribe(onRead);
  return () => watching.unsubscribe();
}

// Awaiting anything but IndexedDB ends a Dexie transaction, so compression runs
// before it and the draft and the count are checked again inside.
export async function addPhoto(
  inspectionClientUuid: string,
  file: Blob,
  { vehicleId, positionId, tyreId }: Pick<PhotoRow, "vehicleId" | "positionId" | "tyreId">,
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
          tyreId,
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
        });
        return { ok: true, clientUuid };
      },
    );
  } catch (error) {
    return { ok: false, reason: quotaRefused(error) ? "no_room" : "write_failed" };
  }
}

function quotaRefused(error: unknown): boolean {
  const named = (e: unknown) =>
    typeof e === "object" && e !== null && "name" in e && e.name === "QuotaExceededError";
  return (
    named(error) ||
    (typeof error === "object" && error !== null && "inner" in error && named(error.inner))
  );
}

function classifyPhoto(error: unknown): "failed" | "retry" {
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
  });
}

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
      await photoTable().delete(key);
    } catch (error) {
      await recordPhotoFailure(row, error);
    }
  }
}

let running: Promise<void> | null = null;
let again: Promise<void> | null = null;
let againOpts: SendOptions = {};

export function flushPhotos(
  opts: SendOptions = {},
  credential: () => Promise<Sender> = sender,
): Promise<void> {
  if (running === null) {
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

export function photoCount(): Promise<number> {
  return photoTable().count();
}

export async function photoDriverSubjects(): Promise<string[]> {
  return (await photoTable().orderBy("driverSubject").uniqueKeys()) as string[];
}

export interface PhotoSummary {
  waiting: number;
  failed: { clientUuid: string; fleetNumber: string | null }[];
  awaitingSignIn: { driverSubject: string | null; legacy: boolean }[];
}

// Reads the indexes so that no photograph bytes load. Only a row with no driver,
// which the index leaves out, is read whole.
async function readAwaitingSignIn(): Promise<PhotoSummary["awaitingSignIn"]> {
  const keys = new Set(await photoTable().where("lastStatus").equals(401).primaryKeys());
  if (keys.size === 0) return [];
  const out: PhotoSummary["awaitingSignIn"] = [];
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

export async function photoSummary(): Promise<PhotoSummary> {
  const inState = (state: PhotoState) =>
    photoTable().where("[state+addedAt]").between([state, -Infinity], [state, Infinity]);
  const outboxKeys = (await db
    .table("outbox")
    .where("state")
    .anyOf("queued", "sending")
    .primaryKeys()) as string[];
  const [queued, sending, behindOutbox, failed, awaitingSignIn] = await Promise.all([
    inState("queued").count(),
    inState("sending").count(),
    outboxKeys.length === 0
      ? Promise.resolve(0)
      : photoTable().where("inspectionClientUuid").anyOf(outboxKeys).count(),
    inState("failed").toArray(),
    readAwaitingSignIn(),
  ]);
  return {
    waiting: queued + sending + behindOutbox,
    failed: failed.map((r) => ({ clientUuid: r.clientUuid, fleetNumber: r.fleetNumber })),
    awaitingSignIn,
  };
}
