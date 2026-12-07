import { useCallback, useRef, useSyncExternalStore } from "react";
import { liveQuery } from "dexie";

import { bearerMode, stampSubject } from "../api/token";
import { useGateFailure } from "../auth/actorContext";
import type { OutboxEntry } from "./outbox";
import { listOutbox } from "./outbox";
import { photoSummary, type PhotoSummary } from "./photoQueue";
import { mayCarry } from "./sendRules";

// One shared empty array, so a snapshot taken before the first emission keeps
// the same identity across renders. useSyncExternalStore re-renders forever if
// getSnapshot returns a fresh object each time.
const NONE: OutboxEntry[] = [];

// Dexie's own liveQuery via useSyncExternalStore, not a one-shot read,
// because nothing else connects queueDraft/attemptSend to a component.
// ADR-0009's 2026-09-30 amendment says why not dexie-react-hooks.
export function useOutbox(): OutboxEntry[] {
  const held = useRef<OutboxEntry[]>(NONE);
  const subscribe = useCallback((changed: () => void) => {
    const subscription = liveQuery(() => listOutbox()).subscribe(
      (entries) => {
        held.current = entries;
        changed();
      },
      () => {
        // A dead IndexedDB is not an empty queue, but there is nothing here a
        // driver can act on and no count that would be honest to show.
        held.current = NONE;
        changed();
      },
    );
    return () => subscription.unsubscribe();
  }, []);
  return useSyncExternalStore(
    subscribe,
    () => held.current,
    () => NONE,
  );
}

// Waiting work held on a 401 that `me` may send. An entry `me` may not carry
// waits for the sign-in of the driver its stamp names (U104).
export function holdsForSignIn(e: OutboxEntry, me: string | null): boolean {
  return e.state !== "failed" && e.lastStatus === 401 && mayCarry(e, me);
}

export interface SignInToSend {
  inspections: number;
  photos: number;
}

const NOTHING_TO_SIGN_IN_FOR: SignInToSend = { inspections: 0, photos: 0 };

// The counts in the outbox band's "Sign in to send N". Zero under a gate
// screen, which carries its own sign-in. SignInLine reads them too, so a
// lapsed session shows one "Sign in" (U107).
export function useSignInToSend(entries: OutboxEntry[], photos: PhotoSummary): SignInToSend {
  const gateShowing = useGateFailure() !== null;
  if (!bearerMode() || gateShowing) return NOTHING_TO_SIGN_IN_FOR;
  const me = stampSubject();
  return {
    inspections: entries.filter((e) => holdsForSignIn(e, me)).length,
    photos: photos.signIn.filter((p) => mayCarry(p, me)).length,
  };
}

const NO_PHOTOS: PhotoSummary = { waiting: 0, failed: [], signIn: [] };

// The band's photograph lines, live as useOutbox is. photoSummary reads the
// outbox's keys as well as the photographs, so a queued draft moves its
// photographs into the count (TYRE-152).
export function usePhotoQueue(): PhotoSummary {
  const held = useRef<PhotoSummary>(NO_PHOTOS);
  const subscribe = useCallback((changed: () => void) => {
    const subscription = liveQuery(() => photoSummary()).subscribe(
      (summary) => {
        held.current = summary;
        changed();
      },
      () => {
        held.current = NO_PHOTOS;
        changed();
      },
    );
    return () => subscription.unsubscribe();
  }, []);
  return useSyncExternalStore(
    subscribe,
    () => held.current,
    () => NO_PHOTOS,
  );
}
