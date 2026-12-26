import Dexie, { type EntityTable } from "dexie";

import type { RecordedCode } from "./warnings";

// A null response means the driver left without answering the warning.
export interface RecordedWarning {
  code: RecordedCode;
  enteredValue: string | null;
  response: "ACKNOWLEDGED" | "CONFIRMED" | null;
}

// Position ids belong to an axle configuration, so two identical trailers on one
// rig share them. Only the vehicle and position together name a wheel.
export type CellKey = string & { readonly __cell: true };

export function cellKey(vehicleId: string, positionId: string): CellKey {
  return `${vehicleId}:${positionId}` as CellKey;
}

export interface DraftPosition {
  positionId: string;
  vehicleId: string;
  tyreId: string | null;
  // In entry order, left to right seen from above. The server maps each place to
  // outer, centre or inner by the side of the vehicle.
  treads: (number | null)[];
  pressureKpa: number | null;
  pressureTemperature: "HOT" | "COLD" | "UNKNOWN";
  damageType: string | null;
  tyreDiffers: boolean;
  note: string | null;
  seconds: number;
  warnings: RecordedWarning[];
}

export interface Draft {
  clientUuid: string;
  vehicleId: string;
  fleetNumber: string | null;
  combinationId: string | null;
  observedMemberVehicleIds: string[];
  taskId: string | null;
  startedAt: string;
  odometerKm: number | null;
  comment: string | null;
  defectReport: string | null;
  positions: Record<CellKey, DraftPosition>;
  warnings: RecordedWarning[];
  absentSpares: { vehicleId: string; positionId: string }[];
  changedAt?: Record<CellKey, number>;
  driverSubject: string | null;
  // True only on a row stored before drafts recorded their driver. Any signed-in
  // driver may send it.
  legacy: boolean;
  units: DraftUnit[] | null;
}

export interface DraftUnit {
  vehicleId: string;
  fleetNumber: string;
  positions: number;
}

const ONLY_DRAFT_KEY = "current";

interface DraftRow {
  key: string;
  draft: Draft;
}

const database = new Dexie("tyre-capture") as Dexie & {
  drafts: EntityTable<DraftRow, "key">;
};
database.version(1).stores({ drafts: "key", outbox: "clientUuid, state" });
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

database.version(3).stores({
  drafts: "key",
  outbox: "clientUuid, state",
  photos:
    "clientUuid, inspectionClientUuid, [inspectionClientUuid+vehicleId+positionId], [state+addedAt], driverSubject, lastStatus",
});

type LaterMarks = "damageType" | "tyreDiffers";

type StoredPosition = Omit<DraftPosition, LaterMarks> &
  Partial<Pick<DraftPosition, LaterMarks>> & { damageFlag?: boolean };

type LaterFields = "fleetNumber" | "absentSpares" | "driverSubject" | "legacy" | "units";

type StoredDraft = Omit<Draft, LaterFields | "positions"> &
  Partial<Pick<Draft, LaterFields>> & { positions?: Record<string, StoredPosition> };

type StoredEntry = Partial<{
  fleetNumber: string | null;
  driverSubject: string | null;
  legacy: boolean;
  lastCode: string | null;
}>;

function listOr<T>(value: T[] | null | undefined): T[] {
  return Array.isArray(value) ? value : [];
}

function upgradedPosition(stored: StoredPosition): DraftPosition {
  const position = {
    ...stored,
    damageType: stored.damageType ?? null,
    tyreDiffers: stored.tyreDiffers ?? false,
  };
  delete position.damageFlag;
  return position;
}

function upgradedDraft(stored: StoredDraft): Draft {
  const observed = listOr(stored.observedMemberVehicleIds);
  return {
    ...stored,
    fleetNumber: stored.fleetNumber ?? null,
    observedMemberVehicleIds:
      observed.length === 0 || observed.includes(stored.vehicleId)
        ? observed
        : [stored.vehicleId, ...observed],
    positions: Object.fromEntries(
      Object.values(stored.positions ?? {}).map((p) => [
        cellKey(p.vehicleId, p.positionId),
        upgradedPosition(p),
      ]),
    ),
    absentSpares: listOr(stored.absentSpares),
    driverSubject: stored.driverSubject ?? null,
    legacy: stored.legacy ?? false,
    units: Array.isArray(stored.units) ? stored.units : null,
  };
}

database
  .version(4)
  .stores({})
  .upgrade(async (tx) => {
    await tx
      .table<{ draft: StoredDraft }, string>("drafts")
      .toCollection()
      .modify((row) => {
        row.draft = upgradedDraft(row.draft);
      });
    await tx
      .table<StoredEntry, string>("outbox")
      .toCollection()
      .modify((entry) => {
        entry.fleetNumber ??= null;
        entry.driverSubject ??= null;
        entry.legacy ??= false;
        entry.lastCode ??= null;
      });
  });

