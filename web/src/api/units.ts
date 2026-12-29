import { ApiError, apiGet, apiPatch, apiPost } from "./client";
import type { UnitKind } from "./vehicles";

export interface OpenFitment {
  fitmentId: string;
  tyreId: string;
  displayCode: string;
  fittedAt: string;
  fittedOdometer: number | null;
  fittedTreadMm: string | null;
  mountOrientation: string;
  tyreStatus: string;
  retreadCount: number;
  sizeName: string | null;
  lastTreadMm: string | null;
  lastTreadSource: string | null;
  lastTreadAgeDays: number | null;
  lastReading: LastReading | null;
}

export interface ReadingFinding {
  ruleCode: string;
  ruleName: string;
  severity: string;
  measureMm: number | null;
  measurePct: number | null;
  closedByHand: boolean;
}

export interface LastReading {
  inspectionId: string;
  readingId: string;
  // Optional because an older API does not send them.
  submittedAt?: string;
  severity?: string | null;
  findings?: ReadingFinding[];
  treadsMm: number[];
  treadAnatomy: string[];
  orientationKnown: boolean | null;
  governingIndex: number | null;
}

export interface UnitPosition {
  id: string;
  code: string;
  sequence: number;
  axleNumber: number | null;
  axleClass: string;
  side: string | null;
  slot: string | null;
  isSpare: boolean;
  fitment: OpenFitment | null;
}

export interface Unit {
  id: string;
  fleetNumber: string;
  registration: string | null;
  description: string | null;
  bodyType: string | null;
  unitDescriptor: string | null;
  unitKind: UnitKind;
  status: string;
  configurationId: string;
  configurationName: string;
  homeDepotId: string | null;
  homeDepotName: string | null;
  operatingGroupId: string | null;
  operatingGroupName: string | null;
  tyresFitted: number | null;
  positionsExpected: number | null;
  tags: string[];
  hasHistory: boolean;
  removalReasons: string[];
  removalReasonLabels: Record<string, string>;
  hasOdometer: boolean;
  latestOdometer: UnitOdometerReading | null;
  positions: UnitPosition[];
}

export interface UnitOdometerReading {
  readingDate: string;
  odometerKm: number;
  source: string;
}

export interface OdometerCheck {
  previous: UnitOdometerReading | null;
  kmPerDay: number | null;
}

export interface FitmentHistoryRow {
  fitmentId: string;
  tyreId: string;
  displayCode: string;
  positionCode: string;
  fittedAt: string;
  removedAt: string | null;
  fittedOdometer: number | null;
  removedOdometer: number | null;
  fittedTreadMm: string | null;
  removedTreadMm: string | null;
  fittedAgeDays: number;
  removedAgeDays: number | null;
  removalReason: string | null;
  distanceKm: number | null;
  distanceSource: string;
  mountOrientation: string;
}

export interface FleetFitment {
  fitmentId: string;
  vehicleId: string;
  fleetNumber: string;
  positionCode: string;
  tyreId: string;
  displayCode: string;
  fittedAt: string;
  daysFitted: number;
  sequence: number;
}

export type DepotType = "DEPOT" | "STORE" | "RETREADER" | "BREAKDOWN_SUPPLIER";

export interface Depot {
  id: string;
  name: string;
  type: DepotType;
}

export const isDepotOrStore = ({ type }: Depot) => type === "DEPOT" || type === "STORE";

export function fetchUnit(id: string): Promise<Unit> {
  return apiGet<Unit>(`/api/vehicles/${id}`);
}

export function fetchUnitFitments(id: string): Promise<FitmentHistoryRow[]> {
  return apiGet<FitmentHistoryRow[]>(`/api/vehicles/${id}/fitments`);
}

export function fetchOpenFitments(): Promise<FleetFitment[]> {
  return apiGet<FleetFitment[]>("/api/fitments?open=true");
}

