import { useQuery } from "@tanstack/react-query";

import { ApiError, retryQuery } from "../../api/apiError";
import { getDevTenantId } from "../../api/devTenant";
import { fetchTyreHistory } from "../../api/tyres";
import { tyreHistoryKey } from "../unit/queryKeys";

export function useTyreHistory(tyreId: string) {
  return useQuery({
    queryKey: tyreHistoryKey(getDevTenantId() ?? "default", tyreId),
    queryFn: () => fetchTyreHistory(tyreId),
    retry: (failures, error) =>
      !(error instanceof ApiError && (error.status === 404 || error.status === 400)) &&
      retryQuery(failures, error),
  });
}
