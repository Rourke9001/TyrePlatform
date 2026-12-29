import { useCallback, useRef, useSyncExternalStore } from "react";
import { useQueries, useQueryClient, type UseQueryResult } from "@tanstack/react-query";

import { fetchPhoto } from "../api/photos";
import { FIVE_MINUTES } from "../api/queryClient";

const photoKey = (id: string) => ["photo", id] as const;

export interface PhotoSources {
  urlByPhotoId: ReadonlyMap<string, string>;
  loading: number;
  failed: number;
  retry: () => void;
}

const NONE: ReadonlyMap<string, string> = new Map();

function combine(results: UseQueryResult<Blob>[]) {
  return {
    blobs: results.map((r) => r.data),
    loading: results.filter((r) => r.isFetching && r.data === undefined).length,
    failedAt: results.flatMap((r, i) => (r.isError && !r.isFetching ? [i] : [])),
  };
}

// StrictMode subscribes, unsubscribes and subscribes again. URLs are made in
// subscribe so the second run never reuses revoked ones.
export function usePhotoSources(ids: readonly string[], enabled: boolean): PhotoSources {
  const queryClient = useQueryClient();
  const { blobs, loading, failedAt } = useQueries({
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

  const failedIds = failedAt.map((i) => ids[i]);
  return {
    urlByPhotoId,
    loading,
    failed: failedIds.length,
    retry: () => {
      for (const id of failedIds) {
        void queryClient.refetchQueries({ queryKey: photoKey(id), exact: true });
      }
    },
  };
}