export function fetchDepots(type?: DepotType): Promise<Depot[]> {
  const qs = type ? `?type=${type}` : "";
  return apiGet<Depot[]>(`/api/depots${qs}`);
}

export interface OperatingGroup {
  id: string;
  name: string;
}

export function fetchOperatingGroups(): Promise<OperatingGroup[]> {
  return apiGet<OperatingGroup[]>("/api/operating-groups");
}

export type MountOrientation = "MARK_OUTBOARD" | "MARK_INBOARD" | "UNKNOWN";

export interface NewFitment {
  tyreId: string;
  positionId: string;
  treadMm: string;
  mountOrientation: MountOrientation;
  odometer?: number;
  occurredOn?: string;
  reason?: string;
}

export interface FitWarning {
  code: string;
  message: string;
}

export interface FitResult {
  fitmentId: string;
  warnings: FitWarning[];
}

export function fitTyre(unitId: string, body: NewFitment): Promise<FitResult> {
  return apiPost<FitResult>(`/api/vehicles/${unitId}/fitments`, body);
}

export interface Removal {
  reason: string;
  treadMm: string;
  odometer?: number;
  occurredOn?: string;
  backdateReason?: string;
}

export function removeFitment(fitmentId: string, body: Removal): Promise<void> {
  return apiPost<void>(`/api/fitments/${fitmentId}/remove`, body);
}

export interface RotationMove {
  tyreId: string;
  toVehicleId?: string;
  toPositionId: string;
  treadMm: string;
}

type RotationOdometer =
  | { odometer?: number; odometers?: undefined }
  | { odometer?: undefined; odometers?: Record<string, number> };

export type Rotation = {
  moves: RotationMove[];
  occurredOn?: string;
  backdateReason?: string;
} & RotationOdometer;

interface RotationMoveResult {
  tyreId: string;
  fitmentId: string;
}

export interface RotationResult {
  moves: RotationMoveResult[];
}

export function rotateTyres(unitId: string, body: Rotation): Promise<RotationResult> {
  return apiPost<RotationResult>(`/api/vehicles/${unitId}/rotations`, body);
}

export interface UnitDetails {
  fleetNumber: string;
  registration: string;
  description: string;
  bodyType: string;
  unitDescriptor: string;
  homeDepotId: string;
  operatingGroupId: string;
  tags: string[];
}

export type UnitEdits = {
  [Field in keyof UnitDetails]?: { seen: UnitDetails[Field]; to: UnitDetails[Field] };
};

export function patchUnit(id: string, edits: UnitEdits): Promise<Unit> {
  const fields = Object.entries(edits);
  return apiPatch<Unit>(`/api/vehicles/${id}`, {
    ...Object.fromEntries(fields.map(([field, { to }]) => [field, to])),
    seen: Object.fromEntries(fields.map(([field, { seen }]) => [field, seen])),
  });
}

export interface UnitChanged {
  changed: (keyof UnitDetails)[];
  unit: Unit;
}

export function unitChanged(error: unknown): UnitChanged | null {
  return error instanceof ApiError && error.code === "unit_changed"
    ? (error.detail as UnitChanged)
    : null;
}

export function checkOdometerReading(
  unitId: string,
  body: { readingDate: string; odometerKm: number },
): Promise<OdometerCheck> {
  return apiPost<OdometerCheck>(`/api/vehicles/${unitId}/odometer-readings/check`, body);
}

export function recordOdometerReading(
  unitId: string,
  body: { readingDate: string; odometerKm: number },
): Promise<void> {
  return apiPost<void>(`/api/vehicles/${unitId}/odometer-readings`, body);
}

export type VehicleStatus =
  "ACTIVE" | "WORKSHOP" | "INACTIVE" | "DISPOSED" | "PARKED" | "OUT_OF_SERVICE";

export interface StatusChange {
  status: VehicleStatus;
  reason?: string;
}

export function setUnitStatus(id: string, body: StatusChange): Promise<void> {
  return apiPost<void>(`/api/vehicles/${id}/status`, body);
}
