import type { ExceptionRow } from "../../api/dashboard";
import type { InspectionReading, UnitCondition } from "../../api/inspections";
import type { Unit } from "../../api/units";
import type { Condition } from "../../ui/condition";

export function severityCondition(severity: string): Condition | null {
  if (severity === "CRITICAL") return "limit";
  if (severity === "WARNING") return "near";
  return null;
}

export type PositionWhy = "absent" | "empty" | "never" | "not-read" | "other-tyre" | "read";

export interface PositionState {
  condition: Condition | null;
  why: PositionWhy;
  reading: InspectionReading | null;
  exceptions: ExceptionRow[];
}

function rowsAt(unit: Unit, code: string, rows: ExceptionRow[]): ExceptionRow[] {
  const holds = (r: ExceptionRow) =>
    r.tyreId === null ||
    unit.positions.some((p) => p.code === r.positionCode && p.fitment?.tyreId === r.tyreId);
  return rows.filter(
    (r) =>
      r.vehicleId === unit.id && (r.positionCode === code || r.positionCode2 === code) && holds(r),
  );
}

function judged(rows: ExceptionRow[]): Condition {
  const severities = rows.map((r) => severityCondition(r.severity));
  if (severities.includes("limit")) return "limit";
  if (severities.includes("near")) return "near";
  return "ok";
}

export function positionStates(unit: Unit, condition: UnitCondition): Map<string, PositionState> {
  const { latest, exceptions } = condition;
  const states = new Map<string, PositionState>();
  for (const position of unit.positions) {
    const rows = rowsAt(unit, position.code, exceptions);
    const state = (
      why: PositionWhy,
      c: Condition | null,
      reading: InspectionReading | null = null,
    ) => states.set(position.id, { condition: c, why, reading, exceptions: rows });
    if (latest?.absentSpares.some((a) => a.positionId === position.id)) {
      state("absent", "nospare");
      continue;
    }
    if (position.fitment === null) {
      state("empty", null);
      continue;
    }
    if (latest === null) {
      state("never", "unread");
      continue;
    }
    const reading = latest.readings.find((r) => r.positionId === position.id);
    if (reading === undefined) {
      state("not-read", "unread");
      continue;
    }
    if (reading.tyreId !== position.fitment.tyreId) {
      state("other-tyre", "unread");
      continue;
    }
    state("read", judged(rows), reading);
  }
  return states;
}

export function unitLevelExceptions(condition: UnitCondition): ExceptionRow[] {
  return condition.exceptions.filter((r) => r.positionCode === null);
}
