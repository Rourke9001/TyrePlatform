import { useSyncExternalStore } from "react";
import { liveQuery } from "dexie";

import { bearerMode, stampSubject } from "../api/token";
import { useGateFailure } from "../auth/actorContext";
import type { OutboxEntry } from "./outbox";
import { listOutbox } from "./outbox";
import type { SubmitPayload } from "./payload";
import { photoSummary, type PhotoSummary } from "./photoQueue";
import { mayCarry } from "./sendRules";

export const UNREADABLE = "unreadable";
export type LiveRead<T> = T | typeof UNREADABLE;

const READ_AGAIN_MS = 5_000;

interface LiveStore<T> {
  subscribe: (changed: () => void) => () => void;
  latest: () => LiveRead<T>;
}

function liveStore<T>(read: () => Promise<T>, empty: T): LiveStore<T> {
  let latest: LiveRead<T> = empty;
  let stop: () => void = () => undefined;
  const readers = new Set<() => void>();

  function start(): () => void {
    let again: number | undefined;
    // Dexie keeps a closed database's error to itself, so the read reports its own.
    const watch = () =>
      liveQuery(() => read().catch((): typeof UNREADABLE => UNREADABLE)).subscribe((value) => {
        latest = value;
        for (const changed of readers) changed();
        window.clearTimeout(again);
        if (value !== UNREADABLE) return;
        again = window.setTimeout(() => {
          subscription.unsubscribe();
          subscription = watch();
        }, READ_AGAIN_MS);
      });
    let subscription = watch();
    return () => {
      window.clearTimeout(again);
      subscription.unsubscribe();
    };
  }

  return {
    subscribe(changed) {
      readers.add(changed);
      if (readers.size === 1) stop = start();
      return () => {
        readers.delete(changed);
        if (readers.size > 0) return;
        stop();
        latest = empty;
      };
    },
    latest: () => latest,
  };
}

const inspections = liveStore<OutboxEntry[]>(() => listOutbox(), []);
const photographs = liveStore<PhotoSummary>(() => photoSummary(), {
  waiting: 0,
  failed: [],
  awaitingSignIn: [],
});

export const useOutbox = () => useSyncExternalStore(inspections.subscribe, inspections.latest);
export const usePhotoQueue = () => useSyncExternalStore(photographs.subscribe, photographs.latest);

export function holdsForSignIn(e: OutboxEntry, me: string | null): boolean {
  return e.state !== "failed" && e.lastStatus === 401 && mayCarry(e, me);
}

export function waitingToSend(queue: LiveRead<OutboxEntry[]>): SubmitPayload[] {
  return queue === UNREADABLE
    ? []
    : queue.filter((e) => e.state !== "failed").map((e) => e.payload);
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
    photos: photos === UNREADABLE ? 0 : photos.awaitingSignIn.filter((p) => mayCarry(p, me)).length,
  };
}
