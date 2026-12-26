import { useCallback, useRef, useSyncExternalStore } from "react";
import { liveQuery } from "dexie";

import { bearerMode, stampSubject } from "../api/token";
import { useGateFailure } from "../auth/actorContext";
import type { OutboxEntry } from "./outbox";
import { listOutbox } from "./outbox";
import { photoSummary, type PhotoSummary } from "./photoQueue";
import { mayCarry } from "./sendRules";

export const UNREADABLE = "unreadable";
export type LiveRead<T> = T | typeof UNREADABLE;

const READ_AGAIN_MS = 5_000;

function useLiveRead<T>(read: () => Promise<T>, empty: T): LiveRead<T> {
  const held = useRef<LiveRead<T>>(empty);
  const subscribe = useCallback(
    (changed: () => void) => {
      let again: number | undefined;
      // Dexie keeps a closed database's error to itself, so the read reports its own.
      const start = () =>
        liveQuery(() => read().catch((): typeof UNREADABLE => UNREADABLE)).subscribe((value) => {
          held.current = value;
          changed();
          window.clearTimeout(again);
          if (value !== UNREADABLE) return;
          again = window.setTimeout(() => {
            subscription.unsubscribe();
            subscription = start();
          }, READ_AGAIN_MS);
        });
      let subscription = start();
      return () => {
        window.clearTimeout(again);
        subscription.unsubscribe();
      };
    },
    [read],
  );
  return useSyncExternalStore(
    subscribe,
    () => held.current,
    () => empty,
  );
}

const NONE: OutboxEntry[] = [];
const NO_PHOTOS: PhotoSummary = { waiting: 0, failed: [], signIn: [] };

export const useOutbox = () => useLiveRead(listOutbox, NONE);
export const usePhotoQueue = () => useLiveRead(photoSummary, NO_PHOTOS);

export function holdsForSignIn(e: OutboxEntry, me: string | null): boolean {
  return e.state !== "failed" && e.lastStatus === 401 && mayCarry(e, me);
}

export interface SignInToSend {
  inspections: number;
  photos: number;
}

const NOTHING_TO_SIGN_IN_FOR: SignInToSend = { inspections: 0, photos: 0 };

export function useSignInToSend(
  entries: LiveRead<OutboxEntry[]>,
  photos: LiveRead<PhotoSummary>,
): SignInToSend {
  const gateShowing = useGateFailure() !== null;
  if (!bearerMode() || gateShowing) return NOTHING_TO_SIGN_IN_FOR;
  const me = stampSubject();
  return {
    inspections: entries === UNREADABLE ? 0 : entries.filter((e) => holdsForSignIn(e, me)).length,
    photos: photos === UNREADABLE ? 0 : photos.signIn.filter((p) => mayCarry(p, me)).length,
  };
}
