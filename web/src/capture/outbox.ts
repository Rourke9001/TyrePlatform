import type { ErrorCode } from "../api/apiError";
import { ApiError, apiPostAs } from "../api/client";
import { allowFreshTokenAgain, sender, type Sender } from "../api/token";
import { ACCESS_COPY, SIGN_IN_UNAVAILABLE } from "../auth/actorContext";
import {
  cellKey,
  clearDraft,
  db,
  loadDraft,
  saveScreen,
  type Draft,
  type ScreenWork,
} from "./draft";
import type { SubmitMeta, SubmitPayload } from "./payload";
import { toSubmitPayload } from "./payload";
import {
  dropPhotos,
  flushPhotos,
  deletePhotosOutside,
  photoCount,
  photoDriverSubjects,
  photoTable,
  releasePhotos,
} from "./photoQueue";
import { backoffMs, mayCarry, type SendOptions } from "./sendRules";
import { draftTally, type DraftTally } from "./tally";

export type OutboxState = "queued" | "sending" | "failed";

export interface OutboxEntry {
  clientUuid: string;
  state: OutboxState;
  payload: SubmitPayload;
  queuedAt: number;
  attempts: number;
  nextAttemptAt: number;
  lastStatus: number | null;
  lastCode: ErrorCode | null;
  fleetNumber: string | null;
  driverSubject: string | null;
  legacy: boolean;
}

// iOS can delete a site's stored data after 7 days without a visit, so unsent
// work warns well before that.
const STALE_AFTER_MS = 48 * 3600 * 1000;

const table = () => db.table<OutboxEntry, string>("outbox");

export const CLOCK_AHEAD_COPY =
  "This phone's clock is ahead, so the office could not accept it yet. It will send later. Check the time.";

export const SERVER_HOLD_COPY = "The server could not take it yet. It will send by itself.";

export const NOT_ON_TASK_COPY =
  "This inspection is not filed against one of your tasks, so the office could not accept it. Your readings are saved. Call the tyre office.";

export const STAMP_HOLD_COPY = "The driver who captured it needs to sign in here to send it.";

export function heldBy(lastStatus: number | null, lastCode: ErrorCode | null): string | null {
  if (lastStatus === 401) return "Sign in to send it.";
  if (lastCode === "auth_unavailable") return SIGN_IN_UNAVAILABLE;
  if (lastCode === "tenant_inactive") return ACCESS_COPY["tenant-inactive"].body;
  if (lastCode === "not_provisioned") return ACCESS_COPY["not-set-up"].body;
  if (lastCode === "TY021") return CLOCK_AHEAD_COPY;
  if (lastStatus !== null) return SERVER_HOLD_COPY;
  return null;
}

export function classify(error: unknown): "permanent" | "retryable" {
  if (error instanceof ApiError) {
    if (error.code === "TY021") return "retryable";
    if (
      error.status === 403 &&
      (error.code === "tenant_inactive" || error.code === "not_provisioned")
    ) {
      return "retryable";
    }
    if ([400, 403, 409, 422].includes(error.status)) return "permanent";
    return "retryable";
  }
  return "retryable";
}

export function isStale(entry: { queuedAt: number }, now: number = Date.now()): boolean {
  return now - entry.queuedAt >= STALE_AFTER_MS;
}

export async function listOutbox(): Promise<OutboxEntry[]> {
  return table().toArray();
}

export async function discardEntry(clientUuid: string): Promise<void> {
  await db.transaction("rw", table(), photoTable(), async () => {
    const entry = await table().get(clientUuid);
    if (!entry) return;
    if (entry.state !== "failed") {
      throw new Error(
        "Only an inspection the office has refused can be removed; this one is not refused.",
      );
    }
    await table().delete(clientUuid);
    await dropPhotos(clientUuid);
  });
}

export async function queueDraft(meta: SubmitMeta): Promise<OutboxEntry> {
  return db.transaction("rw", db.drafts, table(), photoTable(), async () => {
    const draft = await loadDraft();
    if (!draft) throw new Error("No inspection in progress.");

    const payload = toSubmitPayload(draft, meta);
    if (payload.readings.length === 0) {
      throw new Error("No completed positions to submit.");
    }

    const entry: OutboxEntry = {
      clientUuid: draft.clientUuid,
      state: "queued",
      payload,
      queuedAt: Date.now(),
      attempts: 0,
      nextAttemptAt: 0,
      lastStatus: null,
      lastCode: null,
      fleetNumber: draft.fleetNumber,
      driverSubject: draft.driverSubject,
      legacy: draft.legacy,
    };
    await table().put(entry);
    await deletePhotosOutside(
      draft.clientUuid,
      new Set(payload.readings.map((r) => cellKey(r.vehicle_id, r.position_id))),
    );
    await clearDraft();
    return entry;
  });
}

export async function submitDraft(work: ScreenWork, meta: SubmitMeta): Promise<OutboxEntry> {
  return db.transaction("rw", db.drafts, table(), photoTable(), async () => {
    await saveScreen(work);
    return queueDraft(meta);
  });
}

