import type { QueryClient, QueryExecuteOptions } from "@tanstack/react-query";

export function fetchNow<T>(client: QueryClient, options: QueryExecuteOptions<T>): Promise<void> {
  const settled = client.query({ ...options, staleTime: 0 }).then(
    () => undefined,
    () => undefined,
  );
  if (client.getQueryState(options.queryKey)?.fetchStatus === "paused") return Promise.resolve();
  return settled;
}
