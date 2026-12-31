import { useCallback, useMemo, useSyncExternalStore } from "react";

import { breakpoint } from "../theme/tokens";

export const PHONE_QUERY = `(max-width: ${breakpoint.phone}px)`;
export const LOW_QUERY = "(max-height: 350px)";

export function useMediaQuery(query: string): boolean {
  const list = useMemo(() => window.matchMedia(query), [query]);
  const subscribe = useCallback(
    (changed: () => void) => {
      list.addEventListener("change", changed);
      return () => list.removeEventListener("change", changed);
    },
    [list],
  );
  return useSyncExternalStore(
    subscribe,
    () => list.matches,
    () => false,
  );
}

export function usePhone(): boolean {
  return useMediaQuery(PHONE_QUERY);
}

export function useLowWindow(): boolean {
  return useMediaQuery(LOW_QUERY);
}
