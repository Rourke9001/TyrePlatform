import type { CaptureContext, CapturePosition } from "./captureContext";
import type { PositionEntry, Warning } from "./warnings";
import { governingTread } from "./warnings";
import { groupThousands } from "../format/groupThousands";
import { formatTreadAge } from "../format/treadAge";
import type { UnitLabels } from "../units/units";

export const DAYS_PER_MONTH = 30.44;

const daysBetween = (from: Date, to: Date) => (to.getTime() - from.getTime()) / 86_400_000;

export function historyWarnings(
  entry: PositionEntry,
  position: CapturePosition,
  ctx: CaptureContext,
  now: Date,
): Warning[] {
  const governing = governingTread(entry.treads);
  if (governing === null) return [];
  if (position.previousGoverningMm === null || position.previousReadingAt === null) return [];

  const out: Warning[] = [];
  const previous = position.previousGoverningMm;

  if (governing > previous && !position.fitmentSincePrevious) {
    out.push({
      code: "FR-INS-034",
      requiresConfirmation: true,
      message:
        position.previousReadingAgeDays == null
          ? `Deeper than last time (${previous}mm). Was this tyre changed?`
          : `Deeper than last time (${previous}mm, ${formatTreadAge(position.previousReadingAgeDays)}). Was this tyre changed?`,
      enteredValue: String(governing),
    });
  }

  const cohort = ctx.cohortWearRateMmPerMonth[`${position.axleClass}:${position.axleType}`];
  const months = daysBetween(new Date(position.previousReadingAt), now) / DAYS_PER_MONTH;
  if (cohort !== undefined && cohort > 0 && months > 0 && !position.fitmentSincePrevious) {
    const implied = (previous - governing) / months;
    const trigger = cohort * ctx.config.wearRateAlertMultiple;
    if (implied > trigger) {
      out.push({
        code: "FR-INS-035",
        requiresConfirmation: true,
        message: `Wearing far faster than this fleet's ${position.axleClass.toLowerCase()} tyres. Check the reading.`,
        enteredValue: String(governing),
      });
    }
  }

  return out;
}

export function projectedOdometerKm(ctx: CaptureContext): number | null {
  return ctx.odometerProjectedKm ?? null;
}

export function odometerRejection(
  odometerKm: number | null,
  ctx: CaptureContext,
  units: UnitLabels,
): string | null {
  if (odometerKm === null || ctx.lastOdometerKm === null) return null;
  if (odometerKm >= ctx.lastOdometerKm) return null;
  return `Lower than the last recorded ${groupThousands(String(ctx.lastOdometerKm))} ${units.distance}.`;
}

export function odometerWarnings(
  odometerKm: number | null,
  ctx: CaptureContext,
  units: UnitLabels,
): Warning[] {
  const base = ctx.odometerBaseKm;
  const days = ctx.odometerBaseAgeDays;
  const max = ctx.odometerCeilingKm;
  if (odometerKm === null || base == null || days == null || max == null) return [];

  if (odometerKm <= max) return [];
  const perDay = (odometerKm - base) / days;

  return [
    {
      code: "FR-INS-033",
      requiresConfirmation: true,
      message: `That is about ${groupThousands(String(Math.round(perDay)))} ${units.distance} a day since the ${groupThousands(String(base))} ${units.distance} reading ${formatTreadAge(days)}. Check the digits.`,
      enteredValue: String(odometerKm),
    },
  ];
}
