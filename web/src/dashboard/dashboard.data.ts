import { useQuery, useQueryClient } from "@tanstack/react-query";

import { askOnce } from "../api/answerOf";
import {
  fetchAtRisk,
  fetchDashboard,
  fetchExceptions,
  fetchSpares,
  type DashboardParams,
  type ExceptionsParams,
} from "../api/dashboard";
import { getDevTenantId } from "../api/devTenant";
import { fetchDepots } from "../api/units";
import {
  atRiskKey,
  dashboardKey,
  dashboardRefreshKeys,
  depotsKey,
  exceptionsKey,
  sparesKey,
} from "../fleet/unit/queryKeys";

const slowRead = { staleTime: 60_000, retry: askOnce };

function tenantKey(): string {
  return getDevTenantId() ?? "default";
}

export function useDashboard(params: DashboardParams) {
  return useQuery({
    queryKey: dashboardKey(tenantKey(), params),
    queryFn: () => fetchDashboard(params),
    ...slowRead,
  });
}

export function useRefreshDashboard(): () => void {
  const queryClient = useQueryClient();
  const key = tenantKey();
  return () => {
    for (const queryKey of dashboardRefreshKeys(key)) {
      void queryClient.invalidateQueries({ queryKey });
    }
  };
}

export function useSpares(depot?: string) {
  return useQuery({
    queryKey: sparesKey(tenantKey(), depot),
    queryFn: () => fetchSpares(depot),
    ...slowRead,
  });
}

export function useDepots() {
  return useQuery({ queryKey: depotsKey(tenantKey()), queryFn: () => fetchDepots() });
}

export function useDepotName(depot: string | undefined): string | undefined {
  const depots = useQuery({
    queryKey: depotsKey(tenantKey()),
    queryFn: () => fetchDepots(),
    enabled: depot !== undefined,
  });
  return depots.data?.find((d) => d.id === depot)?.name;
}

export function useExceptions(params: ExceptionsParams) {
  return useQuery({
    queryKey: exceptionsKey(tenantKey(), params),
    queryFn: () => fetchExceptions(params),
    ...slowRead,
  });
}

export function useAtRisk(depot?: string) {
  return useQuery({
    queryKey: atRiskKey(tenantKey(), depot),
    queryFn: () => fetchAtRisk(depot),
    ...slowRead,
  });
}
