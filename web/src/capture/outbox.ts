import { ApiError, apiPostAs } from "../api/client";
import { sender, type Sender } from "../api/token";
import { ACCESS_COPY } from "../auth/actorContext";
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
  keepPhotosOnQueue,
  photoCount,
  photoStamps,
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
  // The refusal's reason (ADR-0012); the status alone cannot separate
  // FR-INS-038's duplicate window from any other conflict. Null where the
  // refusal carried no envelope, or predates this field.
  lastCode: string | null;
  // Diagnostics only, never rendered: a mapped SQLSTATE 422 can carry a raw
  // constraint name no driver can act on (FR-OFF-013 wants a supported
  // recovery action, not the server's reason).
  lastError: string | null;
  // TYRE-167: the entry outlives the draft (queueDraft clears it), so the
  // vehicle on the cab, not a buried UUID, is what a driver recognises a
  // refused inspection by.
  fleetNumber: string | null;
  // U104, copied from the draft: who captured it, and whether it predates
  // the stamp.
  driverSubject: string | null;
  legacy: boolean;
}

// FR-OFF-020: approximately two days, when iOS eviction becomes a real risk.
const STALE_AFTER_MS = 48 * 3600 * 1000;

const table = () => db.table<OutboxEntry, string>("outbox");

// TYRE-215: what the outbox band and the done screen both say of an entry
// TY021 holds, so the two never say different things. The driver can fix it
// without the office, and signal does not.
export const CLOCK_AHEAD_COPY =
  "This phone's clock is ahead, so the office could not accept it yet. It will send later. Check the time.";

export const SERVER_HOLD_COPY = "The server could not take it yet. It will send by itself.";

// TYRE-319: what the done screen and the outbox band both say of an entry
// refused TY029. Only work queued before the task check, or by an old copy
// of the app, meets it: the capture gate keeps a current phone from queueing
// one.
export const NOT_ON_TASK_COPY =
  "This inspection is not filed against one of your tasks, so the office could not accept it. Your readings are saved. Call the tyre office.";

// U104: what the outbox band and the done screen say of an entry the phone's
// subject may not carry. Only the driver its stamp names can send it.
export const STAMP_HOLD_COPY = "The driver who captured it needs to sign in here to send it.";

// What holds a queued entry when signal is not the cause, in the words the
// done screen and the outbox band both use: a sign-in, the account, the
// token store's latch, the phone's clock, or a server that answered. Null
// while it waits on signal. TYRE-465 makes this one table for every screen.
export function heldBy(lastStatus: number | null, lastCode: string | null): string | null {
  if (lastStatus === 401) return "Sign in to send it.";
  if (lastCode === "auth_unavailable") return ACCESS_COPY.unavailable.body;
  if (lastCode === "tenant_inactive") return ACCESS_COPY["tenant-inactive"].body;
  if (lastCode === "not_provisioned") return ACCESS_COPY["not-set-up"].body;
  if (lastCode === "TY021") return CLOCK_AHEAD_COPY;
  if (lastStatus !== null) return SERVER_HOLD_COPY;
  return null;
}

// A permanent refusal reads the same in 30 minutes or 30 hours, so retrying
// burns battery/airtime (NFR-CST-010) while hiding that a person must act.
// 403 sits here (no capability gained by waiting); 401 does not (an
// expired session, recovered by signing in, drains the queue).
export function classify(error: unknown): "permanent" | "retryable" {
  if (error instanceof ApiError) {
    // TYRE-215: the future-skew refusal (TY021, 000041) is a 422 that time
    // cures: the same payload lands once the server clock passes the
    // stamped instant, so it is the one 422 that retries.
    if (error.code === "TY021") return "retryable";
    // A tenant's state and a missing tenant claim are put right away from
    // the phone, and failing either would fail every queued inspection in the
    // fleet at once (TYRE-376). A plain forbidden stays permanent (PD-S1).
    if (
      error.status === 403 &&
      (error.code === "tenant_inactive" || error.code === "not_provisioned")
    ) {
      return "retryable";
    }
    if ([400, 403, 409, 422].includes(error.status)) return "permanent";
    return "retryable";
  }
  // A TypeError from fetch is a dead network, which is the case this whole
  // design exists for.
  return "retryable";
}

