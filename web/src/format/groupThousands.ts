export function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export function groupWhole(value: string): string {
  const point = value.indexOf(".");
  if (point < 0) return groupThousands(value);
  return groupThousands(value.slice(0, point)) + value.slice(point);
}
