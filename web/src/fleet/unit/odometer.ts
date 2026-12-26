import type { UnitLabels } from "../../units/units";

export function odometerRefusal(units: UnitLabels): string {
  return `Enter the odometer in whole ${units.distanceWord}, digits only, no spaces, commas, decimal point or units.`;
}

export const ODOMETER_REQUIRED = "Enter the odometer: this unit needs a reading with every write.";

export type OdometerReading = { ok: true; value: number | undefined } | { ok: false };

export function readOdometer(raw: string): OdometerReading {
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, value: undefined };
  if (!/^\d+$/.test(trimmed)) return { ok: false };
  return { ok: true, value: Number(trimmed) };
}
