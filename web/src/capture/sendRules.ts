const MAX_BACKOFF_MS = 30 * 60 * 1000;
const BASE_BACKOFF_MS = 5 * 1000;

export function backoffMs(attempts: number): number {
  return Math.min(BASE_BACKOFF_MS * 2 ** attempts, MAX_BACKOFF_MS);
}

export interface SendOptions {
  force?: boolean;
  ignoreBackoff?: boolean;
}

export function mayCarry(
  entry: { driverSubject: string | null; legacy: boolean },
  subject: string | null,
): boolean {
  if (entry.legacy) return true;
  return entry.driverSubject !== null && entry.driverSubject === subject;
}
