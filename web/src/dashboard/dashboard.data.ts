import { useQuery, useQueryClient } from "@tanstack/react-query";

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

function tenantKey(): string {
  return getDevTenantId() ?? "default";
}

export function useDashboard(params: DashboardParams) {
  return useQuery({
    queryKey: dashboardKey(tenantKey(), params),
    queryFn: () => fetchDashboard(params),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: 0,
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
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: 0,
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
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: 0,
  });
}

export function useAtRisk(depot?: string) {
  return useQuery({
    queryKey: atRiskKey(tenantKey(), depot),
    queryFn: () => fetchAtRisk(depot),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: 0,
  });
}
