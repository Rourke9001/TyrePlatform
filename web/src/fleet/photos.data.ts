import { useCallback, useRef, useSyncExternalStore } from "react";
import { useQueries, useQueryClient, type UseQueryResult } from "@tanstack/react-query";

import { failureSoFar } from "../api/answerOf";
import { askNow } from "../api/fetchNow";
import { fetchPhoto } from "../api/photos";
import { FIVE_MINUTES } from "../api/queryClient";
import type { Press } from "../office/page";
import { useAsked } from "../office/useAsked";

const photoKey = (id: string) => ["photo", id] as const;

export interface PhotoSources {
  urlByPhotoId: ReadonlyMap<string, string>;
  loading: number;
  failed: { count: number; error: Error } | null;
  press: Press | undefined;
  askAgain: () => void;
}

const NONE: ReadonlyMap<string, string> = new Map();

function combine(results: UseQueryResult<Blob>[]) {
  const missing = results.flatMap((read, at) =>
    read.data === undefined ? [{ at, error: failureSoFar(read), asked: read.isEnabled }] : [],
  );
  const failures = missing.flatMap(({ at, error }) => (error === null ? [] : [{ at, error }]));
  return {
    blobs: results.map((r) => r.data),
    loading: missing.filter(({ error, asked }) => asked && error === null).length,
    failures,
  };
}

// StrictMode subscribes, unsubscribes and subscribes again. URLs are made in
// subscribe so the second run never reuses revoked ones.
export function usePhotoSources(ids: readonly string[], enabled: boolean): PhotoSources {
  const queryClient = useQueryClient();
  const { blobs, loading, failures } = useQueries({
    queries: ids.map((id) => ({
      queryKey: photoKey(id),
      queryFn: () => fetchPhoto(id),
      staleTime: Infinity,
      gcTime: FIVE_MINUTES,
      retry: false,
      enabled,
    })),
    combine,
  });

  const idKey = ids.join(" ");
  const held = useRef<ReadonlyMap<string, string>>(NONE);
  const subscribe = useCallback(
    (changed: () => void) => {
      const keys = idKey === "" ? [] : idKey.split(" ");
      const made = new Map<string, string>();
      blobs.forEach((blob, i) => {
        if (blob !== undefined) made.set(keys[i], URL.createObjectURL(blob));
      });
      held.current = made;
      changed();
      return () => {
        for (const url of made.values()) URL.revokeObjectURL(url);
      };
    },
    [idKey, blobs],
  );
  const urlByPhotoId = useSyncExternalStore(
    subscribe,
    () => held.current,
    () => NONE,
  );

  const { said, press, ask } = useAsked(
    failures.length === 0 ? null : { count: failures.length, error: failures[0].error },
  );
  return {
    urlByPhotoId,
    loading: press?.asking ? 0 : loading,
    failed: said,
    press,
    askAgain: () =>
      ask(() => Promise.all(failures.map(({ at }) => askNow(queryClient, photoKey(ids[at]))))),
  };
}
