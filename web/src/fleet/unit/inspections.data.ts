import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";

import { ApiError } from "../../api/apiError";
import { getDevTenantId } from "../../api/devTenant";
import { fetchUnitInspections, voidInspection, type InspectionDetail } from "../../api/inspections";
import { failureSoFar } from "../../api/answerOf";
import { useAsked } from "../../office/useAsked";
import { useFormMutation } from "../useFormMutation";
import { voidedLocally } from "./inspection.view";
import {
  dashboardRefreshKeys,
  unitConditionPrefix,
  unitInspectionPrefix,
  unitInspectionsKey,
  unitInspectionsPrefix,
  unitPrefix,
} from "./queryKeys";

export function useUnitInspections(unitId: string) {
  const queryKey = unitInspectionsKey(unitId);
  const list = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) => fetchUnitInspections(unitId, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextAfter,
  });
  const olderPage = list.isFetchingNextPage || list.isFetchNextPageError;
  const settled = !list.isFetchingNextPage;
  const { said, press, ask } = useAsked(
    olderPage ? failureSoFar({ ...list, error: settled ? list.error : null }) : null,
  );
  return {
    of: { what: "the past inspections", queryKey },
    read: olderPage ? { ...list, error: null, failureReason: null, failureCount: 0 } : list,
    older: {
      are: list.hasNextPage,
      asking: list.isFetchingNextPage,
      failure: said,
      press,
      ask: () => ask(() => list.fetchNextPage()),
    },
  };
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
      const kept = queryClient.getQueryCache().findAll({
        queryKey: unitInspectionPrefix(),
        predicate: ({ queryKey }) => queryKey[2] === inspectionId,
      });
      for (const { queryKey, state } of kept) {
        queryClient.setQueryData<InspectionDetail>(
          queryKey,
          (detail) => detail && { ...detail, inspection: voidedLocally(detail.inspection, reason) },
          { updatedAt: state.dataUpdatedAt },
        );
      }
    },
    invalidate: stale,
    onSuccess: onVoided,
  });
}
