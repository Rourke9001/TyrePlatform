import { apiGet, apiPatch, apiPost } from "./client";

// Wire shapes of the unit and fitment surface (api/internal/httpapi/units.go,
// fitments.go, TYRE-92/93/94). Every nullable Go field is mirrored as
// `T | null`, never coerced to a default: registration and the rest are
// nullable columns (units.go's own comment), and a client that treated an
// absent value as "" would be inventing a fact the register never recorded.

// openFitmentJSON: a position's current occupant, no money field to gate
// (units.go's own comment on why there is no canSeeMoney branch here).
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
  // READING or AUDIT (U29), null exactly when lastTreadMm is.
  lastTreadSource: string | null;
  // FR-TYR-017: days since the measurement behind lastTreadMm, in the
  // tenant's calendar; null exactly when lastTreadMm is.
  lastTreadAgeDays: number | null;
  // The width-wise set behind a READING last tread, null for any other
  // source (FR-RPT-015, CR-011).
  lastReading: LastReading | null;
}

// lastReadingJSON: the same set an inspection's reading carries, so
// readingCells draws both.
export interface LastReading {
  inspectionId: string;
  readingId: string;
  treadsMm: number[];
  treadAnatomy: string[];
  orientationKnown: boolean | null;
  governingIndex: number | null;
}

// unitPositionJSON: side and slot are null for a spare, mirroring
// app.position's spare_has_no_geometry constraint (000001).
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

// unitJSON: the GET /api/vehicles/{id} body, and the unit PATCH's response
// (D6). One shape for both, so a screen that just edited a unit holds the
// same read it would get from re-fetching it.
export interface Unit {
  id: string;
  fleetNumber: string;
  registration: string | null;
  description: string | null;
  bodyType: string | null;
  unitDescriptor: string | null;
  unitKind: string | null;
  status: string;
  configurationId: string;
  configurationName: string;
  homeDepotId: string | null;
  operatingGroupId: string | null;
  // The held group's name, active or not, so a retired group still shows
  // (TYRE-109 D2).
  operatingGroupName: string | null;
  // Tyres fitted against positions expected, null for a unit the server does
  // not count (FR-TYR-034, U277).
  tyresFitted: number | null;
  positionsExpected: number | null;
  tags: string[];
  hasHistory: boolean;
  removalReasons: string[];
  // Each reason's words, tenant configuration ({} when none, FR-FIT-008).
  removalReasonLabels: Record<string, string>;
  hasOdometer: boolean;
  // The latest odometer reading, null when the unit has none (FR-IMP-015).
  latestOdometer: UnitOdometerReading | null;
  positions: UnitPosition[];
}

// One reading of a unit's odometer history: a calendar day, never an
// instant (rule 6). Named apart from odometer.ts's parse result.
export interface UnitOdometerReading {
  readingDate: string;
  odometerKm: number;
  source: string;
}

// The confirm step's answer: the reading before the typed day, which for a
// back-dated day is not the latest, and the km a day since it. Both null
// when the unit has no earlier reading.
export interface OdometerCheck {
  previous: UnitOdometerReading | null;
  kmPerDay: number | null;
}

// fitmentHistoryJSON: one row of GET /api/vehicles/{id}/fitments. distanceKm
// is nil whenever distanceSource is UNAVAILABLE, CR-012's pairing, kept
// intact here rather than collapsed into a single optional number.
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
  // FR-TYR-017: days since the fit and since the removal, the instants the
  // treads on and off were measured, in the tenant's calendar.
  fittedAgeDays: number;
  removedAgeDays: number | null;
  removalReason: string | null;
  distanceKm: number | null;
  distanceSource: string;
  mountOrientation: string;
}

// fleetFitmentJSON: one row of GET /api/fitments?open=true, the Fitments
// screen. daysFitted arrives computed in the tenant's own civil calendar
// (rule 6). Never recomputed client-side from a browser clock.
export interface FleetFitment {
  fitmentId: string;
  vehicleId: string;
  fleetNumber: string;
  positionCode: string;
  tyreId: string;
  displayCode: string;
  fittedAt: string;
  daysFitted: number;
  // The position's place in its configuration (NFR-USE-012).
  sequence: number;
}

export interface Depot {
  id: string;
  name: string;
  type: string;
}

// fetchUnit is the manager-facing single-unit read (D6). Cross-tenant and
// missing ids are the same 404 by construction (RLS, ADR-0011); no narrowing
// happens here.
export function fetchUnit(id: string): Promise<Unit> {
  return apiGet<Unit>(`/api/vehicles/${id}`);
}

// fetchUnitFitments is FR-FIT's history read: every fitment the unit has
// ever carried, open and closed, most recent first, the server's own order.
export function fetchUnitFitments(id: string): Promise<FitmentHistoryRow[]> {
  return apiGet<FitmentHistoryRow[]>(`/api/vehicles/${id}/fitments`);
}

// fetchOpenFitments is the Fitments screen's fleet-wide read. open=true is
// always sent: listOpenFitments refuses any other value of the query
// parameter (units.go), so there is no unfiltered variant to expose here.
export function fetchOpenFitments(): Promise<FleetFitment[]> {
  return apiGet<FleetFitment[]>("/api/fitments?open=true");
}

