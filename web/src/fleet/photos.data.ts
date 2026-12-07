import { useCallback, useRef, useSyncExternalStore } from "react";
import { useQueries, useQueryClient, type UseQueryResult } from "@tanstack/react-query";

import { getDevTenantId } from "../api/devTenant";
import { fetchPhoto } from "../api/photos";

// The tenant part as captureContext.ts builds it, so one tenant's
// photograph is never served from another's cache entry.
const photoKey = (id: string) => ["photo", getDevTenantId() ?? "default", id] as const;

export interface PhotoSources {
  // Object URLs by photograph id, for the photographs loaded so far.
  sources: ReadonlyMap<string, string>;
  loading: number;
  failed: number;
  retry: () => void;
}

const NONE: ReadonlyMap<string, string> = new Map();

// Module-level, so useQueries keeps its result while no query changes, and
// the URLs below are made again only when a blob arrives (TanStack's
// combine).
function combine(results: UseQueryResult<Blob>[]) {
  return {
    blobs: results.map((r) => r.data),
    loading: results.filter((r) => r.isFetching && r.data === undefined).length,
    failedAt: results.flatMap((r, i) => (r.isError && !r.isFetching ? [i] : [])),
  };
}

// The office's read of photographs (TYRE-152, spec D8). A photograph never
// changes, so a fetched one is never refetched, and a failure waits for
// Retry. Each object URL lives as long as the component's subscription:
// made when it subscribes and revoked when it unsubscribes, so a StrictMode
// remount makes fresh ones rather than reusing revoked ones. The same
// external-store shape as useOutbox, since an object URL is a resource the
// page holds, not React state.
export function usePhotoSources(ids: readonly string[], enabled: boolean): PhotoSources {
  const queryClient = useQueryClient();
  const { blobs, loading, failedAt } = useQueries({
    queries: ids.map((id) => ({
      queryKey: photoKey(id),
      queryFn: () => fetchPhoto(id),
      staleTime: Infinity,
      retry: false,
      enabled,
    })),
    combine,
  });

  // Photograph ids are UUIDs, so a space never appears in one.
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
  const sources = useSyncExternalStore(
    subscribe,
    () => held.current,
    () => NONE,
  );

  const failedIds = failedAt.map((i) => ids[i]);
  return {
    sources,
    loading,
    failed: failedIds.length,
    retry: () => {
      for (const id of failedIds) {
        void queryClient.refetchQueries({ queryKey: photoKey(id), exact: true });
      }
    },
  };
}
