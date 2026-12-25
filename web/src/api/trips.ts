import { apiGet, apiPost } from "./client";

export interface TripUnit {
  vehicleId: string;
  fleetNumber: string;
}

export interface TripPerson {
  userId: string;
  displayName: string;
}

export interface Trip {
  id: string;
  motive: TripUnit;
  driver: TripPerson;
  startedAt: string;
  startedBy: TripPerson | null;
  endedAt: string | null;
  trailers: TripUnit[];
}

export interface UnitTrip {
  trip: Trip | null;
  pulledBy: TripUnit | null;
}

export interface Driver {
  userId: string;
  displayName: string;
  staffNumber: string | null;
  onTrip: TripUnit | null;
}

export interface NewTrip {
  motiveVehicleId: string;
  driverUserId: string;
  addTrailers: string[];
}

export interface TripBlocker {
  taskId: string;
  vehicleId: string;
  fleetNumber: string;
  dueAt: string;
}

export function fetchUnitTrip(unitId: string): Promise<UnitTrip> {
  return apiGet<UnitTrip>(`/api/vehicles/${unitId}/trip`);
}

export function fetchDrivers(): Promise<Driver[]> {
  return apiGet<Driver[]>("/api/drivers");
}

export function fetchTripBlockers(unitId: string, addTrailers: string[]): Promise<TripBlocker[]> {
  const query =
    addTrailers.length > 0 ? `?addTrailers=${addTrailers.map(encodeURIComponent).join(",")}` : "";
  return apiGet<TripBlocker[]>(`/api/vehicles/${unitId}/trip-blockers${query}`);
}

export function startTrip(body: NewTrip): Promise<Trip> {
  return apiPost<Trip>("/api/trips", body);
}

export function endTrip(tripId: string): Promise<Trip> {
  return apiPost<Trip>(`/api/trips/${tripId}/end`, {});
}