export function isStale(entry: { queuedAt: number }, now: number = Date.now()): boolean {
  return now - entry.queuedAt >= STALE_AFTER_MS;
}

export async function listOutbox(): Promise<OutboxEntry[]> {
  const entries = await table().toArray();
  // TYRE-167: an entry written before fleetNumber existed has no such column
  // in its stored row, so Dexie hands it back as undefined, not null. One
  // normalisation here rather than an `?? null` at every consumer.
  return entries.map((e) => ({
    ...e,
    fleetNumber: e.fleetNumber ?? null,
    driverSubject: e.driverSubject ?? null,
    legacy: e.legacy ?? false,
  }));
}

// TYRE-167/FR-OFF-013: only a FAILED entry may go; queued and sending are
// the driver's work in flight, which FR-OFF-014 forbids dropping. The
// caller confirms (ConfirmDiscard).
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

// One transaction: no moment between removing the draft and inserting the
// queue entry where a crash loses the inspection (FR-OFF-014).
export async function queueDraft(meta: SubmitMeta): Promise<OutboxEntry> {
  return db.transaction("rw", db.drafts, table(), photoTable(), async () => {
    const draft = await loadDraft();
    if (!draft) throw new Error("No inspection in progress.");

    // 000023 refuses an empty readings array (TY005 -> 422, permanent), so
    // queueing one would strand a finishable draft; left as a draft
    // instead (FR-OFF-014, SRS Appendix H).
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
      lastError: null,
      fleetNumber: draft.fleetNumber ?? null,
      driverSubject: draft.driverSubject,
      legacy: draft.legacy,
    };
    await table().put(entry);
    await keepPhotosOnQueue(
      draft.clientUuid,
      new Set(payload.readings.map((r) => cellKey(r.vehicle_id, r.position_id))),
    );
    // Through the module that owns the key, not a second copy of the string:
    // a draft this fails to delete leaves the next startDraft refusing for
    // good (FR-OFF-014's "already in progress").
    await clearDraft();
    return entry;
  });
}

// Submit. The save and the queue write are one transaction, so no other tab
// changes the draft between them (FR-OFF-014).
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
    lastError: error instanceof Error ? error.message : String(error),
  });
}

// TYRE-389: the sends this page has in flight, so a flush that overlaps
// another joins its send instead of posting the entry twice. The claim comes
// after the backoff check, so a flush that will not send cannot hold off the
// one after sign-in, and it always ends, because a request is bounded
// (client.ts).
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
    // Throws while the token store is latched or unconfigured, so a refused
    // credential never reaches the API from here (spec section 4, A fresh
    // token refused).
    who = await credential();
  } catch (error) {
    // Nothing was sent, so a refused entry keeps its refusal and its Remove
    // (spec section 4, After sign-in).
    if (entry.state === "failed") return;
    // Signed out (401) or no network to renew, recorded like a refused send
    // so the indicator can say which.
    await recordFailure(entry, error);
    return;
  }
  // Against the credential about to be attached, never a session read again,
  // and under force too. A refusal leaves state, attempts and backoff as
  // they were (U104).
  const stamp = { driverSubject: entry.driverSubject ?? null, legacy: entry.legacy ?? false };
  if (!mayCarry(stamp, who.subject)) return;

  // Remove deletes only a failed row, so a forced send whose renewal ran
  // while the driver removed it finds nothing to claim and posts nothing
  // (FR-OFF-013).
  if ((await table().update(clientUuid, { state: "sending" })) === 0) return;
  try {
    // FR-OFF-011: 201 first time, 200 on replay, and the outbox treats them
    // identically. The server has the inspection either way, which is the
    // only question the queue is asking.
    await apiPostAs<{ inspectionId: string }>("/api/inspections", entry.payload, who);
    // The entry goes and its photographs may send, together: a release that
    // fails keeps the entry, whose replay answers 200 and settles both.
    await db.transaction("rw", table(), photoTable(), async () => {
      await table().delete(clientUuid);
      await releasePhotos(clientUuid);
    });
  } catch (error) {
    await recordFailure(entry, error);
  }
}

