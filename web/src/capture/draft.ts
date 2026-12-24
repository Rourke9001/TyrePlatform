import Dexie, { type EntityTable } from "dexie";

import type { RecordedCode } from "./warnings";

// FR-INS-040/DR-021: the code, value and response. Null when the driver
// left without answering; app.inspection_warning.response is nullable with
// no CHECK precisely so absence is recorded as absence
// (000022_inspection_warning).
export interface RecordedWarning {
  code: RecordedCode;
  enteredValue: string | null;
  response: "ACKNOWLEDGED" | "CONFIRMED" | null;
}

// A position row belongs to an axle CONFIGURATION, not a vehicle, so two
// units of one configuration share every position id (the two links of a
// superlink, the ordinary case). The reading's identity is therefore the
// pair, matching app.reading's (inspection_id, position_id, vehicle_id) key
// (BR-VEH-003).
export function cellKey(vehicleId: string, positionId: string): string {
  return `${vehicleId}:${positionId}`;
}

export interface DraftPosition {
  positionId: string;
  // The unit that OWNS the position, which on a rig is not the motive vehicle
  // (FR-INS-061). Rig-level numbering never appears here or on the wire.
  vehicleId: string;
  tyreId: string | null;
  // Entry order, left to right in the plan view (FR-INS-029a). The server maps
  // to OUTER/CENTRE/INNER by side on save; this array is never reordered.
  treads: (number | null)[];
  pressureKpa: number | null;
  pressureTemperature: "HOT" | "COLD" | "UNKNOWN";
  // FR-INS-024 as revised by E-57: the type from the tenant's list, as the
  // driver saw it. damageFlag is true exactly when one is chosen, and the
  // note is kept only with one (spec D3).
  damageFlag: boolean;
  damageType: string | null;
  // FR-INS-027 as revised by E-59: "Not the tyre I expected". It names no
  // tyre and changes no reading (U287 item 4(c)).
  tyreDiffers: boolean;
  note: string | null;
  // NFR-OBS-007: median time-per-position, measured rather than assumed. It
  // cannot be retrofitted onto inspections already captured, which is why it
  // rides here from the first one.
  seconds: number;
  warnings: RecordedWarning[];
}

export interface Draft {
  clientUuid: string;
  vehicleId: string;
  // Named on the held-vehicle screen (CaptureFlow), which is shown exactly
  // when this vehicle's context has NOT been fetched, so the name rides in
  // the draft. Null on a draft written before the field existed; the screen
  // then says "the other vehicle" rather than inventing one.
  fleetNumber: string | null;
  combinationId: string | null;
  // FR-INS-062/063: what the driver confirmed was attached. The server records
  // a difference as an observation; it never creates a combination on submit.
  observedMemberVehicleIds: string[];
  taskId: string | null;
  startedAt: string;
  odometerKm: number | null;
  comment: string | null;
  defectReport: string | null;
  // Keyed by cellKey, never by position id. See cellKey for why the pair is
  // the identity.
  positions: Record<string, DraftPosition>;
  warnings: RecordedWarning[];
  // TYRE-155/FR-INS-066: spares the driver said this unit does not carry;
  // see withSpareAbsent below.
  absentSpares: { vehicleId: string; positionId: string }[];
  // When each cell was last changed on a screen, by cellKey, for saveScreen.
  // Absent on a draft written before the field existed (TYRE-543).
  changedAt?: Record<string, number>;
  // U104: the Entra oid of the driver who captured this, taken from the
  // last-known subject at start. Null only on a legacy row.
  driverSubject: string | null;
  // Written before the stamp existed; version 2 marked it. Only such a row
  // sends under whoever is signed in.
  legacy: boolean;
  // Null until capture has the rig's context, and on a draft written before
  // the field existed (TYRE-448).
  units: DraftUnit[] | null;
}

// Today's per-unit totals, written when capture holds the rig's context,
// since /my may not (spec D7, Lead's call 15).
export interface DraftUnit {
  vehicleId: string;
  fleetNumber: string;
  positions: number;
}

