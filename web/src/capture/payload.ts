import type { CellKey, Draft, RecordedWarning } from "./draft";
import { cellKey } from "./draft";
import { treadsRead } from "./warnings";

interface SubmitWarning {
  code: string;
  entered_value: string | null;
  response: string | null;
}

interface SubmitReading {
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
  duration_seconds: number | null;
  completeness_pct: number;
  comment: string | null;
  defect_report: string | null;
  device_id: string;
  app_version: string;
  readings: SubmitReading[];
  warnings: SubmitWarning[];
  absent_spares: { vehicle_id: string; position_id: string }[];
}

export interface SubmitMeta {
  submittedAt: string;
  granularityMm: number;
  deviceId: string;
  appVersion: string;
  rigCells: readonly CellKey[];
}

const DEVICE_KEY = "tyre.device-id";

export function deviceId(): string {
  try {
    const held = window.localStorage.getItem(DEVICE_KEY);
    if (held) return held;
    const fresh = crypto.randomUUID();
    window.localStorage.setItem(DEVICE_KEY, fresh);
    return fresh;
  } catch {
    return "unknown";
  }
}

export const appVersion = __APP_VERSION__;

const wire = (w: RecordedWarning): SubmitWarning => ({
  code: w.code,
  entered_value: w.enteredValue,
  response: w.response,
});

function elapsedSecondsOrNull(startedAt: string, submittedAt: string): number | null {
  const elapsed = Math.round(
    (new Date(submittedAt).getTime() - new Date(startedAt).getTime()) / 1000,
  );
  return elapsed < 0 ? null : elapsed;
}

export function capturedCells(draft: Draft): Set<CellKey> {
  return new Set(
    Object.values(draft.positions)
      .filter((p) => treadsRead(p.treads))
      .map((p) => cellKey(p.vehicleId, p.positionId)),
  );
}

export function absentCells(draft: Draft): Set<CellKey> {
  return new Set(draft.absentSpares.map((s) => cellKey(s.vehicleId, s.positionId)));
}

export function completeness(
  cells: readonly CellKey[],
  captured: ReadonlySet<CellKey>,
  absent: ReadonlySet<CellKey>,
): { done: number; expected: number } {
  const expected = cells.filter((c) => !absent.has(c));
  return { done: expected.filter((c) => captured.has(c)).length, expected: expected.length };
}

export function halfEnteredCell(draft: Draft): CellKey | null {
  const p = Object.values(draft.positions).find(
    (x) => x.treads.some((t) => t !== null) && !treadsRead(x.treads),
  );
  return p ? cellKey(p.vehicleId, p.positionId) : null;
}

export function toSubmitPayload(draft: Draft, meta: SubmitMeta): SubmitPayload {
  const captured = Object.values(draft.positions).filter((p) => treadsRead(p.treads));

  const readings: SubmitReading[] = captured
    .sort(
      (a, b) =>
        a.positionId.localeCompare(b.positionId, undefined, { numeric: true }) ||
        a.vehicleId.localeCompare(b.vehicleId),
    )
    .map((p) => ({
      vehicle_id: p.vehicleId,
      position_id: p.positionId,
      tyre_id: p.tyreId,
      pressure_kpa: p.pressureKpa,
      pressure_temperature: p.pressureTemperature,
      damage_flag: p.damageType !== null,
      damage_type: p.damageType,
      note: p.damageType !== null ? p.note : null,
      tyre_differs: p.tyreDiffers,
      treads: p.treads.filter((t): t is number => t !== null),
      granularity_mm: meta.granularityMm,
      seconds: p.seconds,
      warnings: p.warnings.map(wire),
    }));

  const { done, expected } = completeness(meta.rigCells, capturedCells(draft), absentCells(draft));

  return {
    client_uuid: draft.clientUuid,
    vehicle_id: draft.vehicleId,
    combination_id: draft.combinationId,
    observed_member_vehicle_ids: draft.observedMemberVehicleIds,
    task_id: draft.taskId,
    started_at: draft.startedAt,
    submitted_at: meta.submittedAt,
    odometer_km: draft.odometerKm,
    duration_seconds: elapsedSecondsOrNull(draft.startedAt, meta.submittedAt),
    completeness_pct: expected === 0 ? 0 : Math.round((done / expected) * 100),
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
