import { groupThousands } from "./groupThousands";

export function formatTreadAge(days: number): string {
  if (days <= 0) return "today";
  if (days === 1) return "1 day ago";
  return `${groupThousands(String(days))} days ago`;
}
