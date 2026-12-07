// The send rules the outbox and the photograph queue share (ADR-0009, U104).
// Apart from outbox.ts so the photograph queue, which outbox.ts calls inside
// its own transactions, can use them without an import cycle (TYRE-152).

// FR-OFF-012's ceiling. Thirty minutes, not "about half an hour": the
// requirement gives the number and the test asserts it exactly.
const MAX_BACKOFF_MS = 30 * 60 * 1000;
// Transport timing, not tenant policy (rule 5): the capture context carries
// no retry thresholds. FR-OFF-012 fixes the ceiling; this starting delay is
// beneath it.
const BASE_BACKOFF_MS = 5 * 1000;

export function backoffMs(attempts: number): number {
  return Math.min(BASE_BACKOFF_MS * 2 ** attempts, MAX_BACKOFF_MS);
}

export interface SendOptions {
  force?: boolean;
  // The flush after a sign-in: queued and 401-held entries go now, whatever
  // their backoff. A failed one keeps its own recovery action.
  ignoreBackoff?: boolean;
}

// U104: an entry sends only under the driver who captured it; a legacy row
// under whoever is signed in; a row with neither, never.
export function mayCarry(
  entry: { driverSubject: string | null; legacy: boolean },
  subject: string | null,
): boolean {
  if (entry.legacy) return true;
  return entry.driverSubject !== null && entry.driverSubject === subject;
}
