import { useQuery } from "@tanstack/react-query";

import { getDevTenantId } from "../../api/devTenant";
import { fetchTyreHistory } from "../../api/tyres";
import { tyreHistoryKey } from "../unit/queryKeys";

export function useTyreHistory(tyreId: string) {
  return useQuery({
    queryKey: tyreHistoryKey(getDevTenantId() ?? "default", tyreId),
    queryFn: () => fetchTyreHistory(tyreId),
  });
}
