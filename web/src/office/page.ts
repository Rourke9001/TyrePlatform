import { notifyManager, type QueryClient } from "@tanstack/react-query";
import { createContext, useContext } from "react";

import { saidAtOnce } from "../api/answerOf";
import { allowFreshTokenAgain } from "../api/token";
import type { TroubleInHand } from "./words";

export interface Reader {
  read: string;
  whole: boolean;
  inside: readonly string[];
}

export interface Trouble {
  what: string;
  kind: TroubleInHand;
  says: string | null;
  readAt: number;
  seenAt: number;
}

export interface Press {
  asking: boolean;
  still: boolean;
}

export interface PageStore {
  subscribe: (changed: () => void) => () => void;
  enter: (id: string, reader: Reader) => () => void;
  speaks: (id: string) => boolean;
  report: (id: string, trouble: Trouble) => () => void;
  troubles: () => ReadonlyMap<string, Trouble>;
  presses: () => ReadonlyMap<string, Press>;
  ask: (reads: readonly string[]) => void;
}

function speakersOf(readers: ReadonlyMap<string, Reader>): ReadonlySet<string> {
  const speakers = new Set(readers.keys());
  for (const { read, whole, inside } of readers.values()) {
    for (const [other, its] of readers) {
      if (its.read === read && ((whole && !its.whole) || inside.includes(other))) {
        speakers.delete(other);
      }
    }
  }
  return speakers;
}

function onePerRead(
  readers: ReadonlyMap<string, Reader>,
  reported: ReadonlyMap<string, Trouble>,
): ReadonlyMap<string, Trouble> {
  const outermostFirst = [...readers].sort(([, a], [, b]) => a.inside.length - b.inside.length);
  const troubles = new Map<string, Trouble>();
  for (const [id, { read }] of outermostFirst) {
    const trouble = reported.get(id);
    if (trouble !== undefined) troubles.set(read, trouble);
  }
  return troubles;
}

export function pageStore(client: QueryClient): PageStore {
  const watchers = new Set<() => void>();
  const readers = new Map<string, Reader>();
  const reported = new Map<string, Trouble>();
  let presses: ReadonlyMap<string, Press> = new Map();
  let speakers = speakersOf(readers);
  let troubles = onePerRead(readers, reported);

  const changed = () => {
    speakers = speakersOf(readers);
    troubles = onePerRead(readers, reported);
    for (const watcher of watchers) watcher();
  };

  const pressIs = (read: string, press: Press | null) => {
    const now = new Map(presses);
    if (press === null) now.delete(read);
    else now.set(read, press);
    presses = now;
    changed();
  };

  const answered = (read: string, press: Press | null) =>
    notifyManager.schedule(() => pressIs(read, press));

  const askOne = async (read: string) => {
    const query = client.getQueryCache().get(read);
    if (query === undefined) return;
    const one = { queryKey: query.queryKey, exact: true };
    void client.cancelQueries(one, { silent: true });
    const asked = client.refetchQueries(one);
    pressIs(read, { asking: true, still: presses.get(read)?.still ?? false });
    const stopWatching = client.getQueryCache().subscribe((event) => {
      if (event.query !== query || !saidAtOnce(query.state.fetchFailureReason)) return;
      stopWatching();
      answered(read, { asking: false, still: true });
    });
    await asked;
    stopWatching();
    const failedAgain = query.state.status === "error" && query.state.fetchStatus === "idle";
    answered(read, failedAgain ? { asking: false, still: true } : null);
  };

  return {
    subscribe: (watcher) => {
      watchers.add(watcher);
      return () => watchers.delete(watcher);
    },
    enter: (id, reader) => {
      readers.set(id, reader);
      changed();
      return () => {
        readers.delete(id);
        changed();
      };
    },
    speaks: (id) => speakers.has(id),
    report: (id, trouble) => {
      reported.set(id, trouble);
      changed();
      return () => {
        reported.delete(id);
        changed();
      };
    },
    troubles: () => troubles,
    presses: () => presses,
    ask: (reads) => {
      allowFreshTokenAgain();
      for (const read of reads) void askOne(read);
    },
  };
}

export const PageContext = createContext<{ store: PageStore; atTop: boolean } | null>(null);

export function usePage(): { store: PageStore; atTop: boolean } {
  const page = useContext(PageContext);
  if (page === null) throw new Error("Load needs PageReads around it");
  return page;
}
