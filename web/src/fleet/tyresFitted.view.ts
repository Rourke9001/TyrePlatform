import type { OnboardingProgress } from "../api/vehicles";
import { formatCount, formatPct } from "../format/numbers";

export function unitTyresFitted(
  tyresFitted: number | null,
  positionsExpected: number | null,
): string | null {
  if (tyresFitted === null || positionsExpected === null || positionsExpected === 0) return null;
  return `Tyres fitted ${formatCount(tyresFitted)} of ${formatCount(positionsExpected)}`;
}

export function fleetTyresFitted(p: OnboardingProgress): string | null {
  if (p.positionsExpected === 0 || p.pctFitted === null) return null;
  return `Tyres fitted ${formatCount(p.tyresFitted)} of ${formatCount(p.positionsExpected)} (${formatPct(p.pctFitted)})`;
}
