import type { QueryClient } from "@tanstack/react-query";

import { firstPageReads } from "../office/reads";

export function readTheFirstPage(client: QueryClient): { stillFresh: () => string[] } {
  const keys = firstPageReads().map((key) => [...key, "read"]);
  for (const key of keys) client.setQueryData(key, "just read");
  return {
    stillFresh: () =>
      keys.filter((key) => !client.getQueryState(key)?.isInvalidated).map(([name]) => String(name)),
  };
}