// The single row's fixed key. One in-progress inspection, whose lifetime is
// minutes or hours (FR-OFF-007 withdrawn in v1.4), not a sync queue.
const DRAFT_KEY = "current";

interface DraftRow {
  key: string;
  draft: Draft;
}

const database = new Dexie("tyre-capture") as Dexie & {
  drafts: EntityTable<DraftRow, "key">;
};
database.version(1).stores({ drafts: "key", outbox: "clientUuid, state" });
// U104: rows written before the driver stamp carry no subject. Marked once,
// here, so only they send under whoever is signed in. Dexie runs this only
// on a database older than version 2, never on a new phone.
database
  .version(2)
  .stores({ drafts: "key", outbox: "clientUuid, state" })
  .upgrade(async (tx) => {
    await tx
      .table<DraftRow, string>("drafts")
      .toCollection()
      .modify((row) => {
        row.draft = { ...row.draft, legacy: true };
      });
    await tx
      .table<{ legacy?: boolean }, string>("outbox")
      .toCollection()
      .modify((entry) => {
        entry.legacy = true;
      });
  });

// TYRE-152: the photograph table (photoQueue.ts). A new table needs no
// upgrade; the draft and outbox keep their rows. The compound index counts a
// cell's photographs, [state+addedAt] orders the send and lastStatus finds
// what a 401 holds, so none loads bytes.
database.version(3).stores({
  drafts: "key",
  outbox: "clientUuid, state",
  photos:
    "clientUuid, inspectionClientUuid, [inspectionClientUuid+vehicleId+positionId], [state+addedAt], driverSubject, lastStatus",
});

export const db = database;

// The persisted draft is one unversioned JSON blob, so a shape change meets
// an older row with no schema to refuse it, silently: an unreachable key
// reads as an untouched vehicle and a re-entered position lands beside it
// instead of replacing it. Rebuilt from the values instead: DraftPosition
// names its own unit and position, so every entry is self-describing
// whatever it is filed under, and Object.values' insertion order makes the
// newer write win a collision.
function byCell(positions: Record<string, DraftPosition>): Record<string, DraftPosition> {
  const out: Record<string, DraftPosition> = {};
  for (const p of Object.values(positions)) out[cellKey(p.vehicleId, p.positionId)] = withDamage(p);
  return out;
}

// A position written before TYRE-448 has no type and no flag; its old
// damageFlag had no type behind it, so it reads as no damage (Lead's call 13).
function withDamage(p: DraftPosition): DraftPosition {
  const damageType = p.damageType ?? null;
  return { ...p, damageType, damageFlag: damageType !== null, tyreDiffers: p.tyreDiffers ?? false };
}

// One JSON blob under no schema: a draft written before a field existed
// comes back without it, and a callback that filters/some's a missing
// absentSpares throws. The one durable in-progress draft (ADR-0009) must
// never be blocked by that.
function normalise(draft: Draft): Draft {
  return {
    ...draft,
    fleetNumber: draft.fleetNumber ?? null,
    positions: byCell(draft.positions),
    absentSpares: draft.absentSpares ?? [],
    driverSubject: draft.driverSubject ?? null,
    legacy: draft.legacy ?? false,
    units: draft.units ?? null,
  };
}

export async function loadDraft(): Promise<Draft | undefined> {
  const row = await db.drafts.get(DRAFT_KEY);
  if (!row) return undefined;
  return normalise(row.draft);
}

export async function startDraft(init: {
  driverSubject: string;
  vehicleId: string;
  taskId: string | null;
  startedAt: string;
  fleetNumber?: string | null;
  combinationId?: string | null;
  observedMemberVehicleIds?: string[];
}): Promise<Draft> {
  if (init.driverSubject === "") throw new Error("No driver is signed in on this phone.");
  const existing = await loadDraft();
  if (existing) {
    // FR-OFF-014: never silently discard. The caller decides: finish it,
    // queue it, or explicitly abandon it, because only a person can.
    throw new Error("An inspection is already in progress on this device.");
  }
  const draft: Draft = {
    // Generated at start, not at send: FR-OFF-011 keys idempotency on it, so
    // a value that changed per attempt would turn every retry into a new
    // inspection.
    clientUuid: crypto.randomUUID(),
    vehicleId: init.vehicleId,
    fleetNumber: init.fleetNumber ?? null,
    combinationId: init.combinationId ?? null,
    observedMemberVehicleIds: init.observedMemberVehicleIds ?? [],
    taskId: init.taskId,
    startedAt: init.startedAt,
    odometerKm: null,
    comment: null,
    defectReport: null,
    positions: {},
    warnings: [],
    absentSpares: [],
    driverSubject: init.driverSubject,
    legacy: false,
    units: null,
  };
  await db.drafts.put({ key: DRAFT_KEY, draft });
  return draft;
}

