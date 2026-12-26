import type { Vehicle } from "../api/vehicles";

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

export function searchVehicles(vehicles: Vehicle[], query: string): Vehicle[] {
  const q = query.trim().toLowerCase();
  const matches = q
    ? vehicles.filter(
        (v) =>
          v.fleetNumber.toLowerCase().includes(q) ||
          (v.registration ?? "").toLowerCase().includes(q),
      )
    : [...vehicles];
  return matches.sort((a, b) => collator.compare(a.fleetNumber, b.fleetNumber));
}
