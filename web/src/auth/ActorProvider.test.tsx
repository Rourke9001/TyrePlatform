import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";

import { ApiError } from "../api/apiError";
import { officeQueryClient } from "../api/queryClient";
import { SUBJECT_KEY } from "../api/token";
import { ActorProvider } from "./ActorProvider";
import { AuthGate } from "./AuthGate";
import { useActor, useGateFailure } from "./actorContext";
import { fetchMe, type Me } from "./me";
import { me } from "../test/fixtures";

vi.mock("./me", () => ({ fetchMe: vi.fn() }));
vi.mock("./oidc", () => ({
  signIn: vi.fn(() => new Promise(() => undefined)),
  completeSignIn: vi.fn(),
  renew: vi.fn(),
  signOut: vi.fn(),
}));

const fetchMeMock = vi.mocked(fetchMe);

function Probe() {
  return <p>failure: {String(useGateFailure())}</p>;
}

function mount() {
  const client = officeQueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <ActorProvider>
        <Probe />
        <AuthGate>
          <p>the routes</p>
        </AuthGate>
      </ActorProvider>
    </QueryClientProvider>,
  );
  return { client, ...view };
}

beforeEach(() => {
  window.localStorage.setItem("tyre.dev.auth", "bearer");
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("ActorProvider failure", () => {
  it("names signed-out for a 401 and asks only once", async () => {
    fetchMeMock.mockRejectedValue(new ApiError(401, "x", "unauthorized"));
    mount();
    expect(await screen.findByText("failure: signed-out")).toBeInTheDocument();
    expect(fetchMeMock).toHaveBeenCalledTimes(1);
  });

  it("names not-set-up for a 403 forbidden and asks only once", async () => {
    fetchMeMock.mockRejectedValue(new ApiError(403, "x", "forbidden"));
    mount();
    expect(await screen.findByText("failure: not-set-up")).toBeInTheDocument();
    expect(fetchMeMock).toHaveBeenCalledTimes(1);
  });

  it("does not retry an unavailable sign-in", async () => {
    fetchMeMock.mockRejectedValue(new ApiError(503, "x", "auth_unavailable"));
    const { client } = mount();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.getByText("failure: null")).toBeInTheDocument();
    expect(fetchMeMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the sign-in screen when a later refetch fails with a network error", async () => {
    fetchMeMock.mockRejectedValueOnce(new ApiError(401, "x", "unauthorized"));
    const { client } = mount();
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();

    vi.useFakeTimers();
    fetchMeMock.mockRejectedValue(new TypeError("Failed to fetch"));
    void client.refetchQueries({ queryKey: ["me"] });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchMeMock).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.queryByText("the routes")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(fetchMeMock).toHaveBeenCalledTimes(5);
    expect(client.getQueryCache().findAll({ queryKey: ["me"] })[0]?.state.status).toBe("error");
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.queryByText("the routes")).toBeNull();
  });

  it("lets the routes through once /api/me returns data", async () => {
    fetchMeMock.mockRejectedValueOnce(new ApiError(401, "x", "unauthorized"));
    const { client } = mount();
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    fetchMeMock.mockResolvedValue(me());
    await act(async () => {
      await client.refetchQueries({ queryKey: ["me"] });
    });
    expect(await screen.findByText("the routes")).toBeInTheDocument();
  });
});

