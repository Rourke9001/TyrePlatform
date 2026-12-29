import { act, render, screen, waitFor } from "@testing-library/react";
import { onlineManager, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { usePhotoSources } from "../fleet/photos.data";
import { myTasksQuery, myTripQuery } from "../driver/driver.data";
import { bearerSession } from "../test/bearerSession";
import { respond } from "../test/fixtures";
import { plantSession } from "../test/librarySession";
import { apiGet } from "./client";
import { officeQueryClient } from "./queryClient";
import { SUBJECT_KEY } from "./token";

vi.mock("../auth/oidc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../auth/oidc")>()),
  renew: vi.fn(),
}));

function Trucks() {
  const { data, error } = useQuery({
    queryKey: ["trucks"],
    queryFn: () => apiGet<string[]>("/api/vehicles"),
    retryDelay: 0,
  });
  return (
    <>
      <p>{data?.join(", ") ?? "no rows"}</p>
      <p role="status">{error === null ? "" : "the read failed"}</p>
    </>
  );
}

function mount() {
  const client = officeQueryClient();
  render(
    <QueryClientProvider client={client}>
      <Trucks />
    </QueryClientProvider>,
  );
  return client;
}

afterEach(() => {
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("officeQueryClient", () => {
  it("keeps what was read for an hour", () => {
    expect(officeQueryClient().getDefaultOptions().queries?.gcTime).toBe(3_600_000);
  });

  it("keeps photos and the driver's own reads for five minutes", () => {
    function Photo() {
      usePhotoSources(["p1"], false);
      return null;
    }
    const client = officeQueryClient();
    render(
      <QueryClientProvider client={client}>
        <Photo />
      </QueryClientProvider>,
    );
    expect(client.getQueryCache().find({ queryKey: ["photo", "p1"] })?.gcTime).toBe(300_000);
    expect(myTasksQuery().gcTime).toBe(300_000);
    expect(myTripQuery().gcTime).toBe(300_000);
  });

  it("waits for a signal when the browser starts without one, and sends nothing", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const api = vi.fn(() => Promise.resolve(respond(200, ["SBX-H01"])));
    vi.stubGlobal("fetch", api);
    const client = mount();

    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(client.getQueryState(["trucks"])?.fetchStatus).toBe("paused");
    expect(api).not.toHaveBeenCalled();

    act(() => onlineManager.setOnline(true));
    expect(await screen.findByText("SBX-H01")).toBeInTheDocument();
  });
});

describe("a token that the API refuses", () => {
  async function signedIn(held: string, renewed: string) {
    bearerSession();
    plantSession({ accessToken: held, oid: "oid-a" });
    window.localStorage.setItem(SUBJECT_KEY, "oid-a");
    const oidc = await import("../auth/oidc");
    vi.mocked(oidc.renew).mockResolvedValue({
      accessToken: renewed,
      expiresAt: Date.now() + 3_600_000,
      subject: "oid-a",
    });
  }

  it("is renewed, and the rows come with no word about it", async () => {
    await signedIn("at-1", "at-2");
    const api = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(respond(401, { code: "unauthorized", message: "expired" }))
      .mockResolvedValue(respond(200, ["SBX-H01"]));
    vi.stubGlobal("fetch", api);
    mount();
    const words = new Set<string | null>();
    const watch = new MutationObserver(() => {
      words.add(screen.getByRole("status").textContent);
    });
    watch.observe(document.body, { childList: true, subtree: true, characterData: true });

    expect(await screen.findByText("SBX-H01")).toBeInTheDocument();
    watch.disconnect();
    expect([...words]).toEqual([""]);
    expect(api).toHaveBeenCalledTimes(2);
  });

  it("is said after two requests when the renewed one is refused too", async () => {
    await signedIn("at-3", "at-4");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const api = vi.fn(() =>
      Promise.resolve(respond(401, { code: "unauthorized", message: "expired" })),
    );
    vi.stubGlobal("fetch", api);
    mount();

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("the read failed"));
    expect(api).toHaveBeenCalledTimes(2);
  });
});