// fetchDepots backs the dispatch and return forms' pickers, the dashboard's
// depot filter and the list pages' depot names. type is built only when
// given. An unrecognised value reaches the cast and comes back
// as invalid_submission (22P02; TYRE-128 decision 7), not narrowed a second
// time here.
export function fetchDepots(type?: string): Promise<Depot[]> {
  const qs = type ? `?type=${encodeURIComponent(type)}` : "";
  return apiGet<Depot[]>(`/api/depots${qs}`);
}

export interface OperatingGroup {
  id: string;
  name: string;
}

// fetchOperatingGroups backs the unit form's group picker: the tenant's
// active groups by name, [] when it has none (FR-VEH-040).
export function fetchOperatingGroups(): Promise<OperatingGroup[]> {
  return apiGet<OperatingGroup[]>("/api/operating-groups");
}

export interface NewFitment {
  tyreId: string;
  positionId: string;
  treadMm: string;
  mountOrientation: string;
  odometer?: number;
  occurredAt?: string;
  // The day it happened, YYYY-MM-DD, never sent with occurredAt; SQL places
  // it and asks an earlier day why (FR-FIT-016 as amended).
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

// fitTyre is FR-FIT-001's write. Occupancy, the retread and dual-mate
// warnings and every other rule about what may be fitted are app.fit_tyre's
// alone (fitments.go's own comment). This only carries the request and
// unwraps the result.
export function fitTyre(unitId: string, body: NewFitment): Promise<FitResult> {
  return apiPost<FitResult>(`/api/vehicles/${unitId}/fitments`, body);
}

export interface Removal {
  reason: string;
  treadMm: string;
  odometer?: number;
  occurredAt?: string;
  occurredOn?: string;
  backdateReason?: string;
}

// removeFitment is FR-FIT-007's write, answering 204: a removal produces no
// projection a caller cannot already read from the unit it closed. Which
// reasons are valid is tenant configuration (rule 5, FR-FIT-008), forwarded
// verbatim by app.remove_tyre rather than checked here.
export function removeFitment(fitmentId: string, body: Removal): Promise<void> {
  return apiPost<void>(`/api/fitments/${fitmentId}/remove`, body);
}

// Omitted, never sent as null. fitments.go's rotateRequest.payload comment
// says why (U15, U17).
export interface RotationMove {
  tyreId: string;
  toVehicleId?: string;
  toPositionId: string;
  treadMm: string;
}

// odometer and odometers are alternatives, never both, refused as a
// wire-shape contradiction, fitments.go's odometerPayload. A reading belongs
// to one unit (FR-FIT-002), so a rotation across a rig keys them by unit id
// and one inside a single unit keeps the scalar. Keys exactly as the API
// returned them. fitments.go's odometerPayload says why.
export interface Rotation {
  moves: RotationMove[];
  odometer?: number;
  odometers?: Record<string, number>;
  occurredAt?: string;
  occurredOn?: string;
  backdateReason?: string;
}

export interface RotationMoveResult {
  tyreId: string;
  fitmentId: string;
}

export interface RotationResult {
  moves: RotationMoveResult[];
}

// rotateTyres is FR-FIT-010's write: one set of moves across the units of one
// open rig, applied whole or not at all. The atomicity, and which units share
// a rig at the moment of the write (U16), are app.rotate_tyres' own
// (fitments.go's own comment), not re-implemented here. The path names the
// unit the request is addressed to, which is what an unqualified move and a
// lone odometer both belong to.
export function rotateTyres(unitId: string, body: Rotation): Promise<RotationResult> {
  return apiPost<RotationResult>(`/api/vehicles/${unitId}/rotations`, body);
}

export interface UnitPatch {
  fleetNumber?: string;
  registration?: string;
  description?: string;
  bodyType?: string;
  unitDescriptor?: string;
  homeDepotId?: string;
  operatingGroupId?: string;
  tags?: string[];
}

// patchUnit is FR-VEH-041's descriptive edit (D5): a key the caller omits
// leaves that column untouched server-side, which is what lets a form send
// only what someone actually changed rather than the whole unit back. "" means
// three different things by field: clear, no-op or refusal, all of it
// decided in patchUnitRequest's validate() (units.go), none re-implemented
// here.
export function patchUnit(id: string, body: UnitPatch): Promise<Unit> {
  return apiPatch<Unit>(`/api/vehicles/${id}`, body);
}

// setUnitStatus is FR-VEH-005/006's write, answering 204. Status is
// deliberately not one of UnitPatch's fields. Which transitions are legal is
// app.set_vehicle_status's rule, not this client's (units.go's own comment):
// DISPOSED is terminal, and a disposal needs an empty unit and a stated
// reason.
// FR-IMP-015's check and write. Which readings are accepted is
// app.check_odometer_reading's rule; a refusal is TY037 with its sentence.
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

export function setUnitStatus(
  id: string,
  body: { status: string; reason?: string },
): Promise<void> {
  return apiPost<void>(`/api/vehicles/${id}/status`, body);
}
