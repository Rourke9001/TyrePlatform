import { describe, expect, it, vi } from "vitest";

import { testQueryClient } from "../test/fixtures";
import { withoutSignal } from "../test/withoutSignal";
import { fetchNow } from "./fetchNow";
import { officeQueryClient } from "./queryClient";

describe("fetchNow", () => {
  it("fetches an entry seeded with initialData that has never fetched, which refetchQueries skips", async () => {
    const client = testQueryClient();
    const queryFn = vi.fn(() => Promise.resolve("fresh"));
    await client.ensureQueryData({
      queryKey: ["k"],
      queryFn,
      initialData: "seed",
      staleTime: Infinity,
    });
    await client.refetchQueries({ queryKey: ["k"] });
    expect(queryFn).not.toHaveBeenCalled();

    await fetchNow(client, { queryKey: ["k"], queryFn });

    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(client.getQueryData(["k"])).toBe("fresh");
  });

  it("keeps the copy when the fetch fails, and does not reject", async () => {
    const client = testQueryClient();
    client.setQueryData(["k"], "copy");

    await expect(
      fetchNow(client, { queryKey: ["k"], queryFn: () => Promise.reject(new Error("no signal")) }),
    ).resolves.toBeUndefined();

    expect(client.getQueryData(["k"])).toBe("copy");
    expect(client.getQueryState(["k"])?.status).toBe("error");
  });

  it("asks again for a copy from the future, as after a clock that went back", async () => {
    const client = testQueryClient();
    client.setQueryData(["k"], "copy", { updatedAt: Date.now() + 3_600_000 });

    await fetchNow(client, { queryKey: ["k"], queryFn: () => Promise.resolve("fresh") });

    expect(client.getQueryData(["k"])).toBe("fresh");
  });

  it("asks once, whatever the app's own rule for a failed read", async () => {
    const queryFn = vi.fn(() => Promise.reject(new TypeError("Failed to fetch")));

    await fetchNow(officeQueryClient(), { queryKey: ["k"], queryFn });

    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it("does not wait on a read that is already waiting for signal", async () => {
    const client = testQueryClient();
    client.setQueryData(["k"], "copy");
    const queryFn = () => Promise.reject<string>(new TypeError("Failed to fetch"));
    await withoutSignal(async () => {
      const waiting = client.query({ queryKey: ["k"], queryFn, retry: 1 });
      waiting.catch(() => undefined);
      await vi.waitFor(() => expect(client.getQueryState(["k"])?.fetchStatus).toBe("paused"));

      await expect(fetchNow(client, { queryKey: ["k"], queryFn })).resolves.toBeUndefined();
      expect(client.getQueryData(["k"])).toBe("copy");
    });
  });
});
