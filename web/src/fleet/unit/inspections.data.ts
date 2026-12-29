import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";

import { ApiError } from "../../api/apiError";
import { fetchUnitInspections, voidInspection, type InspectionDetail } from "../../api/inspections";
import { useFailure } from "../../api/useFailure";
import { firstPageReads } from "../../office/reads";
import { useAsked } from "../../office/useAsked";
import { useFormMutation } from "../useFormMutation";
import { voidedLocally } from "./inspection.view";
import {
  unitConditionPrefix,
  unitInspectionPrefix,
  unitInspectionsKey,
  unitInspectionsPrefix,
  unitPrefix,
} from "./queryKeys";

const olderPageErrors = new WeakSet<Error>();

export function useUnitInspections(unitId: string) {
  const client = useQueryClient();
  const queryKey = unitInspectionsKey(unitId);
  const list = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) =>
      fetchUnitInspections(unitId, pageParam).catch((error: Error) => {
        const asked = client.getQueryState(queryKey)?.fetchMeta?.fetchMore;
        if (asked?.direction === "forward") olderPageErrors.add(error);
        throw error;
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextAfter,
  });
  const failure = useFailure(list);
  const ofOlderPage = failure !== null && olderPageErrors.has(failure);
  const { press, ask } = useAsked(ofOlderPage ? failure : null);
  return {
    of: { what: "the past inspections", queryKey },
    read: ofOlderPage ? { ...list, error: null, failureReason: null, failureCount: 0 } : list,
    older: {
      are: list.hasNextPage,
      asking: list.isFetchingNextPage || (list.isPaused && ofOlderPage),
      failure: ofOlderPage ? failure : null,
      press,
      ask: () => ask(() => list.fetchNextPage()),
    },
  };
}

export function useVoidInspection(inspectionId: string, onVoided: () => void) {
  const queryClient = useQueryClient();
  const changed = [
    unitInspectionsPrefix(),
    unitInspectionPrefix(),
    unitPrefix(),
    unitConditionPrefix(),
  ];
  return useFormMutation<string, void>({
    mutate: async (reason) => {
      try {
        await voidInspection(inspectionId, reason);
      } catch (error) {
        if (error instanceof ApiError && error.code === "TY019") {
          for (const queryKey of [...changed, ...firstPageReads()]) {
            void queryClient.invalidateQueries({ queryKey });
          }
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
    invalidate: changed,
    onSuccess: onVoided,
  });
}