// Two windows on one phone share the one draft, so the inspection a screen
// shows can be sent or discarded, and another started, in the other window.
// Every write names its inspection and is refused with this when another one,
// or none, is stored (FR-OFF-014, TYRE-543).
export class InspectionEnded extends Error {
  constructor() {
    super("This inspection is no longer open on this phone.");
    this.name = "InspectionEnded";
  }
}

async function mutate(clientUuid: string, fn: (draft: Draft) => Draft): Promise<void> {
  await db.transaction("rw", db.drafts, async () => {
    const row = await db.drafts.get(DRAFT_KEY);
    if (row?.draft.clientUuid !== clientUuid) throw new InspectionEnded();
    await db.drafts.put({ key: DRAFT_KEY, draft: fn(normalise(row.draft)) });
  });
}

// TYRE-155: a reading reverses withSpareAbsent's mark (canonical rationale
// there), and only a reading: a damage type, the tyre toggle or a tap on a
// box holds none, and dropping the mark for one would send neither the
// reading nor the observation (CR-4).
export function holdsReading(position: DraftPosition): boolean {
  return position.treads.some((t) => t !== null) || position.pressureKpa !== null;
}

// The marks left once this position is saved.
function absentAfterSave(
  absentSpares: Draft["absentSpares"],
  position: DraftPosition,
): Draft["absentSpares"] {
  if (!holdsReading(position)) return absentSpares;
  return absentSpares.filter(
    (s) => !(s.vehicleId === position.vehicleId && s.positionId === position.positionId),
  );
}

export function withPosition(draft: Draft, position: DraftPosition): Draft {
  return {
    ...draft,
    positions: {
      ...draft.positions,
      [cellKey(position.vehicleId, position.positionId)]: position,
    },
    absentSpares: absentAfterSave(draft.absentSpares, position),
  };
}

// One cell as the screen shows it. Saved whole, so the store and the screen
// agree on it whichever of its changes failed to save (TYRE-543).
export interface Cell {
  vehicleId: string;
  positionId: string;
  position: DraftPosition | null;
  absent: boolean;
  // This screen showed the "No spare" mark and the change took it away. A
  // screen that never showed the mark must not remove it (CR-4).
  takenBack: boolean;
  // When this change was made, and the last one this screen had seen then.
  at: number;
  seen: number;
}

function isAbsent(draft: Draft, vehicleId: string, positionId: string): boolean {
  return draft.absentSpares.some((s) => s.vehicleId === vehicleId && s.positionId === positionId);
}

export function cellOf(before: Draft, after: Draft, vehicleId: string, positionId: string): Cell {
  const key = cellKey(vehicleId, positionId);
  const seen = changedAt(before, key);
  const absent = isAbsent(after, vehicleId, positionId);
  return {
    vehicleId,
    positionId,
    position: key in after.positions ? after.positions[key] : null,
    absent,
    takenBack: !absent && isAbsent(before, vehicleId, positionId),
    // Later than what it follows, even if the phone's clock was set back.
    at: Math.max(Date.now(), seen + 1),
    seen,
  };
}

function changedAt(draft: Draft, key: string): number {
  return draft.changedAt?.[key] ?? 0;
}

function withoutPosition(positions: Draft["positions"], key: string): Draft["positions"] {
  return Object.fromEntries(Object.entries(positions).filter(([k]) => k !== key));
}

