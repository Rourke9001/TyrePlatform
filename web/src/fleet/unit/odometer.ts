import type { UnitLabels } from "../../units/units";

export function odometerRefusal(units: UnitLabels): string {
  return `Enter the odometer in whole ${units.distanceLongName}, digits only, no spaces, commas, decimal point or units.`;
}

const ODOMETER_REQUIRED = "Enter the odometer: this unit needs a reading with every write.";

export type OdometerReading = { kind: "blank" } | { kind: "invalid" } | { kind: "km"; km: number };

export function readOdometer(raw: string): OdometerReading {
  const trimmed = raw.trim();
  if (trimmed === "") return { kind: "blank" };
  if (!/^\d+$/.test(trimmed)) return { kind: "invalid" };
  return { kind: "km", km: Number(trimmed) };
}

export function readRequiredOdometer(
  raw: string,
  units: UnitLabels,
): { km: number } | { refusal: string } {
  const reading = readOdometer(raw);
  switch (reading.kind) {
    case "blank":
      return { refusal: ODOMETER_REQUIRED };
    case "invalid":
      return { refusal: odometerRefusal(units) };
    case "km":
      return { km: reading.km };
  }
}
