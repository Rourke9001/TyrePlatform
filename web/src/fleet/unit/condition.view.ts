import type { ExceptionRow } from "../../api/dashboard";
import type { InspectionDetail, InspectionReading, UnitCondition } from "../../api/inspections";
import type { OpenFitment, Unit, UnitPosition } from "../../api/units";
import { formatMm } from "../../format/numbers";
import type { Condition } from "../../ui/condition";

export function severityCondition(severity: string): Condition | null {
  if (severity === "CRITICAL") return "limit";
  if (severity === "WARNING") return "near";
  return null;
}

type PositionWhy =
  "absent" | "empty" | "fitted-since" | "never" | "not-read" | "other-tyre" | "read";

export interface PositionState {
  condition: Condition | null;
  why: PositionWhy;
  note: string | null;
  reading: InspectionReading | null;
  exceptions: ExceptionRow[];
}

type FormatMoment = (moment: string) => string;

function rowsAt(unit: Unit, code: string, rows: ExceptionRow[]): ExceptionRow[] {
  const fitted = (at: string | null, tyreId: string | null) =>
    tyreId !== null && unit.positions.some((p) => p.code === at && p.fitment?.tyreId === tyreId);
  return rows.filter(
    (r) =>
      r.vehicleId === unit.id &&
      fitted(r.positionCode, r.tyreId) &&
      (r.positionCode === code || (r.positionCode2 === code && fitted(code, r.tyreId2))),
  );
}

function readingAt(
  position: UnitPosition,
  latest: InspectionDetail | null,
): InspectionReading | null {
  return latest?.readings.find((r) => r.positionCode === position.code) ?? null;
}

function whyOf(position: UnitPosition, latest: InspectionDetail | null): PositionWhy {
  const { fitment } = position;
  if (
    latest !== null &&
    fitment !== null &&
    Date.parse(fitment.fittedAt) > Date.parse(latest.inspection.submittedAt)
  )
    return "fitted-since";
  if (latest?.absentSpares.some((a) => a.positionCode === position.code)) return "absent";
  if (fitment === null) return "empty";
  if (latest === null) return "never";
  const reading = readingAt(position, latest);
  if (reading === null) return "not-read";
  return reading.tyreId === fitment.tyreId ? "read" : "other-tyre";
}

function conditionOf(
  why: PositionWhy,
  rows: ExceptionRow[],
  fitment: OpenFitment | null,
): Condition | null {
  const open = rows.map((r) => severityCondition(r.severity));
  if (open.includes("limit")) return "limit";
  if (open.includes("near")) return "near";
  switch (why) {
    case "empty":
      return null;
    case "absent":
      return "nospare";
    case "read":
      return "ok";
    case "not-read":
    case "other-tyre":
      return fitment?.lastReading?.judged ? "ok" : "unread";
    case "fitted-since":
    case "never":
      return "unread";
  }
}

function noteOf(
  why: PositionWhy,
  fitment: OpenFitment | null,
  latest: InspectionDetail | null,
  asDate: FormatMoment,
  asInstant: FormatMoment,
): string | null {
  if (why === "fitted-since") return "This tyre has not been read since it was fitted.";
  if (latest === null || why === "never" || why === "empty" || why === "read") return null;

  const { inspectionId, submittedAt } = latest.inspection;
  if (fitment === null) return `Reported absent on ${asDate(submittedAt)}.`;

  const last = fitment.lastReading;
  const tread = formatMm(Number(fitment.lastTreadMm));
  if (why !== "absent" && last?.inspectionId === inspectionId)
    return `Read at another position on ${asDate(submittedAt)}, ${tread}.`;

  const sameDay = last !== null && asDate(last.submittedAt) === asDate(submittedAt);
  const when = sameDay ? asInstant : asDate;
  const missed = {
    absent: `Reported absent on ${when(submittedAt)}.`,
    "not-read": `Not read on ${when(submittedAt)}.`,
    "other-tyre": `Not read on ${when(submittedAt)}: the reading here does not name this tyre.`,
  }[why];
  return last === null
    ? `${missed} It has not been read since it was fitted.`
    : `${missed} Last read on ${when(last.submittedAt)}, ${tread}.`;
}

export function positionStates(
  unit: Unit,
  condition: UnitCondition,
  asDate: FormatMoment,
  asInstant: FormatMoment,
): Map<string, PositionState> {
  const { latest, exceptions } = condition;
  return new Map(
    unit.positions.map((position) => {
      const { fitment } = position;
      const why = whyOf(position, latest);
      const rows = rowsAt(unit, position.code, exceptions);
      return [
        position.id,
        {
          condition: conditionOf(why, rows, fitment),
          why,
          note: noteOf(why, fitment, latest, asDate, asInstant),
          reading: why === "read" ? readingAt(position, latest) : null,
          exceptions: rows,
        },
      ];
    }),
  );
}

export function unitLevelExceptions(condition: UnitCondition): ExceptionRow[] {
  return condition.exceptions.filter((r) => r.positionCode === null);
}
