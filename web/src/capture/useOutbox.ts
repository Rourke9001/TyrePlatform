import { useCallback, useRef, useSyncExternalStore } from "react";
import { liveQuery } from "dexie";

import { bearerMode, stampSubject } from "../api/token";
import { useGateFailure } from "../auth/actorContext";
import type { OutboxEntry } from "./outbox";
import { listOutbox } from "./outbox";
import { photoSummary, type PhotoSummary } from "./photoQueue";
import { mayCarry } from "./sendRules";

const NONE: OutboxEntry[] = [];

export function useOutbox(): OutboxEntry[] {
  const held = useRef<OutboxEntry[]>(NONE);
  const subscribe = useCallback((changed: () => void) => {
    const subscription = liveQuery(() => listOutbox()).subscribe(
      (entries) => {
        held.current = entries;
        changed();
      },
      () => {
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

export function holdsForSignIn(e: OutboxEntry, me: string | null): boolean {
  return e.state !== "failed" && e.lastStatus === 401 && mayCarry(e, me);
}

export interface SignInToSend {
  inspections: number;
  photos: number;
}

const NOTHING_TO_SIGN_IN_FOR: SignInToSend = { inspections: 0, photos: 0 };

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
