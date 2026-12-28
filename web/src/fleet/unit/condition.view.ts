import type { ExceptionRow } from "../../api/dashboard";
import type { InspectionDetail, InspectionReading, UnitCondition } from "../../api/inspections";
import type { LastReading, OpenFitment, ReadingFinding, Unit, UnitPosition } from "../../api/units";
import { differenceLabel, exceptionClosureLabel, severityLabel } from "../../domain/vocabulary";
import { formatMm, formatPct } from "../../format/numbers";
import type { Condition } from "../../ui/condition";

export function severityCondition(severity: string | null): Condition | null {
  if (severity === "CRITICAL") return "limit";
  if (severity === "WARNING") return "near";
  return null;
}

type PositionWhy =
  | "absent"
  | "empty"
  | "fitted-since"
  | "never"
  | "no-code"
  | "not-read"
  | "other-tyre"
  | "read"
  | "read-elsewhere";

export interface PositionState {
  condition: Condition | null;
  why: PositionWhy;
  note: string | null;
  reading: InspectionReading | null;
  openProblems: string[];
  lastReadingProblems: string[];
}

type Problem = Omit<ReadingFinding, "closedByHand">;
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
  if (reading?.tyreId === fitment.tyreId) return "read";
  if (fitment.lastReading?.inspectionId === latest.inspection.inspectionId) return "read-elsewhere";
  if (reading === null) return "not-read";
  return reading.tyreId === null ? "no-code" : "other-tyre";
}

function conditionOf(
  why: PositionWhy,
  rows: ExceptionRow[],
  last: LastReading | null,
): Condition | null {
  const colours = [...rows.map((r) => r.severity), last?.severity ?? null].map(severityCondition);
  if (colours.includes("limit")) return "limit";
  if (colours.includes("near")) return "near";
  if (why === "empty") return null;
  if (why === "absent") return "nospare";
  return why === "read" || last?.findings !== undefined ? "ok" : "unread";
}

function findingsWithoutARow(last: LastReading | null, rows: ExceptionRow[]): ReadingFinding[] {
  return (last?.findings ?? []).filter(
    (f) =>
      severityCondition(f.severity) !== null &&
      !rows.some(
        (r) =>
          r.ruleCode === f.ruleCode &&
          r.severity === f.severity &&
          r.inspectionId === last?.inspectionId,
      ),
  );
}

const onOneLine = (text: string) => text.replaceAll(" ", "\u00a0");
const mmOnOneLine = (mm: number) => onOneLine(formatMm(mm));

function statusOf(finding: ReadingFinding, rows: ExceptionRow[]): string | null {
  const raised = rows.find((r) => r.ruleCode === finding.ruleCode);
  if (raised === undefined)
    return finding.closedByHand ? exceptionClosureLabel("BY_HAND") : "no exception open";
  return raised.severity === finding.severity ? null : `open as ${severityLabel(raised.severity)}`;
}

function figureOf({ ruleCode, measureMm, measurePct }: Problem): (string | null)[] {
  if (measureMm !== null) return [mmOnOneLine(measureMm), differenceLabel(ruleCode)];
  if (measurePct !== null) return [`${formatPct(measurePct)} of target`];
  return [];
}

function problemLine(problem: Problem, readAt: string): string {
  const reading = [...figureOf(problem), `on ${readAt}`].filter(Boolean).join(" ");
  return `${problem.ruleName}: ${severityLabel(problem.severity)}, ${reading}`;
}

function withTimesOnOneDay(
  moments: (string | undefined)[],
  asDate: FormatMoment,
  asInstant: FormatMoment,
): FormatMoment {
  const known = moments.filter((moment) => moment !== undefined);
  const countOf = (format: FormatMoment) => new Set(known.map((moment) => format(moment))).size;
  const format = countOf(asInstant) > countOf(asDate) ? asInstant : asDate;
  return (moment) => onOneLine(format(moment));
}

function noteOf(
  why: PositionWhy,
  fitment: OpenFitment | null,
  latest: InspectionDetail | null,
  when: FormatMoment,
): string | null {
  if (why === "fitted-since") return "This tyre has not been read since it was fitted.";
  if (latest === null || why === "never" || why === "empty" || why === "read") return null;

  const { submittedAt } = latest.inspection;
  if (fitment === null) return `Reported absent on ${when(submittedAt)}.`;

  const last = fitment.lastReading;
  const readAt = last?.submittedAt;
  const tread = mmOnOneLine(Number(fitment.lastTreadMm));
  if (why === "read-elsewhere")
    return `Read at another position on ${when(submittedAt)}, ${tread}.`;

  const missed = {
    absent: `Reported absent on ${when(submittedAt)}.`,
    "not-read": `Not read on ${when(submittedAt)}.`,
    "other-tyre": `Not read on ${when(submittedAt)}: another tyre was read here.`,
    "no-code": `Not read on ${when(submittedAt)}: the reading here has no tyre code.`,
  }[why];
  if (last === null) return `${missed} It has not been read since it was fitted.`;
  return readAt === undefined ? missed : `${missed} Last read on ${when(readAt)}, ${tread}.`;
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
      const last = fitment?.lastReading ?? null;
      const when = withTimesOnOneDay(
        [latest?.inspection.submittedAt, last?.submittedAt, ...rows.map((r) => r.observedAt)],
        asDate,
        asInstant,
      );
      const readAt = last?.submittedAt;
      return [
        position.id,
        {
          condition: conditionOf(why, rows, last),
          why,
          note: noteOf(why, fitment, latest, when),
          reading: why === "read" ? readingAt(position, latest) : null,
          openProblems: rows.map((r) => problemLine(r, when(r.observedAt))),
          lastReadingProblems:
            readAt === undefined
              ? []
              : findingsWithoutARow(last, rows).map((f) =>
                  [problemLine(f, when(readAt)), statusOf(f, rows)].filter(Boolean).join(", "),
                ),
        },
      ];
    }),
  );
}

export function unitLevelExceptions(condition: UnitCondition): ExceptionRow[] {
  return condition.exceptions.filter((r) => r.positionCode === null);
}
