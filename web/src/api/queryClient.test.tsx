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

  it("asks once when the browser starts without a signal, and waits for it only after that", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const api = vi.fn(() => Promise.reject<Response>(new TypeError("Failed to fetch")));
    vi.stubGlobal("fetch", api);
    const client = mount();

    await waitFor(() => expect(client.getQueryState(["trucks"])?.fetchStatus).toBe("paused"));
    expect(api).toHaveBeenCalledTimes(1);

    api.mockResolvedValue(respond(200, ["SBX-H01"]));
    act(() => onlineManager.setOnline(true));
    expect(await screen.findByText("SBX-H01")).toBeInTheDocument();
  });

  it("reads all the same when the browser is wrong about the signal", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(respond(200, ["SBX-H01"]))),
    );
    mount();
    expect(await screen.findByText("SBX-H01")).toBeInTheDocument();
    expect(onlineManager.isOnline()).toBe(false);
  });

  describe("a request that is lost while the browser is wrong about the signal", () => {
    async function lostOnce(whenAsked: () => Promise<Response>) {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      const api = vi
        .fn<(input: string) => Promise<Response>>()
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockImplementation((input) =>
          input === "/config.json" ? whenAsked() : Promise.resolve(respond(200, ["SBX-H01"])),
        );
      vi.stubGlobal("fetch", api);
      const client = mount();
      await waitFor(() => expect(client.getQueryState(["trucks"])?.fetchStatus).toBe("paused"));
      return api;
    }
    const answers = () => Promise.resolve(respond(200, {}));

    it("comes by itself within ten seconds", async () => {
      await lostOnce(answers);
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(await screen.findByText("SBX-H01")).toBeInTheDocument();
    });

    it("comes at once when the person comes back to the window", async () => {
      const api = await lostOnce(answers);
      const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(api).toHaveBeenCalledTimes(1);
      visibility.mockReturnValue("visible");
      act(() => void window.dispatchEvent(new Event("visibilitychange")));
      expect(await screen.findByText("SBX-H01")).toBeInTheDocument();
    });

    it("waits, and asks for the rows no more, while nothing answers", async () => {
      const api = await lostOnce(() => Promise.reject(new TypeError("Failed to fetch")));
      await act(() => vi.advanceTimersByTimeAsync(35_000));
      expect(api.mock.calls.filter(([input]) => input !== "/config.json")).toHaveLength(1);
      expect(api.mock.calls.filter(([input]) => input === "/config.json")).toHaveLength(3);
      expect(screen.getByText("no rows")).toBeInTheDocument();
    });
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
