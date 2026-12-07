import { useQuery } from "@tanstack/react-query";

import { ApiError, retryQuery } from "../../api/apiError";
import { getDevTenantId } from "../../api/devTenant";
import { fetchTyreHistory } from "../../api/tyres";
import { tyreHistoryKey } from "../unit/queryKeys";

// A 404 and a 400 answer the same next time: no such tyre, or an id that is
// not one (apiError.ts would retry the 400).
export function useTyreHistory(tyreId: string) {
  return useQuery({
    queryKey: tyreHistoryKey(getDevTenantId() ?? "default", tyreId),
    queryFn: () => fetchTyreHistory(tyreId),
    retry: (failures, error) =>
      !(error instanceof ApiError && (error.status === 404 || error.status === 400)) &&
      retryQuery(failures, error),
  });
}