async function recordFailure(entry: OutboxEntry, error: unknown): Promise<void> {
  const attempts = entry.attempts + 1;
  const permanent = classify(error) === "permanent";
  await table().update(entry.clientUuid, {
    state: permanent ? "failed" : "queued",
    attempts,
    nextAttemptAt: permanent ? 0 : Date.now() + backoffMs(attempts),
    lastStatus: error instanceof ApiError ? error.status : null,
    lastCode: error instanceof ApiError ? error.code : null,
  });
}

const sentListeners = new Set<(sent: SubmitPayload) => void>();

export function onInspectionSent(listener: (sent: SubmitPayload) => void): () => void {
  sentListeners.add(listener);
  return () => void sentListeners.delete(listener);
}

const inFlight = new Map<string, Promise<void>>();

export async function attemptSend(
  clientUuid: string,
  opts: SendOptions = {},
  credential: () => Promise<Sender> = sender,
): Promise<void> {
  const entry = await table().get(clientUuid);
  if (!entry) return;
  if (entry.state === "failed" && !opts.force) return;
  if (!opts.force && !opts.ignoreBackoff && Date.now() < entry.nextAttemptAt) return;

  const running = inFlight.get(clientUuid);
  if (running !== undefined) return running;
  const sending = sendEntry(entry, credential).finally(() => inFlight.delete(clientUuid));
  inFlight.set(clientUuid, sending);
  return sending;
}

async function sendEntry(entry: OutboxEntry, credential: () => Promise<Sender>): Promise<void> {
  const { clientUuid } = entry;
  let who: Sender;
  try {
    who = await credential();
  } catch (error) {
    if (entry.state === "failed") return;
    await recordFailure(entry, error);
    return;
  }
  if (!mayCarry(entry, who.subject)) return;

  if ((await table().update(clientUuid, { state: "sending" })) === 0) return;
  try {
    await apiPostAs<{ inspectionId: string }>("/api/inspections", entry.payload, who);
    await db.transaction("rw", table(), photoTable(), async () => {
      await table().delete(clientUuid);
      await releasePhotos(clientUuid);
    });
  } catch (error) {
    await recordFailure(entry, error);
    return;
  }
  for (const listener of sentListeners) listener(entry.payload);
}

export async function flushOutbox(opts: SendOptions = {}): Promise<void> {
  if (opts.force) allowFreshTokenAgain();
  let failed: { error: unknown } | null = null;
  const credential = async (): Promise<Sender> => {
    if (failed !== null) throw failed.error;
    try {
      return await sender();
    } catch (error) {
      failed = { error };
      throw error;
    }
  };
  const faulted = () => console.error("the outbox could not be read or written");
  let entries: OutboxEntry[] = [];
  try {
    entries = await listOutbox();
  } catch {
    faulted();
  }
  for (const entry of entries) {
    try {
      await attemptSend(entry.clientUuid, opts, credential);
    } catch {
      faulted();
    }
  }
  await flushPhotos(opts, credential);
}

export async function heldDriverSubjectsOrNone(): Promise<string[]> {
  try {
    const [draft, entries, photos] = await Promise.all([
      loadDraft(),
      listOutbox(),
      photoDriverSubjects(),
    ]);
    const rows = [...(draft ? [draft] : []), ...entries];
    const stamps = rows.flatMap((r) =>
      !r.legacy && r.driverSubject !== null ? [r.driverSubject] : [],
    );
    return [...stamps, ...photos];
  } catch {
    return [];
  }
}

export interface HeldDraft {
  vehicleId: string;
  taskId: string | null;
  fleetNumber: string | null;
  startedAt: string;
  driverSubject: string | null;
  legacy: boolean;
  tally: DraftTally;
}

export interface HeldWork {
  draft: HeldDraft | null;
  entries: number;
  photos: number;
}

function heldDraftOf(draft: Draft | undefined): HeldDraft | null {
  if (draft === undefined) return null;
  const { vehicleId, taskId, fleetNumber, startedAt, driverSubject, legacy } = draft;
  return {
    vehicleId,
    taskId,
    fleetNumber,
    startedAt,
    driverSubject,
    legacy,
    tally: draftTally(draft),
  };
}

export async function readHeldDraft(): Promise<HeldDraft | null> {
  return heldDraftOf(await loadDraft());
}

export async function readHeldWork(): Promise<HeldWork> {
  const [draft, entries, photos] = await Promise.all([loadDraft(), table().count(), photoCount()]);
  return { draft: heldDraftOf(draft), entries, photos };
}

export async function heldWorkOrNone(): Promise<HeldWork> {
  try {
    return await readHeldWork();
  } catch {
    return { draft: null, entries: 0, photos: 0 };
  }
}

export const HEARTBEAT_MS = 30_000;

export function startOutboxHeartbeat(): () => void {
  const handle = window.setInterval(() => void flushOutbox(), HEARTBEAT_MS);
  return () => window.clearInterval(handle);
}