// FR-OFF-009: on app-open and whenever connectivity returns while the app is
// open. Never Background Sync. iOS Safari does not have it and ADR-0009
// settled that this design does not depend on it.
export async function flushOutbox(opts: SendOptions = {}): Promise<void> {
  // TYRE-385: a credential that failed fails the same way for the rest of
  // the flush, so it is asked for until it first fails, not once per entry
  // (each ask could be a bounded renewal). Every due entry still records the
  // failure, so the band counts them all, and a success is asked again per
  // entry, so none sends on a token that expired mid-flush.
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
  // Every trigger calls this with void, so an IndexedDB fault is logged
  // here, as the photograph drain's is; the entries stay for the next flush
  // and the photographs still get their pass (TYRE-487 M4). Guarded per
  // entry, so one entry's fault does not hold back the rest (TYRE-487 R3).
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
  // Photographs after inspections, so every trigger covers both and an
  // inspection acknowledged above releases its photographs to this pass
  // (TYRE-152, spec D7).
  await flushPhotos(opts, credential);
}

// U104: the drivers whose work is held on this phone. Legacy rows send under
// whoever signs in, so they are not anyone's. A failed read is nothing held
// (spec section 4, TYRE-317); the send guard never relies on this.
export async function heldStamps(): Promise<string[]> {
  try {
    const [draft, entries, photos] = await Promise.all([loadDraft(), listOutbox(), photoStamps()]);
    const rows = [...(draft ? [draft] : []), ...entries];
    const stamps = rows.flatMap((r) =>
      !r.legacy && r.driverSubject !== null ? [r.driverSubject] : [],
    );
    return [...stamps, ...photos];
  } catch {
    return [];
  }
}

// What "My inspections" and the sign-out refusal need to name a held draft
// and link back to it (TYRE-319).
export interface HeldDraft {
  vehicleId: string;
  taskId: string | null;
  fleetNumber: string | null;
  startedAt: string;
  driverSubject: string | null;
  legacy: boolean;
  // Today's count of what the draft holds (spec D7).
  tally: DraftTally;
}

export interface HeldWork {
  draft: HeldDraft | null;
  entries: number;
  // Every photograph on the phone, a draft's included (U270, TYRE-152).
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

// Rejects on a failed read, as readHeldWork does.
export async function readHeldDraft(): Promise<HeldDraft | null> {
  return heldDraftOf(await loadDraft());
}

// PD-S3: a draft, every outbox entry, whatever its state, and every
// photograph (U270). The draft is reported apart, because it never sends by
// itself and the sign-out refusal names a different fix for it (U108).
// Rejects, unlike heldCount, so a caller can tell a dead store from an empty
// one (TYRE-154, spec section 4).
export async function readHeldWork(): Promise<HeldWork> {
  const [draft, entries, photos] = await Promise.all([loadDraft(), table().count(), photoCount()]);
  return { draft: heldDraftOf(draft), entries, photos };
}

// A failed read is nothing held, which sign-out relies on (spec section 4,
// TYRE-317).
export async function heldCount(): Promise<HeldWork> {
  try {
    return await readHeldWork();
  } catch {
    return { draft: null, entries: 0, photos: 0 };
  }
}

// FR-OFF-012's retry-with-backoff needs a pulse while the app is open;
// nextAttemptAt is only ever consulted by attemptSend, so without a
// heartbeat a failed entry waits for a reload that may never come.
export function startOutboxHeartbeat(
  // FR-OFF-012 requires that retries happen on a heartbeat while the app is
  // open, not any particular cadence. The interval is a parameter with a
  // default rather than a constant, so a caller can change it without this
  // becoming a second place to configure the schedule.
  everyMs = 30_000,
): () => void {
  const handle = window.setInterval(() => void flushOutbox(), everyMs);
  return () => window.clearInterval(handle);
}
