import { DATA_STEPS, treadBandStep } from "../theme/tokens";

const STOPS = DATA_STEPS;

export function bandBlend(
  ordinal: number,
  bandCount: number,
): { lower: number; upper: number; weight: number } {
  const place = ((ordinal - 1) * (STOPS - 1)) / Math.max(bandCount - 1, 1);
  const floor = Math.min(Math.max(Math.floor(place), 0), STOPS - 1);
  return { lower: floor + 1, upper: Math.min(floor + 2, STOPS), weight: place - floor };
}

export function bandFill(ordinal: number, bandCount: number): string {
  if (bandCount <= STOPS) return `var(--data-${treadBandStep(ordinal, bandCount)})`;
  const { lower, upper, weight } = bandBlend(ordinal, bandCount);
  if (weight === 0 || lower === upper) return `var(--data-${lower})`;
  return `color-mix(in oklab, var(--data-${lower}) ${(100 * (1 - weight)).toFixed(1)}%, var(--data-${upper}))`;
}

export function bandFallback(ordinal: number, bandCount: number): string {
  return `var(--data-${treadBandStep(ordinal, bandCount)})`;
}
