import type { Vehicle } from "../api/vehicles";

export function searchVehicles(vehicles: Vehicle[], query: string): Vehicle[] {
  const q = query.trim().toLowerCase();
  if (q === "") return vehicles;
  return vehicles.filter(
    (v) =>
      v.fleetNumber.toLowerCase().includes(q) || (v.registration ?? "").toLowerCase().includes(q),
  );
}
