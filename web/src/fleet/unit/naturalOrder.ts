export function byNaturalCode(a: string, b: string): number {
  return a.localeCompare(b, "en", { numeric: true });
}
