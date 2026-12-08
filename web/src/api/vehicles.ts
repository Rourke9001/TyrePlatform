import { apiGet } from "./client";

// Mirrors app.unit_kind. A union rather than string: the server refuses an
// unknown kind, and a form that can express one is a form that can send a
// request it knows will fail.
export type UnitKind = "HORSE" | "TRAILER" | "RIGID" | "LIGHT";

// A unit's own fields (api/internal/httpapi, fleetUnitJSON, U13), which
// POST /api/vehicles answers (ADR-0013 decision 9; api/admin.ts's
// CreatedUnit aliases it). unitKind and status are what the rig form filters
// motive from towed and hides retired units with (D5); both are
// nullable/non-nullable exactly as the server projects them, never coerced
// to a default.
export interface FleetUnit {
  id: string;
  fleetNumber: string;
  registration: string | null;
  unitKind: UnitKind | null;
  status: string;
}

// GET /api/vehicles' row: the unit and its tyres fitted, both null for a
// unit the server does not count (FR-TYR-034, U277).
export interface Vehicle extends FleetUnit {
  tyresFitted: number | null;
  positionsExpected: number | null;
}

export function fetchVehicles(): Promise<Vehicle[]> {
  return apiGet<Vehicle[]>("/api/vehicles");
}

// GET /api/onboarding-progress: the units the viewer sees, summed by the
// server, with its percentage; pctFitted is null when no position is
// expected.
export interface OnboardingProgress {
  unitCount: number;
  positionsExpected: number;
  tyresFitted: number;
  pctFitted: number | null;
}

export function fetchOnboardingProgress(): Promise<OnboardingProgress> {
  return apiGet<OnboardingProgress>("/api/onboarding-progress");
}
