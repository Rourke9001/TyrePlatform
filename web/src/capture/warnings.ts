import type { CaptureConfig, CapturePosition } from "./captureContext";
import { groupThousands } from "../format/groupThousands";
import type { UnitLabels } from "../units/units";

export const BELOW_REMOVAL = "FR-INS-036";
export const UNEVEN_TREAD = "FR-INS-041";

export type WarningCode =
  | "FR-INS-031a"
  | "FR-INS-033"
  | "FR-INS-034"
  | "FR-INS-035"
  | typeof BELOW_REMOVAL
  | "FR-INS-037"
  | typeof UNEVEN_TREAD;

export const PHOTO_ASKED = "FR-INS-039" as const;
export type RecordedCode = WarningCode | typeof PHOTO_ASKED;

export interface Warning {
  code: WarningCode;
  requiresConfirmation: boolean;
  message: string;
  enteredValue: string | null;
}

export interface PositionEntry {
  treads: (number | null)[];
  pressureKpa: number | null;
}

export type Severity = "roadworthy" | "caution" | "below-removal" | "unmeasured";

export function treadsRead(treads: (number | null)[]): boolean {
  return treads.length > 0 && treads.every((t) => t !== null);
}

export function allFieldsEntered(entry: PositionEntry, treadReadingCount: number): boolean {
  return (
    entry.treads.length === treadReadingCount &&
    treadsRead(entry.treads) &&
    entry.pressureKpa !== null
  );
}

export function governingTread(treads: (number | null)[]): number | null {
  if (treads.length === 0 || treads.some((t) => t === null)) return null;
  return Math.min(...(treads as number[]));
}

export function widthSpread(treads: (number | null)[]): number | null {
  if (treads.length === 0 || treads.some((t) => t === null)) return null;
  const t = treads as number[];
  return Math.round((Math.max(...t) - Math.min(...t)) * 10) / 10;
}

export function positionWarnings(
  entry: PositionEntry,
  position: CapturePosition,
  config: CaptureConfig,
  units: UnitLabels,
): Warning[] {
  if (entry.treads.length !== config.treadReadingCount || !treadsRead(entry.treads)) return [];

  const out: Warning[] = [];
  const governing = governingTread(entry.treads);
  const spread = widthSpread(entry.treads);

  if (governing !== null && governing <= config.removalThresholdMm) {
    out.push({
      code: BELOW_REMOVAL,
      requiresConfirmation: false,
      message: `At or below this fleet's ${config.removalThresholdMm}mm replacement point. Report it.`,
      enteredValue: String(governing),
    });
  }

  if (spread !== null && spread >= config.widthSpreadWarnMm) {
    out.push({
      code: UNEVEN_TREAD,
      requiresConfirmation: false,
      message: `${spread}mm difference across this tyre.`,
      enteredValue: String(spread),
    });
  }

  if (entry.pressureKpa !== null && position.targetKpa !== null) {
    const target = position.targetKpa;
    const off = (entry.pressureKpa - target) * 1000;
    const edge = (band: number | null) => (band === null ? null : Math.round(band * 10) * target);
    const under = (band: number | null) => {
      const e = edge(band);
      return e !== null && off < -e;
    };
    const over = (band: number | null) => {
      const e = edge(band);
      return e !== null && off >= e;
    };
    const reading = `${groupThousands(String(entry.pressureKpa))} ${units.pressure} against the ${groupThousands(String(target))} ${units.pressure} target.`;

    if (under(position.criticalUnderPct) || over(position.criticalOverPct)) {
      out.push({
        code: "FR-INS-031a",
        requiresConfirmation: true,
        message: `${reading} Check the gauge and confirm.`,
        enteredValue: String(entry.pressureKpa),
      });
    } else if (under(position.warnUnderPct) || over(position.warnOverPct)) {
      out.push({
        code: "FR-INS-037",
        requiresConfirmation: false,
        message: `${reading} Check the inflation before departure.`,
        enteredValue: String(entry.pressureKpa),
      });
    }
  }

  return out;
}

export function severityFor(warnings: Warning[], allTreadsRead: boolean): Severity {
  if (!allTreadsRead) return "unmeasured";
  if (warnings.some((w) => w.code === BELOW_REMOVAL)) return "below-removal";
  return warnings.length > 0 ? "caution" : "roadworthy";
}
