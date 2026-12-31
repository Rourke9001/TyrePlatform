import { useMutation, useQueryClient, type QueryKey } from "@tanstack/react-query";

import { firstPageReads } from "../office/reads";

export interface UseFormMutationOptions<TVars, TResult> {
  mutate: (vars: TVars) => Promise<TResult>;
  invalidate: QueryKey[];
  onSuccess?: (result: TResult) => void;
  onError?: (error: Error, vars: TVars) => void;
}

export interface UseFormMutationResult<TVars, TResult> {
  submit: (vars: TVars) => void;
  isPending: boolean;
  isSuccess: boolean;
  error: unknown;
  result: TResult | null;
  reset: () => void;
}

export function useFormMutation<TVars, TResult>(
  options: UseFormMutationOptions<TVars, TResult>,
): UseFormMutationResult<TVars, TResult> {
  const queryClient = useQueryClient();

  const mutation = useMutation({
    mutationFn: options.mutate,
    networkMode: "always",
    onSuccess: (result) => {
      for (const key of [...options.invalidate, ...firstPageReads()]) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
      options.onSuccess?.(result);
    },
    onError: options.onError,
  });

  return {
    submit: (vars: TVars) => {
      if (mutation.isPending) return;
      mutation.mutate(vars);
    },
    isPending: mutation.isPending,
    isSuccess: mutation.isSuccess,
    error: mutation.error,
    result: mutation.data ?? null,
    reset: () => {
      if (mutation.isPending) return;
      mutation.reset();
    },
  };
}
