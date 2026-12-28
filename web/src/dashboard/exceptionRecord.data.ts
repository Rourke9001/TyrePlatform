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
  unitPrefix,
} from "../fleet/unit/queryKeys";
import { useFormMutation } from "../fleet/useFormMutation";

function tenantKey(): string {
  return getDevTenantId() ?? "default";
}

export function useExceptionRecord(id: string) {
  return useQuery({
    queryKey: exceptionRecordKey(tenantKey(), id),
    queryFn: () => fetchException(id),
    retry: (failures, error) =>
      !(error instanceof ApiError && error.status === 404) && retryQuery(failures, error),
  });
}

export function useExceptionMove(id: string, onDone: () => void) {
  const queryClient = useQueryClient();
  const stale = [
    exceptionRecordKey(tenantKey(), id),
    ...dashboardRefreshKeys(tenantKey()),
    unitConditionPrefix(),
    unitPrefix(),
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
