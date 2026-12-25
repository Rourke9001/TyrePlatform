import { apiGet } from "./client";

export type UnitKind = "HORSE" | "TRAILER" | "RIGID" | "LIGHT";

export interface FleetUnit {
  id: string;
  fleetNumber: string;
  registration: string | null;
  unitKind: UnitKind | null;
  status: string;
}

export interface Vehicle extends FleetUnit {
  tyresFitted: number | null;
  positionsExpected: number | null;
}

export function fetchVehicles(): Promise<Vehicle[]> {
  return apiGet<Vehicle[]>("/api/vehicles");
}

export interface OnboardingProgress {
  unitCount: number;
  positionsExpected: number;
  tyresFitted: number;
  pctFitted: number | null;
}

export function fetchOnboardingProgress(): Promise<OnboardingProgress> {
  return apiGet<OnboardingProgress>("/api/onboarding-progress");
}
