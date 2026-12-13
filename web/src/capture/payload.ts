import type { Draft, DraftPosition, RecordedWarning } from "./draft";
import { cellKey } from "./draft";
import { treadsRead } from "./warnings";

// Wire shape of POST /api/inspections. snake_case because the body reaches
// app.submit_inspection(jsonb) and is read with SQL-style keys, deliberately
// unlike the camelCase GET response, which Go struct tags shape.
export interface SubmitWarning {
  code: string;
  entered_value: string | null;
  response: string | null;
}

export interface SubmitReading {
  vehicle_id: string;
  position_id: string;
  tyre_id: string | null;
  pressure_kpa: number | null;
  pressure_temperature: string;
  damage_flag: boolean;
  damage_type: string | null;
  note: string | null;
  tyre_differs: boolean;
  treads: number[];
  granularity_mm: number;
  seconds: number;
  warnings: SubmitWarning[];
}

export interface SubmitPayload {
  client_uuid: string;
  vehicle_id: string;
  combination_id: string | null;
  observed_member_vehicle_ids: string[];
  task_id: string | null;
  started_at: string;
  submitted_at: string;
  odometer_km: number | null;
  // app.inspection.duration_seconds CHECK (duration_seconds >= 0)
  // (db/migrations/000001_init.up.sql). Negative is not clamped, it is
  // omitted. See durationSeconds() below.
  duration_seconds: number | null;
  // app.inspection.completeness_pct defaults to 100, so a submit without
  // this is stored complete, and FR-INS-047's coverage figure counts it as
  // one (NFR-PRO-003).
  completeness_pct: number;
  comment: string | null;
  defect_report: string | null;
  device_id: string;
  app_version: string;
  readings: SubmitReading[];
  warnings: SubmitWarning[];
  // FR-INS-066/000041: spares the driver said the unit does not carry,
  // recorded as an observation, not left as a silent gap
  // (app.inspection_absent_spare).
  absent_spares: { vehicle_id: string; position_id: string }[];
}

export interface SubmitMeta {
  submittedAt: string;
  granularityMm: number;
  deviceId: string;
  appVersion: string;
  // Every position across every member unit, from the capture contexts:
  // the denominator the draft itself does not know.
  totalPositions: number;
}

// NFR-OBS-004 records per-device submit success, so this id must be stable
// across sessions (localStorage), which is NOT FR-OFF-002: a random opaque
// string identifies nobody (NFR-PRV-002).
const DEVICE_KEY = "tyre.device-id";

export function deviceId(): string {
  try {
    const held = window.localStorage.getItem(DEVICE_KEY);
    if (held) return held;
    const fresh = crypto.randomUUID();
    window.localStorage.setItem(DEVICE_KEY, fresh);
    return fresh;
  } catch {
    // Private mode: an unattributable submit beats a failed one.
    return "unknown";
  }
}

// Vite replaces this at build time (vite.config.ts's `define`), stamped from
// package.json so a deployed bundle traces back to a release (NFR-OBS-004).
export const appVersion = __APP_VERSION__;

const wire = (w: RecordedWarning): SubmitWarning => ({
  code: w.code,
  entered_value: w.enteredValue,
  response: w.response,
});

// A phone clock stepping backwards mid-inspection fails duration's CHECK
// and comes back 422 permanent. Null rather than clamped to zero: zero is
// a claim (ADR-0010). This is elapsed wall clock, not the acceptance
// figure: a draft survives a phone call or lunch break by design
// (ADR-0009), and NFR-USE-001's median (NFR-OBS-007) comes from the sum of
// per-reading seconds instead (000041, TYRE-150).
function durationSeconds(startedAt: string, submittedAt: string): number | null {
  const elapsed = Math.round(
    (new Date(submittedAt).getTime() - new Date(startedAt).getTime()) / 1000,
  );
  return elapsed < 0 ? null : elapsed;
}

// FR-OFF-005 writes on the first digit, so an abandoned position's tread
// array fails the count check (TY005 -> 422 permanent) and completeness
// reports the shortfall. Pressure is deliberately not required (000023
// accepts NULL, BR-RPT-001). The draft-shaped adapter over treadsRead
// (warnings.ts), which the capture screens also use for FR-INS-065's
// progress count, is never re-implemented here.
function isCaptured(position: DraftPosition): boolean {
  return treadsRead(position.treads);
}

