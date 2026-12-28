import type {
  AbsentSpare,
  InspectionDetail,
  InspectionReading,
  InspectionWarning,
  UnitInspection,
} from "../../api/inspections";
import { diagramSide, TREAD_POSITIONS, type DiagramSide } from "../../domain/side";
import { differenceLabel, pressureBasisLabel } from "../../domain/vocabulary";
import { formatCount, formatMm } from "../../format/numbers";
import { byNaturalCode } from "../../format/naturalOrder";

export function odometerCell(row: UnitInspection, distanceUnit: string): string {
  const refused = row.odometerOnRecord === false ? " (not on the odometer record)" : "";
  const reading =
    row.odometerKm === null ? null : `${formatCount(row.odometerKm)} ${distanceUnit}${refused}`;
  if (row.addressedHere) return reading ?? "Not recorded";
  const name = row.addressedUnit.fleetNumber;
  return reading === null ? name : `${name}: ${reading}`;
}

export function inspectionMark(row: UnitInspection): "latest" | "voided" | null {
  if (row.state === "VOIDED") return "voided";
  return row.latest ? "latest" : null;
}

export function voidedLocally(row: UnitInspection, reason: string): UnitInspection {
  return { ...row, state: "VOIDED", latest: false, voidReason: reason.trim() };
}

export function voidedText(row: UnitInspection, voidedAtText: string | null): string {
  const who = row.voidedBy === null ? "" : ` by ${row.voidedBy}`;
  const at = voidedAtText === null ? "" : ` on ${voidedAtText}`;
  const why = row.voidReason === null ? "" : ` Reason: ${row.voidReason}.`;
  return `Voided${who}${at}.${why}`;
}

export interface ReadingCells {
  readings: string[];
  unitText: "mm";
  governingIndex: number | null;
  naming: "named" | "numbered";
  side?: DiagramSide;
}

export type ReadingSet = Pick<
  InspectionReading,
  "treadsMm" | "treadAnatomy" | "orientationKnown" | "governingIndex" | "side"
>;

export function readingCells(r: ReadingSet): ReadingCells {
  const readings = r.treadsMm.map((mm) => mm.toFixed(1));
  const governingIndex = readings.length === 0 ? null : r.governingIndex;
  const side = diagramSide(r.side);
  const named =
    side !== undefined &&
    r.orientationKnown === true &&
    r.treadAnatomy.length === TREAD_POSITIONS[side].length &&
    TREAD_POSITIONS[side].every((a, i) => r.treadAnatomy[i] === a);
  return named
    ? { readings, unitText: "mm", governingIndex, naming: "named", side }
    : { readings, unitText: "mm", governingIndex, naming: "numbered" };
}

export function pressureText(r: InspectionReading, pressureUnit: string): string {
  if (r.pressureKpa === null) return "Not entered";
  const basis = pressureBasisLabel(r.pressureBasis);
  if (r.targetKpa !== null) {
    return `${formatCount(r.pressureKpa)} of ${formatCount(r.targetKpa)} ${pressureUnit}, ${basis}`;
  }
  const none = r.isSpare ? "no target for a spare" : "no target set";
  return `${formatCount(r.pressureKpa)} ${pressureUnit}, ${basis}, ${none}`;
}

export type InspectionRow =
  { kind: "reading"; reading: InspectionReading } | { kind: "absent"; spare: AbsentSpare };

function codeOf(row: InspectionRow): string {
  return row.kind === "reading" ? row.reading.positionCode : row.spare.positionCode;
}

export function inspectionRows(detail: InspectionDetail): InspectionRow[] {
  const rows: InspectionRow[] = [
    ...detail.readings.map((reading) => ({ kind: "reading" as const, reading })),
    ...detail.absentSpares.map((spare) => ({ kind: "absent" as const, spare })),
  ];
  return rows.sort((a, b) => byNaturalCode(codeOf(a), codeOf(b)));
}

const VALUE_KIND: Record<string, "mm" | "pressure" | "distance"> = {
  "FR-INS-034": "mm",
  "FR-INS-035": "mm",
  "FR-INS-036": "mm",
  "FR-INS-041": "mm",
  "FR-INS-031a": "pressure",
  "FR-INS-037": "pressure",
  "FR-INS-033": "distance",
  "DR-020": "distance",
};

export function warningValueText(
  w: InspectionWarning,
  units: { pressure: string; distance: string },
): string | null {
  const kind = VALUE_KIND[w.code] as "mm" | "pressure" | "distance" | undefined;
  if (kind === undefined || w.enteredValue === null || w.enteredValue.trim() === "") return null;
  const n = Number(w.enteredValue);
  if (!Number.isFinite(n)) return null;
  if (kind === "mm") return [formatMm(n), differenceLabel(w.code)].filter(Boolean).join(" ");
  return `${formatCount(n)} ${kind === "pressure" ? units.pressure : units.distance}`;
}
