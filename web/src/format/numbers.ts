import { groupThousands } from "./groupThousands";

function wholeDigits(n: number): string {
  return String(Math.sign(n) * Math.round(Math.abs(n)));
}

export function formatCount(n: number): string {
  return groupThousands(wholeDigits(n));
}

export function pluralWord(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

export function plural(n: number, one: string, many: string): string {
  return `${formatCount(n)} ${pluralWord(n, one, many)}`;
}

export function formatMm(n: number): string {
  return `${n.toFixed(1)} mm`;
}

export function formatPct(n: number): string {
  return `${groupThousands(wholeDigits(n))}%`;
}