export const db = database;

export async function loadDraft(): Promise<Draft | undefined> {
  return (await db.drafts.get(ONLY_DRAFT_KEY))?.draft;
}

export async function startDraft(init: {
  driverSubject: string;
  vehicleId: string;
  taskId: string | null;
  startedAt: string;
  fleetNumber?: string | null;
  combinationId?: string | null;
  observedMemberVehicleIds?: string[];
  odometerKm?: number | null;
  warnings?: RecordedWarning[];
}): Promise<Draft> {
  if (init.driverSubject === "") throw new Error("No driver is signed in on this phone.");
  const existing = await loadDraft();
  if (existing) {
    throw new Error("An inspection is already in progress on this device.");
  }
  const draft: Draft = {
    clientUuid: crypto.randomUUID(),
    vehicleId: init.vehicleId,
    fleetNumber: init.fleetNumber ?? null,
    combinationId: init.combinationId ?? null,
    observedMemberVehicleIds: init.observedMemberVehicleIds ?? [],
    taskId: init.taskId,
    startedAt: init.startedAt,
    odometerKm: init.odometerKm ?? null,
    comment: null,
    defectReport: null,
    positions: {},
    warnings: init.warnings ?? [],
    absentSpares: [],
    driverSubject: init.driverSubject,
    legacy: false,
    units: null,
  };
  await db.drafts.put({ key: ONLY_DRAFT_KEY, draft });
  return draft;
}

export class InspectionEnded extends Error {
  constructor() {
    super("This inspection is no longer open on this phone.");
    this.name = "InspectionEnded";
  }
}

async function mutate(clientUuid: string, fn: (draft: Draft) => Draft): Promise<void> {
  await db.transaction("rw", db.drafts, async () => {
    const row = await db.drafts.get(ONLY_DRAFT_KEY);
    if (row?.draft.clientUuid !== clientUuid) throw new InspectionEnded();
    await db.drafts.put({ key: ONLY_DRAFT_KEY, draft: fn(row.draft) });
  });
}

export function holdsReading(position: DraftPosition): boolean {
  return position.treads.some((t) => t !== null) || position.pressureKpa !== null;
}

function absentSparesAfterSaving(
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
    absentSpares: absentSparesAfterSaving(draft.absentSpares, position),
  };
}

export interface Cell {
  vehicleId: string;
  positionId: string;
  position: DraftPosition | null;
  absent: boolean;
  takenBack: boolean;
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
    at: Math.max(Date.now(), seen + 1),
    seen,
  };
}

function changedAt(draft: Draft, key: CellKey): number {
  return draft.changedAt?.[key] ?? 0;
}

function withoutPosition(positions: Draft["positions"], key: CellKey): Draft["positions"] {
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
  else if (changedAt(draft, key) <= seen) positions = withoutPosition(positions, key);
  return { ...next, positions, changedAt: { ...draft.changedAt, [key]: at } };
}

export async function saveCell(clientUuid: string, cell: Cell): Promise<void> {
  await mutate(clientUuid, (draft) => withCell(draft, cell));
}

export interface ScreenWork {
  clientUuid: string;
  comment: string | null;
  defectReport: string | null;
  unsaved: Cell[];
}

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
    comment?: string | null;
    defectReport?: string | null;
  },
): Promise<void> {
  await mutate(clientUuid, (draft) => ({ ...draft, ...patch }));
}

export async function saveUnits(clientUuid: string, units: DraftUnit[]): Promise<void> {
  await mutate(clientUuid, (draft) => ({ ...draft, units }));
}

export async function repointTask(clientUuid: string, taskId: string): Promise<void> {
  await mutate(clientUuid, (draft) => ({ ...draft, taskId }));
}

export function resumeCapturePath(d: { vehicleId: string; taskId: string | null }): string {
  const path = `/capture/${d.vehicleId}`;
  return d.taskId === null ? path : `${path}?taskId=${encodeURIComponent(d.taskId)}`;
}

export function withSpareAbsent(draft: Draft, vehicleId: string, positionId: string): Draft {
  const cell = cellKey(vehicleId, positionId);
  return {
    ...draft,
    positions: withoutPosition(draft.positions, cell),
    absentSpares: isAbsent(draft, vehicleId, positionId)
      ? draft.absentSpares
      : [...draft.absentSpares, { vehicleId, positionId }],
  };
}

export function withoutSpareAbsent(draft: Draft, vehicleId: string, positionId: string): Draft {
  return {
    ...draft,
    absentSpares: draft.absentSpares.filter(
      (s) => !(s.vehicleId === vehicleId && s.positionId === positionId),
    ),
  };
}

export async function clearDraft(): Promise<void> {
  await db.drafts.delete(ONLY_DRAFT_KEY);
}
