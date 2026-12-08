import type { OnboardingProgress } from "../api/vehicles";
import { formatCount, formatPct } from "../format/numbers";

// The tyres-fitted figures as words (FR-TYR-034, TYRE-286): the server
// counts and works out the percentage, and this only formats them.

// Null for a unit the server does not count (U277), and with no position
// expected, as app.pct_fitted is, so a row never reads "0 of 0".
export function unitTyresFitted(
  tyresFitted: number | null,
  positionsExpected: number | null,
): string | null {
  if (tyresFitted === null || positionsExpected === null || positionsExpected === 0) return null;
  return `Tyres fitted ${formatCount(tyresFitted)} of ${formatCount(positionsExpected)}`;
}

// Null with no position expected, so the fleet line never reads "0 of 0".
export function fleetTyresFitted(p: OnboardingProgress): string | null {
  if (p.positionsExpected === 0 || p.pctFitted === null) return null;
  return `Tyres fitted ${formatCount(p.tyresFitted)} of ${formatCount(p.positionsExpected)} (${formatPct(p.pctFitted)})`;
}