// The positions a submit would actually carry. By cell, not position id: on
// a rig the same position id occurs once per member unit of the same
// configuration, and bare ids would report two units as one (BR-VEH-003,
// draft.cellKey).
export function capturedCells(draft: Draft): Set<string> {
  return new Set(
    Object.values(draft.positions)
      .filter(isCaptured)
      .map((p) => cellKey(p.vehicleId, p.positionId)),
  );
}

// The cells the driver marked as carrying no spare, keyed like capturedCells
// so the flow can treat them as settled without counting them as read.
export function absentCells(draft: Draft): Set<string> {
  return new Set(draft.absentSpares.map((s) => cellKey(s.vehicleId, s.positionId)));
}

// TYRE-148: the resume target is the half-entered position (some but not
// all treads). Pressure does not count (optional by design). Two
// half-entered positions can coexist; find() returns the first inserted, a
// reasonable default for where the walk broke off.
export function halfEnteredCell(draft: Draft): string | null {
  const p = Object.values(draft.positions).find(
    (x) => x.treads.some((t) => t !== null) && !treadsRead(x.treads),
  );
  return p ? cellKey(p.vehicleId, p.positionId) : null;
}

export function toSubmitPayload(draft: Draft, meta: SubmitMeta): SubmitPayload {
  const captured = Object.values(draft.positions).filter(isCaptured);

  const readings: SubmitReading[] = captured
    // Object key order is the walk order, an implementation detail the
    // payload must not vary with; the unit breaks the tie since two member
    // units share position ids and a bare comparison returns 0 for them.
    .sort(
      (a, b) =>
        a.positionId.localeCompare(b.positionId, undefined, { numeric: true }) ||
        a.vehicleId.localeCompare(b.vehicleId),
    )
    .map((p) => ({
      // FR-INS-061/BR-VEH-003: the unit that owns the position, and its own
      // position id. The driver's 1..26 is computed for the diagram and
      // never leaves the display layer.
      vehicle_id: p.vehicleId,
      position_id: p.positionId,
      // FR-INS-026/027 with FR-OFF-016: what the driver physically saw. The
      // server accepts it and records a discrepancy rather than refusing.
      tyre_id: p.tyreId,
      pressure_kpa: p.pressureKpa,
      pressure_temperature: p.pressureTemperature,
      // FR-INS-024 as revised by E-57: the server stores the type as sent.
      // A note left from a removed type is not sent (spec D3).
      damage_flag: p.damageType !== null,
      damage_type: p.damageType,
      note: p.damageType !== null ? p.note : null,
      // FR-INS-027 as revised by E-59: the server records it beside the
      // reading (000076).
      tyre_differs: p.tyreDiffers,
      // FR-INS-029a: entry order, never sorted or reversed. The server maps
      // ordinal to OUTER/CENTRE/INNER by side; no governing value is sent
      // (CR-011/DR-017), the trigger derives it.
      treads: p.treads.filter((t): t is number => t !== null),
      granularity_mm: meta.granularityMm,
      seconds: p.seconds,
      warnings: p.warnings.map(wire),
    }));

  return {
    client_uuid: draft.clientUuid,
    vehicle_id: draft.vehicleId,
    combination_id: draft.combinationId,
    // FR-INS-063: the driver cannot untick their own unit
    // (CaptureStart.tsx), so a list without it is a staging build's draft,
    // and the walk covers it (TYRE-501 #289 M1). An empty list is no
    // observation, which the server does not reconcile.
    observed_member_vehicle_ids:
      draft.observedMemberVehicleIds.length === 0 ||
      draft.observedMemberVehicleIds.includes(draft.vehicleId)
        ? draft.observedMemberVehicleIds
        : [draft.vehicleId, ...draft.observedMemberVehicleIds],
    task_id: draft.taskId,
    started_at: draft.startedAt,
    submitted_at: meta.submittedAt,
    odometer_km: draft.odometerKm,
    duration_seconds: durationSeconds(draft.startedAt, meta.submittedAt),
    // Clamped, not trusted: a draft survives a restart (FR-OFF-006), but
    // totalPositions comes from a context fetched after it, so a rig that
    // lost a member gives readings > totalPositions, and >100 fails the
    // CHECK as an unretryable 422.
    completeness_pct:
      meta.totalPositions <= 0
        ? 0
        : Math.min(100, Math.round((readings.length / meta.totalPositions) * 100)),
    comment: draft.comment,
    defect_report: draft.defectReport,
    device_id: meta.deviceId,
    app_version: meta.appVersion,
    readings,
    warnings: draft.warnings.map(wire),
    absent_spares: draft.absentSpares.map((s) => ({
      vehicle_id: s.vehicleId,
      position_id: s.positionId,
    })),
  };
}
