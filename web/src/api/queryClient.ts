import { onlineManager, QueryClient } from "@tanstack/react-query";

import { askAgain } from "./answerOf";

const MINUTE = 60_000;
export const FIVE_MINUTES = 5 * MINUTE;
const ONE_HOUR = 60 * MINUTE;

export function officeQueryClient(): QueryClient {
  // TanStack Query assumes a signal until the browser reports a change.
  onlineManager.setOnline(navigator.onLine);
  return new QueryClient({
    defaultOptions: { queries: { retry: askAgain, gcTime: ONE_HOUR } },
  });
}
