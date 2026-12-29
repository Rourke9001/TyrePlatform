import type { QueryClient, QueryExecuteOptions } from "@tanstack/react-query";

export function fetchNow<T>(client: QueryClient, options: QueryExecuteOptions<T>): Promise<void> {
  const { queryKey } = options;
  void client.invalidateQueries({ queryKey, exact: true, refetchType: "none" });
  const settled = client.query({ ...options, staleTime: 0, retry: false }).then(
    () => undefined,
    () => undefined,
  );
  if (client.getQueryState(queryKey)?.fetchStatus === "paused") return Promise.resolve();
  return settled;
}
