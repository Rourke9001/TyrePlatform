import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";

import { ApiError, retryQuery } from "../../api/apiError";
import { getDevTenantId } from "../../api/devTenant";
import {
  fetchUnitCondition,
  fetchUnitInspection,
  fetchUnitInspections,
  voidInspection,
  type InspectionDetail,
} from "../../api/inspections";
import { useFormMutation } from "../useFormMutation";
import { voidedLocally } from "./inspection.view";
import {
  dashboardRefreshKeys,
  unitConditionKey,
  unitConditionPrefix,
  unitInspectionKey,
  unitInspectionPrefix,
  unitInspectionsKey,
  unitInspectionsPrefix,
  unitPrefix,
} from "./queryKeys";

export function useUnitInspections(unitId: string) {
  return useInfiniteQuery({
    queryKey: unitInspectionsKey(unitId),
    queryFn: ({ pageParam }) => fetchUnitInspections(unitId, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextAfter,
  });
}

export function useUnitInspection(unitId: string, inspectionId: string) {
  return useQuery({
    queryKey: unitInspectionKey(unitId, inspectionId),
    queryFn: () => fetchUnitInspection(unitId, inspectionId),
    retry: (failures, error) =>
      !(error instanceof ApiError && error.status === 404) && retryQuery(failures, error),
  });
}

export function useUnitCondition(unitId: string) {
  return useQuery({
    queryKey: unitConditionKey(unitId),
    queryFn: () => fetchUnitCondition(unitId),
    refetchOnWindowFocus: false,
  });
}

export function useVoidInspection(inspectionId: string, onVoided: () => void) {
  const queryClient = useQueryClient();
  const tenantKey = getDevTenantId() ?? "default";
  const stale = [
    unitInspectionsPrefix(),
    unitInspectionPrefix(),
    unitPrefix(),
    unitConditionPrefix(),
    ...dashboardRefreshKeys(tenantKey),
  ];
  return useFormMutation<string, void>({
    mutate: async (reason) => {
      try {
        await voidInspection(inspectionId, reason);
      } catch (error) {
        if (error instanceof ApiError && error.code === "TY019") {
          for (const queryKey of stale) void queryClient.invalidateQueries({ queryKey });
        }
        throw error;
      }
      queryClient.setQueriesData<InspectionDetail>(
        {
          queryKey: unitInspectionPrefix(),
          predicate: (query) => query.queryKey[2] === inspectionId,
        },
        (detail) =>
          detail === undefined
            ? detail
            : { ...detail, inspection: voidedLocally(detail.inspection, reason) },
      );
    },
    invalidate: stale,
    onSuccess: onVoided,
  });
}
