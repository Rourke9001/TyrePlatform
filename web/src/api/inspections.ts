import { apiGet, apiPost } from "./client";
import { fetchExceptions, type ExceptionRow } from "./dashboard";
import type { PhotoRef } from "./photos";

export interface UnitInspection {
  inspectionId: string;
  fleetNumber: string;
  state: string;
  latest: boolean;
  voidReason: string | null;
  voidedBy: string | null;
  voidedAt: string | null;
  startedAt: string;
  submittedAt: string;
  receivedAt: string;
  ageDays: number;
  driver: { id: string; displayName: string };
  addressedHere: boolean;
  addressedUnit: { fleetNumber: string; vehicleId: string | null };
  odometerKm: number | null;
  odometerOnRecord: boolean | null;
  comment: string | null;
  defectReport: string | null;
  positionsRead: number;
  warningCount: number;
}

export interface UnitInspectionPage {
  inspections: UnitInspection[];
  nextAfter: string | null;
  latestInspectionId: string | null;
}

export interface InspectionUnit {
  fleetNumber: string;
  vehicleId: string | null;
  inScope: boolean;
  addressed: boolean;
}

export interface InspectionReading {
  readingId: string;
  positionId: string;
  positionCode: string;
  sequence: number;
  axleNumber: number | null;
  axleClass: string;
  side: string | null;
  slot: string | null;
  isSpare: boolean;
  tyreId: string | null;
  displayCode: string | null;
  governingTreadMm: number | null;
  treadsMm: number[];
  treadAnatomy: string[];
  orientationKnown: boolean | null;
  governingIndex: number | null;
  pressureKpa: number | null;
  pressureBasis: string;
  targetKpa: number | null;
  damageFlag: boolean;
  damageType: string | null;
  wearPattern: string | null;
  note: string | null;
  photos?: PhotoRef[];
  photoAsked?: boolean;
}

export interface AbsentSpare {
  positionId: string;
  positionCode: string;
}

export interface InspectionWarning {
  code: string;
  source: string;
  enteredValue: string | null;
  response: string | null;
  raisedAt: string;
  positionCode: string | null;
}

export interface InspectionDetail {
  inspection: UnitInspection;
  units: InspectionUnit[];
  readings: InspectionReading[];
  absentSpares: AbsentSpare[];
  warnings: InspectionWarning[];
}

export interface UnitCondition {
  latest: InspectionDetail | null;
  exceptions: ExceptionRow[];
}

export function fetchUnitInspections(
  unitId: string,
  after?: string | null,
): Promise<UnitInspectionPage> {
  const query = after ? `?after=${encodeURIComponent(after)}` : "";
  return apiGet<UnitInspectionPage>(`/api/vehicles/${unitId}/inspections${query}`);
}

export function fetchUnitInspection(
  unitId: string,
  inspectionId: string,
): Promise<InspectionDetail> {
  return apiGet<InspectionDetail>(`/api/vehicles/${unitId}/inspections/${inspectionId}`);
}

async function readPair(unitId: string) {
  const [page, body] = await Promise.all([
    fetchUnitInspections(unitId),
    fetchExceptions({ vehicle: unitId }),
  ]);
  const known = new Set(page.inspections.map((i) => i.inspectionId));
  if (page.latestInspectionId !== null) known.add(page.latestInspectionId);
  return { latestId: page.latestInspectionId, known, exceptions: body.exceptions };
}

export async function fetchUnitCondition(unitId: string): Promise<UnitCondition> {
  let pair = await readPair(unitId);
  if (pair.exceptions.some((row) => !pair.known.has(row.inspectionId))) {
    pair = await readPair(unitId);
  }
  const latest = pair.latestId === null ? null : await fetchUnitInspection(unitId, pair.latestId);
  return { latest, exceptions: pair.exceptions };
}

export function voidInspection(inspectionId: string, reason: string): Promise<void> {
  return apiPost<void>(`/api/inspections/${inspectionId}/void`, { reason });
}
