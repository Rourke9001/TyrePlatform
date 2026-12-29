import type { QueryClient } from "@tanstack/react-query";
import { act, waitFor } from "@testing-library/react";
import { expect } from "vitest";

export async function readFailed(client: QueryClient): Promise<void> {
  await waitFor(() => {
    const reads = client.getQueryCache().getAll();
    expect(reads.map((read) => read.state.status)).toContain("error");
    expect(client.isFetching()).toBe(0);
  });
  await act(() => new Promise((resolve) => setTimeout(resolve)));
}
