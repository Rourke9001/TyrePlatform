import { useQueryClient } from "@tanstack/react-query";

import { ApiError } from "../api/apiError";
import { getDevTenantId } from "../api/devTenant";
import {
  acknowledgeException,
  assignException,
  closeException,
  markExceptionActioned,
  type ExceptionRecord,
} from "../api/exceptions";
import { exceptionRecordKey, unitConditionPrefix, unitPrefix } from "../fleet/unit/queryKeys";
import { useFormMutation } from "../fleet/useFormMutation";
import { firstPageReads } from "../office/reads";

function tenantKey(): string {
  return getDevTenantId() ?? "default";
}

export function useExceptionMove(id: string, onDone: () => void) {
  const queryClient = useQueryClient();
  const changed = [exceptionRecordKey(tenantKey(), id), unitConditionPrefix(), unitPrefix()];
  function guarded<TVars>(call: (vars: TVars) => Promise<ExceptionRecord>) {
    return async (vars: TVars) => {
      try {
        return await call(vars);
      } catch (error) {
        if (error instanceof ApiError) {
          for (const queryKey of [...changed, ...firstPageReads()]) {
            void queryClient.invalidateQueries({ queryKey });
          }
        }
        throw error;
      }
    };
  }
  return {
    acknowledge: useFormMutation<void, ExceptionRecord>({
      mutate: guarded(() => acknowledgeException(id)),
      invalidate: changed,
      onSuccess: onDone,
    }),
    action: useFormMutation<string | null, ExceptionRecord>({
      mutate: guarded((note: string | null) => markExceptionActioned(id, note)),
      invalidate: changed,
      onSuccess: onDone,
    }),
    close: useFormMutation<string, ExceptionRecord>({
      mutate: guarded((note: string) => closeException(id, note)),
      invalidate: changed,
      onSuccess: onDone,
    }),
    assign: useFormMutation<string | null, ExceptionRecord>({
      mutate: guarded((userId: string | null) => assignException(id, userId)),
      invalidate: changed,
      onSuccess: onDone,
    }),
  };
}