export function withCell(draft: Draft, cell: Cell): Draft {
  const { vehicleId, positionId, position, absent, takenBack, at, seen } = cell;
  const key = cellKey(vehicleId, positionId);
  let next = draft;
  if (absent) next = withSpareAbsent(draft, vehicleId, positionId);
  else if (takenBack || (position !== null && holdsReading(position))) {
    next = withoutSpareAbsent(draft, vehicleId, positionId);
  }
  let positions = next.positions;
  if (position !== null) positions = { ...positions, [key]: position };
  // "Spare is here" empties the cell, but not of a reading another window has
  // saved there since.
  else if (changedAt(draft, key) <= seen) positions = withoutPosition(positions, key);
  return { ...next, positions, changedAt: { ...draft.changedAt, [key]: at } };
}

export async function saveCell(clientUuid: string, cell: Cell): Promise<void> {
  await mutate(clientUuid, (draft) => withCell(draft, cell));
}

// What Submit saves again: the review's two boxes, and each cell whose own
// save has not landed.
export interface ScreenWork {
  clientUuid: string;
  comment: string | null;
  defectReport: string | null;
  unsaved: Cell[];
}

// Laid over the stored draft, never in place of it: a second window may have
// saved cells to the same inspection that this screen has not seen. On one
// cell the later change stands (TYRE-543).
export async function saveScreen(work: ScreenWork): Promise<void> {
  const { clientUuid, comment, defectReport, unsaved } = work;
  await mutate(clientUuid, (draft) =>
    unsaved
      .filter((c) => c.at >= changedAt(draft, cellKey(c.vehicleId, c.positionId)))
      .reduce(withCell, { ...draft, comment, defectReport }),
  );
}

export async function saveHeader(
  clientUuid: string,
  patch: {
    odometerKm?: number | null;
    comment?: string | null;
    defectReport?: string | null;
    combinationId?: string | null;
    observedMemberVehicleIds?: string[];
    warnings?: RecordedWarning[];
  },
): Promise<void> {
  await mutate(clientUuid, (draft) => ({ ...draft, ...patch }));
}

export async function saveUnits(clientUuid: string, units: DraftUnit[]): Promise<void> {
  await mutate(clientUuid, (draft) => ({ ...draft, units }));
}

// TYRE-323 (U147 B7): "Carry on for this task" files the readings already
// taken against the task the driver opened. Only the driver's tap calls it
// (FR-OFF-014).
export async function repointTask(clientUuid: string, taskId: string): Promise<void> {
  await mutate(clientUuid, (draft) => ({ ...draft, taskId }));
}

// The capture address a held draft reopens at, its task in the query so the
// gate lets it straight in (TYRE-319).
export function draftPath(d: { vehicleId: string; taskId: string | null }): string {
  const path = `/capture/${d.vehicleId}`;
  return d.taskId === null ? path : `${path}?taskId=${encodeURIComponent(d.taskId)}`;
}

// TYRE-155/FR-INS-066: one tap on the spare sheet, recorded as an
// observation. Idempotent on the mark: a stale double-tap must not double
// the row app.submit_inspection would otherwise reject as a repeat reading
// (000041, TY005 in reverse).
export function withSpareAbsent(draft: Draft, vehicleId: string, positionId: string): Draft {
  const cell = cellKey(vehicleId, positionId);
  return {
    ...draft,
    // TY005/000041: a reading and an absent_spares entry on the same cell
    // is refused outright, and the outbox treats that 422 as permanent.
    // Discarded together with the mark so the combination is unreachable,
    // not merely filtered downstream.
    positions: withoutPosition(draft.positions, cell),
    absentSpares: isAbsent(draft, vehicleId, positionId)
      ? draft.absentSpares
      : [...draft.absentSpares, { vehicleId, positionId }],
  };
}

// TYRE-155: taking the mark back does not restore the discarded reading.
export function withoutSpareAbsent(draft: Draft, vehicleId: string, positionId: string): Draft {
  return {
    ...draft,
    absentSpares: draft.absentSpares.filter(
      (s) => !(s.vehicleId === vehicleId && s.positionId === positionId),
    ),
  };
}

export async function clearDraft(): Promise<void> {
  await db.drafts.delete(DRAFT_KEY);
}