describe("whose rows are on this page", () => {
  const PLANNER = { userId: "u-a", tenantId: "t-a", role: "DEPOT_MANAGER", depots: ["d1", "d2"] };
  const rowsOf = vi.fn<() => Promise<string>>();

  function Rows() {
    const { data } = useQuery({ queryKey: ["units"], queryFn: rowsOf, staleTime: Infinity });
    return (
      <p>
        {useActor()?.displayName ?? "nobody"}: {data ?? "no rows"}
      </p>
    );
  }

  async function signedInAsA() {
    window.localStorage.setItem(SUBJECT_KEY, "oid-a");
    fetchMeMock.mockResolvedValue(me({ ...PLANNER, displayName: "A" }));
    rowsOf.mockResolvedValue("A's rows");
    const client = officeQueryClient();
    client.setQueryData(["tyres"], "A's tyres");
    client.setQueryData(["capture-context", "default", "v1"], "A's vehicle");
    render(
      <QueryClientProvider client={client}>
        <ActorProvider>
          <Rows />
        </ActorProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("A: A's rows")).toBeInTheDocument();
    expect(fetchMeMock).toHaveBeenCalledTimes(1);
    expect(rowsOf).toHaveBeenCalledTimes(1);
    return client;
  }

  function anotherTabWrites(subject: string | null) {
    const oldValue = window.localStorage.getItem(SUBJECT_KEY);
    if (subject === null) window.localStorage.removeItem(SUBJECT_KEY);
    else window.localStorage.setItem(SUBJECT_KEY, subject);
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", { key: SUBJECT_KEY, oldValue, newValue: subject }),
      );
    });
  }

  const settled = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

  let client: Awaited<ReturnType<typeof signedInAsA>>;

  async function meAnswers(now: Partial<Me>) {
    fetchMeMock.mockResolvedValue(me({ ...PLANNER, displayName: "A", ...now }));
    rowsOf.mockResolvedValue("the newer rows");
    await act(() => client.refetchQueries({ queryKey: ["me"] }));
    await settled();
  }

  beforeEach(async () => {
    rowsOf.mockReset();
    client = await signedInAsA();
  });

  it("throws the first person's rows away when another tab signs in as somebody else", async () => {
    fetchMeMock.mockResolvedValue(me({ ...PLANNER, userId: "u-b", displayName: "B" }));
    rowsOf.mockResolvedValue("B's rows");

    anotherTabWrites("oid-b");

    expect(client.getQueryData(["tyres"])).toBeUndefined();
    await waitFor(() => expect(screen.queryByText(/A's rows/)).toBeNull());
    expect(await screen.findByText("B: B's rows")).toBeInTheDocument();
    await settled();
    expect(fetchMeMock).toHaveBeenCalledTimes(2);
    expect(rowsOf).toHaveBeenCalledTimes(2);
  });

  it("changes nothing when another tab signs out, or signs in as the same person", async () => {
    anotherTabWrites(null);
    anotherTabWrites("oid-a");
    await settled();

    expect(screen.getByText("A: A's rows")).toBeInTheDocument();
    expect(client.getQueryData(["tyres"])).toBe("A's tyres");
    expect(fetchMeMock).toHaveBeenCalledTimes(1);
    expect(rowsOf).toHaveBeenCalledTimes(1);
  });

  it.each<[string, Partial<Me>]>([
    ["person", { userId: "u-b" }],
    ["tenant", { tenantId: "t-b" }],
    ["role", { role: "TECHNICIAN" }],
    ["scope", { scope: "DEPOT" }],
    ["list of depots", { depots: ["d1"] }],
  ])("throws the rows away when /api/me answers with another %s", async (_, now) => {
    await meAnswers(now);

    await waitFor(() => expect(screen.getByText("A: the newer rows")).toBeInTheDocument());
    expect(client.getQueryData(["tyres"])).toBeUndefined();
    expect(fetchMeMock).toHaveBeenCalledTimes(2);
    expect(rowsOf).toHaveBeenCalledTimes(2);
  });

  it("keeps the rows when the same depots come in another order", async () => {
    await meAnswers({ depots: ["d2", "d1"] });

    expect(screen.getByText("A: A's rows")).toBeInTheDocument();
    expect(client.getQueryData(["tyres"])).toBe("A's tyres");
    expect(rowsOf).toHaveBeenCalledTimes(1);
  });

  it("keeps a driver's own copy of a vehicle through a change of depots, to be read again", async () => {
    const vehicle = ["capture-context", "default", "v1"];
    await meAnswers({ depots: ["d1"] });

    expect(client.getQueryData(vehicle)).toBe("A's vehicle");
    expect(client.getQueryState(vehicle)?.isInvalidated).toBe(true);
  });

  it("does not keep that copy for another person", async () => {
    await meAnswers({ userId: "u-b" });

    expect(client.getQueryData(["capture-context", "default", "v1"])).toBeUndefined();
  });
});
