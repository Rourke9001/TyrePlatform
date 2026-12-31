import { QueryClient } from "@tanstack/react-query";

import { askAgain } from "./answerOf";
import { followSignal } from "./followSignal";

const MINUTE = 60_000;
export const FIVE_MINUTES = 5 * MINUTE;
const ONE_HOUR = 60 * MINUTE;

export function officeQueryClient(): QueryClient {
  followSignal();
  return new QueryClient({
    defaultOptions: {
      queries: { networkMode: "offlineFirst", retry: askAgain, gcTime: ONE_HOUR },
    },
  });
}
