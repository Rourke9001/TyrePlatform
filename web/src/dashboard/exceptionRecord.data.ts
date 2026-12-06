import { useQuery, useQueryClient } from "@tanstack/react-query";

import { ApiError, retryQuery } from "../api/apiError";
import { getDevTenantId } from "../api/devTenant";
import {
  acknowledgeException,
  assignException,
  closeException,
  fetchException,
  markExceptionActioned,
  type ExceptionRecord,
} from "../api/exceptions";
import {
  dashboardRefreshKeys,
  exceptionRecordKey,
  unitConditionPrefix,
} from "../fleet/unit/queryKeys";
import { useFormMutation } from "../fleet/useFormMutation";

// One exception record and its four moves (TYRE-243 D8, D9).

function tenantKey(): string {
  return getDevTenantId() ?? "default";
}

// A 404 answers the same next time: no such record in this fleet.
export function useExceptionRecord(id: string) {
  return useQuery({
    queryKey: exceptionRecordKey(tenantKey(), id),
    queryFn: () => fetchException(id),
    retry: (failures, error) =>
      !(error instanceof ApiError && error.status === 404) && retryQuery(failures, error),
  });
}

// After any move or refusal the page reads the record again (D9), and the
// list, the dashboard's count and the unit's condition go stale with it.
// useFormMutation invalidates on success only, so a refusal invalidates the
// same keys itself and rethrows, as useVoidInspection does for TY019: a
// second tap or a stale page then shows the record as it now stands.
// onDone runs after a move the server accepted, so the page can close its
// dialog.
export function useExceptionMove(id: string, onDone: () => void) {
  const queryClient = useQueryClient();
  const stale = [
    exceptionRecordKey(tenantKey(), id),
    ...dashboardRefreshKeys(tenantKey()),
    unitConditionPrefix(),
  ];
  function guarded<TVars>(call: (vars: TVars) => Promise<ExceptionRecord>) {
    return async (vars: TVars) => {
      try {
        return await call(vars);
      } catch (error) {
        if (error instanceof ApiError) {
          for (const queryKey of stale) void queryClient.invalidateQueries({ queryKey });
        }
        throw error;
      }
    };
  }
  return {
    acknowledge: useFormMutation<void, ExceptionRecord>({
      mutate: guarded(() => acknowledgeException(id)),
      invalidate: stale,
      onSuccess: onDone,
    }),
    action: useFormMutation<string | null, ExceptionRecord>({
      mutate: guarded((note: string | null) => markExceptionActioned(id, note)),
      invalidate: stale,
      onSuccess: onDone,
    }),
    close: useFormMutation<string, ExceptionRecord>({
      mutate: guarded((note: string) => closeException(id, note)),
      invalidate: stale,
      onSuccess: onDone,
    }),
    assign: useFormMutation<string | null, ExceptionRecord>({
      mutate: guarded((userId: string | null) => assignException(id, userId)),
      invalidate: stale,
      onSuccess: onDone,
    }),
  };
}
