import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider, focusManager } from "@tanstack/react-query";
import { lazy, Suspense, type ReactElement } from "react";
import { Link, MemoryRouter, Route, Routes, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SpareRow } from "../api/dashboard";
import { getDevTenantId } from "../api/devTenant";
import { ActorContext } from "../auth/actorContext";
import { PageReads } from "../office/PageReads";
import {
  dashboardBody,
  onboardingProgress,
  renderWithActor,
  requestedUrl,
  respond,
  signedInAs,
  spareRow,
} from "../test/fixtures";
import { fakeServer, held, ok, refuse } from "../test/fakeServer";
import { expectNoLegalClaim } from "../test/spoken";
import Dashboard from "./Dashboard";
import { PERIOD_SETTLE_MS } from "./dashboardParams";

function renderWithDefaultRetries(ui: ReactElement) {
  const client = new QueryClient();
  return render(
    <ActorContext.Provider value={signedInAs({ capabilities: ["ViewFleet"] })}>
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <PageReads>{ui}</PageReads>
        </MemoryRouter>
      </QueryClientProvider>
    </ActorContext.Provider>,
  );
}

function stubApi(body = dashboardBody()) {
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = requestedUrl(input);
    if (url.startsWith("/api/dashboard")) return Promise.resolve(respond(200, body));
    if (url.startsWith("/api/spares")) {
      return Promise.resolve(
        respond(200, { scope: body.scope, judgedAt: "TENANT_TODAY", spares: [] }),
      );
    }
    if (url.startsWith("/api/depots")) {
      return Promise.resolve(respond(200, [{ id: "d1", name: "Johannesburg", type: "DEPOT" }]));
    }
    if (url === "/api/onboarding-progress") {
      return Promise.resolve(respond(200, onboardingProgress()));
    }
    return Promise.resolve(respond(404, { code: "not_found", message: "no" }));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function calls(prefix: string): string[] {
  return vi
    .mocked(fetch)
    .mock.calls.map((c) => requestedUrl(c[0]))
    .filter((u) => u.startsWith(prefix));
}

const technician = { role: "TECHNICIAN", depots: ["d1", "d2", "r1"], scope: "DEPOT" };

const tenantWideTechnician = { role: "TECHNICIAN", depots: ["d1"], scope: "TENANT" };
const depotScopedController = { role: "CONTROLLER", depots: ["d1"], scope: "DEPOT" };
const depotScopedManager = { role: "DEPOT_MANAGER", depots: ["d1"], scope: "DEPOT" };
const unassignedTechnician = { role: "TECHNICIAN", depots: [], scope: "DEPOT" };

function wireBody(overrides: Parameters<typeof dashboardBody>[0], tenantOnly: boolean) {
  const body = dashboardBody(overrides);
  const { running, spare } = body.valueAtRisk;
  return {
    ...body,
    inflationCompliance: tenantOnly
      ? {
          judgedAt: "PERIOD",
          from: null,
          to: null,
          windowDays: null,
          unavailable: "TENANT_ONLY",
          bands: [],
        }
      : body.inflationCompliance,
    ...(body.moneyVisible
      ? {}
      : {
          valueAtRisk: {
            ...body.valueAtRisk,
            running: { ...running, casingValueAtRisk: null },
            spare: { ...spare, casingValueAtRisk: null },
          },
          estate: { ...body.estate, treadValue: null, casingValue: null, totalValue: null },
        }),
  };
}

const tenantDepots = [
  { id: "d1", name: "Johannesburg", type: "DEPOT" },
  { id: "d2", name: "Durban", type: "STORE" },
  { id: "d3", name: "Cape Town", type: "DEPOT" },
  { id: "r1", name: "Retreaders", type: "RETREADER" },
];

function stubDepotScopedApi({ depotScoped = true, depotCount = 3, depots = tenantDepots } = {}) {
  const fetchMock = stubApi();
  const scope = depotScoped
    ? { level: "DEPOTS", depotCount, depot: null }
    : { level: "TENANT", depotCount: 0, depot: null };
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = requestedUrl(input);
    if (url === "/api/dashboard") {
      return Promise.resolve(respond(200, wireBody({ scope, moneyVisible: false }, depotScoped)));
    }
    if (url.startsWith("/api/dashboard?depot=")) {
      return Promise.resolve(
        respond(
          200,
          wireBody(
            { scope: { level: "DEPOT", depotCount: 1, depot: "d1" }, moneyVisible: false },
            true,
          ),
        ),
      );
    }
    if (url.startsWith("/api/depots")) return Promise.resolve(respond(200, depots));
    return Promise.resolve(respond(200, { scope, judgedAt: "TENANT_TODAY", spares: [] }));
  });
}

function pastSettle(): Promise<void> {
  return act(() => new Promise<void>((resolve) => setTimeout(resolve, PERIOD_SETTLE_MS + 200)));
}

function stubFailedDepots() {
  const fetchMock = stubApi();
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = requestedUrl(input);
    if (url.startsWith("/api/depots")) {
      return Promise.resolve(respond(500, { code: "internal", message: "no" }));
    }
    if (url.startsWith("/api/dashboard")) return Promise.resolve(respond(200, dashboardBody()));
    return Promise.resolve(
      respond(200, { scope: dashboardBody().scope, judgedAt: "TENANT_TODAY", spares: [] }),
    );
  });
}

const depotPicker = () => screen.getByRole("combobox", { name: "Depot" });

async function expectPickerOffers(names: string[]) {
  await waitFor(() =>
    expect(
      within(depotPicker())
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(names),
  );
}

function slowPage() {
  let open!: () => void;
  const loaded = new Promise<void>((resolve) => {
    open = resolve;
  });
  const Page = lazy(() => loaded.then(() => ({ default: () => <p>Slow page</p> })));
  return {
    Page,
    open: () =>
      act(async () => {
        open();
        await loaded;
      }),
  };
}

function Back() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => void navigate(-1)}>
      Back
    </button>
  );
}

beforeEach(() => {
  stubApi();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Dashboard", () => {
  it("renders the hero and the as-at instant from one call", async () => {
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet", "ViewValuation"],
      withRouter: true,
    });
    expect(await screen.findByText("R16,537.50")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Dashboard" })).toBeInTheDocument();
    expect(
      screen.getByText(/^As at 22 Sept? 2026 09:10, Africa\/Johannesburg$/),
    ).toBeInTheDocument();
    expect(calls("/api/dashboard")).toHaveLength(1);
    expectNoLegalClaim(document.body);
  });

  it("reads the figures and the spares again when Refresh is pressed", async () => {
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet", "ViewValuation"],
      withRouter: true,
    });
    await screen.findByText("R16,537.50");
    await waitFor(() => expect(calls("/api/spares")).toHaveLength(1));
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(calls("/api/dashboard")).toHaveLength(2));
    await waitFor(() => expect(calls("/api/spares")).toHaveLength(2));
  });

  it.each([
    ["not at all while the figures are under a minute old", 59_000, 1],
    ["once when they are older than that", 61_000, 2],
  ])("reads again when the window comes back: %s", async (_, age, times) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet", "ViewValuation"],
      withRouter: true,
    });
    await screen.findByText("R16,537.50");
    await waitFor(() => expect(calls("/api/spares")).toHaveLength(1));
    vi.setSystemTime(Date.now() + age);
    try {
      act(() => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
      expect(calls("/api/dashboard")).toHaveLength(times);
      expect(calls("/api/spares")).toHaveLength(times);
    } finally {
      focusManager.setFocused(undefined);
    }
  });

  it("does not retry a failed load", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    renderWithDefaultRetries(<Dashboard />);
    expect(await screen.findByRole("alert")).toHaveTextContent("We could not load the dashboard.");
    expect(calls("/api/dashboard")).toHaveLength(1);
  });

  it("sends the depot from the URL", async () => {
    stubApi(wireBody({ scope: { level: "DEPOT", depotCount: 1, depot: "d1" } }, true));
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet", "ViewValuation"],
      withRouter: true,
      initialEntries: ["/?depot=d1"],
    });
    await screen.findByText("R16,537.50");
    expect(calls("/api/dashboard")).toContain("/api/dashboard?depot=d1");
    await waitFor(() => expect(calls("/api/spares")).toContain("/api/spares?depot=d1"));
    expect(
      screen.getByText("Tenant-wide only. Clear the depot filter to see it."),
    ).toBeInTheDocument();
  });

  it("says the depots are loading, never a blank picker", async () => {
    const fetchMock = stubApi();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = requestedUrl(input);
      if (url.startsWith("/api/depots")) return new Promise<Response>(() => undefined);
      if (url.startsWith("/api/dashboard")) return Promise.resolve(respond(200, dashboardBody()));
      return Promise.resolve(
        respond(200, { scope: dashboardBody().scope, judgedAt: "TENANT_TODAY", spares: [] }),
      );
    });
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet"],
      withRouter: true,
      initialEntries: ["/?depot=d1"],
    });
    expect(depotPicker()).toHaveDisplayValue("Loading depots");
    await expectPickerOffers(["Loading depots"]);
    await screen.findByText("R16,537.50");
  });

  it.each([["/"], ["/?depot=d1"]])(
    "says the depots did not load at %s, and the dashboard still renders",
    async (entry) => {
      stubFailedDepots();
      renderWithActor(<Dashboard />, {
        capabilities: ["ViewFleet"],
        withRouter: true,
        initialEntries: [entry],
      });
      await screen.findByText("R16,537.50");
      expect(await screen.findByText("We could not load the depots.")).toBeInTheDocument();
    },
  );

  it("offers every depot again when the depots did not load on a depot view", async () => {
    const user = userEvent.setup();
    stubFailedDepots();
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet"],
      withRouter: true,
      initialEntries: ["/?depot=d1"],
    });
    await screen.findByText("We could not load the depots.");
    expect(depotPicker()).toHaveDisplayValue("Depot not listed");
    await expectPickerOffers(["All depots", "Depot not listed"]);
    await user.selectOptions(depotPicker(), "All depots");
    await waitFor(() => expect(calls("/api/dashboard")).toContain("/api/dashboard"));
  });

  it.each([
    ["a retreader, to a tenant-wide actor", "r1", false],
    ["another depot, to a depot-scoped actor", "d3", true],
  ])("names %s as a depot not listed", async (_, depot, depotScoped) => {
    stubDepotScopedApi({ depotScoped });
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet"],
      withRouter: true,
      initialEntries: [`/?depot=${depot}`],
      actor: depotScoped ? technician : tenantWideTechnician,
    });
    await waitFor(() => expect(depotPicker()).toHaveDisplayValue("Depot not listed"));
    await expectPickerOffers(
      depotScoped
        ? ["All my depots", "Johannesburg", "Durban", "Depot not listed"]
        : ["All depots", "Johannesburg", "Durban", "Cape Town", "Depot not listed"],
    );
  });

  it("offers a depot-scoped actor only their own depots, before and after choosing one", async () => {
    const user = userEvent.setup();
    stubDepotScopedApi();
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet"],
      withRouter: true,
      actor: technician,
    });
    expect(await screen.findByText(/across your 3 depots$/)).toBeInTheDocument();
    expect(screen.getByText("Not available for a depot view yet.")).toBeInTheDocument();
    await expectPickerOffers(["All my depots", "Johannesburg", "Durban"]);
    await user.selectOptions(depotPicker(), "Johannesburg");
    await waitFor(() => expect(calls("/api/dashboard")).toContain("/api/dashboard?depot=d1"));
    expect(depotPicker()).toHaveDisplayValue("Johannesburg");
    expect(await screen.findByText("Not available for a depot view yet.")).toBeInTheDocument();
    await expectPickerOffers(["All my depots", "Johannesburg", "Durban"]);
  });

  it("narrows the picker for a depot-scoped actor who arrives on a depot view", async () => {
    stubDepotScopedApi();
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet"],
      withRouter: true,
      initialEntries: ["/?depot=d1"],
      actor: technician,
    });
    await waitFor(() => expect(depotPicker()).toHaveDisplayValue("Johannesburg"));
    expect(calls("/api/dashboard")).toEqual(["/api/dashboard?depot=d1"]);
    expect(await screen.findByText("Not available for a depot view yet.")).toBeInTheDocument();
    await expectPickerOffers(["All my depots", "Johannesburg", "Durban"]);
  });

  it("offers a tenant-wide actor every depot and store whatever the role", async () => {
    stubDepotScopedApi({ depotScoped: false });
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet"],
      withRouter: true,
      actor: tenantWideTechnician,
    });
    await screen.findByText(/^As at /);
    await expectPickerOffers(["All depots", "Johannesburg", "Durban", "Cape Town"]);
  });

  it("offers a depot-scoped actor their own depots whatever the role", async () => {
    stubDepotScopedApi({ depotCount: 1 });
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet"],
      withRouter: true,
      actor: depotScopedController,
    });
    await screen.findByText(/across your 1 depot$/);
    await expectPickerOffers(["All my depots", "Johannesburg"]);
  });

  it("offers a depot-scoped depot manager only their own depots though the list names every depot", async () => {
    stubDepotScopedApi({ depotCount: 1 });
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet", "ManageAssets"],
      withRouter: true,
      actor: depotScopedManager,
    });
    await screen.findByText(/across your 1 depot$/);
    await expectPickerOffers(["All my depots", "Johannesburg"]);
  });

  it("offers a technician with no depot only the whole of their scope", async () => {
    stubDepotScopedApi({ depotCount: 0 });
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet"],
      withRouter: true,
      actor: unassignedTechnician,
    });
    await screen.findByText(/^As at /);
    await expectPickerOffers(["All my depots"]);
  });

  it("words the tenant-only inflation by the actor's scope, not the role", async () => {
    stubDepotScopedApi({ depotScoped: false });
    const { unmount } = renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet"],
      withRouter: true,
      initialEntries: ["/?depot=d1"],
      actor: tenantWideTechnician,
    });
    expect(
      await screen.findByText("Tenant-wide only. Clear the depot filter to see it."),
    ).toBeInTheDocument();
    unmount();
    stubDepotScopedApi({ depotCount: 1 });
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet"],
      withRouter: true,
      initialEntries: ["/?depot=d1"],
      actor: depotScopedController,
    });
    expect(await screen.findByText("Not available for a depot view yet.")).toBeInTheDocument();
    expect(screen.queryByText(/Clear the depot filter/)).toBeNull();
  });

  it("marks the exceptions and at-risk lists stale when Refresh is pressed", async () => {
    const invalidate = vi.spyOn(QueryClient.prototype, "invalidateQueries");
    try {
      renderWithActor(<Dashboard />, {
        capabilities: ["ViewFleet", "ViewValuation"],
        withRouter: true,
      });
      await screen.findByText("R16,537.50");
      await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
      const tenantKey = getDevTenantId() ?? "default";
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ["exceptions", tenantKey] });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ["at-risk", tenantKey] });
    } finally {
      invalidate.mockRestore();
    }
  });

  it("names one depot in the singular", async () => {
    stubApi(dashboardBody({ scope: { level: "DEPOTS", depotCount: 1, depot: null } }));
    renderWithActor(<Dashboard />, { capabilities: ["ViewFleet"], withRouter: true });
    expect(await screen.findByText(/across your 1 depot$/)).toBeInTheDocument();
  });

  it("names an empty estate", async () => {
    const estate = dashboardBody().estate;
    stubApi(
      dashboardBody({
        estate: {
          ...estate,
          tyreCount: 0,
          actualCount: 0,
          casingAuditCount: 0,
          treadValue: null,
          casingValue: null,
          totalValue: null,
        },
      }),
    );
    renderWithActor(<Dashboard />, { capabilities: ["ViewFleet"], withRouter: true });
    expect(
      await screen.findByRole("heading", { level: 2, name: "No tyres in this view" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Nothing is fitted or in stock here, so there is nothing to value."),
    ).toBeInTheDocument();
  });

  it("offers an actor of an unknown breadth only their own depots", async () => {
    stubDepotScopedApi();
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet"],
      withRouter: true,
      actor: { role: "CONTROLLER", depots: ["d1"], scope: "REGION" },
    });
    await screen.findByText(/^As at /);
    await expectPickerOffers(["All my depots", "Johannesburg"]);
  });

  it("sends one request for a year typed into the period", async () => {
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet"],
      withRouter: true,
      initialEntries: ["/?from=2026-07-01&to=2026-09-01"],
    });
    await screen.findByText(/^As at /);
    const from = screen.getByLabelText("Inflation period from");
    for (const value of ["0002-08-01", "0020-08-01", "0202-08-01", "2026-08-01"]) {
      fireEvent.change(from, { target: { value } });
    }
    await waitFor(() =>
      expect(calls("/api/dashboard")).toEqual([
        "/api/dashboard?from=2026-07-01&to=2026-09-01",
        "/api/dashboard?from=2026-08-01&to=2026-09-01",
      ]),
    );
  });

  it("refuses a from that is not before the to, and sends nothing", async () => {
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet"],
      withRouter: true,
      initialEntries: ["/?from=2026-07-01&to=2026-09-01"],
    });
    await screen.findByText(/^As at /);
    fireEvent.change(screen.getByLabelText("Inflation period from"), {
      target: { value: "2026-09-15" },
    });
    expect(await screen.findByText("Must be after the from date")).toBeInTheDocument();
    await pastSettle();
    expect(calls("/api/dashboard")).toEqual(["/api/dashboard?from=2026-07-01&to=2026-09-01"]);
  });

  it("follows the URL when a link drops the period", async () => {
    renderWithActor(
      <>
        <Link to="/">Home</Link>
        <Dashboard />
      </>,
      {
        capabilities: ["ViewFleet"],
        withRouter: true,
        initialEntries: ["/?from=2026-07-01&to=2026-09-01"],
      },
    );
    await screen.findByText(/^As at /);
    const from = screen.getByLabelText("Inflation period from");
    const to = screen.getByLabelText("Inflation period to");
    expect(from).toHaveValue("2026-07-01");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      fireEvent.change(from, { target: { value: "2026-08-01" } });
      await user.click(screen.getByRole("link", { name: "Home" }));
      expect(from).toHaveValue("");
      expect(to).toHaveValue("");
      await act(() => vi.advanceTimersByTimeAsync(PERIOD_SETTLE_MS + 200));
    } finally {
      vi.useRealTimers();
    }
    await act(() => Promise.resolve());
    expect(calls("/api/dashboard")).toEqual([
      "/api/dashboard?from=2026-07-01&to=2026-09-01",
      "/api/dashboard",
    ]);
  });

  it.each([
    {
      how: "follows a link",
      initialEntries: ["/?from=2026-07-01&to=2026-09-01"],
      leave: { role: "link", name: "Slow" },
    },
    {
      how: "goes back",
      initialEntries: ["/slow", "/?from=2026-07-01&to=2026-09-01"],
      leave: { role: "button", name: "Back" },
    },
  ] as const)(
    "drops a pending period once the manager $how to a page still loading",
    async ({ initialEntries, leave }) => {
      const { Page, open } = slowPage();
      renderWithActor(
        <Suspense fallback={<p>Loading.</p>}>
          <Routes>
            <Route
              path="/"
              element={
                <>
                  <Link to="/slow">Slow</Link>
                  <Back />
                  <Dashboard />
                </>
              }
            />
            <Route path="/slow" element={<Page />} />
          </Routes>
        </Suspense>,
        { capabilities: ["ViewFleet"], withRouter: true, initialEntries: [...initialEntries] },
      );
      await screen.findByText(/^As at /);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        fireEvent.change(screen.getByLabelText("Inflation period from"), {
          target: { value: "2026-08-01" },
        });
        await user.click(screen.getByRole(leave.role, { name: leave.name }));
        expect(screen.getByLabelText("Inflation period from")).toBeInTheDocument();
        expect(screen.queryByText("Loading.")).toBeNull();
        await act(() => vi.advanceTimersByTimeAsync(PERIOD_SETTLE_MS + 200));
      } finally {
        vi.useRealTimers();
      }
      await open();
      expect(calls("/api/dashboard")).toEqual(["/api/dashboard?from=2026-07-01&to=2026-09-01"]);
      expect(await screen.findByText("Slow page")).toBeInTheDocument();
    },
  );

  it("sends a dropped period once the manager comes back before the page loads", async () => {
    const { Page, open } = slowPage();
    renderWithActor(
      <Suspense fallback={<p>Loading.</p>}>
        <Routes>
          <Route
            path="/"
            element={
              <>
                <Link to="/slow">Slow</Link>
                <Back />
                <Dashboard />
              </>
            }
          />
          <Route path="/slow" element={<Page />} />
        </Routes>
      </Suspense>,
      {
        capabilities: ["ViewFleet"],
        withRouter: true,
        initialEntries: ["/?from=2026-07-01&to=2026-09-01"],
      },
    );
    await screen.findByText(/^As at /);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      fireEvent.change(screen.getByLabelText("Inflation period from"), {
        target: { value: "2026-08-01" },
      });
      await user.click(screen.getByRole("link", { name: "Slow" }));
      await act(() => vi.advanceTimersByTimeAsync(PERIOD_SETTLE_MS + 200));
      await user.click(screen.getByRole("button", { name: "Back" }));
      await act(() => vi.advanceTimersByTimeAsync(PERIOD_SETTLE_MS + 200));
    } finally {
      vi.useRealTimers();
    }
    await open();
    await waitFor(() =>
      expect(calls("/api/dashboard")).toEqual([
        "/api/dashboard?from=2026-07-01&to=2026-09-01",
        "/api/dashboard?from=2026-08-01&to=2026-09-01",
      ]),
    );
    expect(screen.queryByText("Slow page")).toBeNull();
  });

  it("sends a period whose timer fired while a same-page link was still rendering", async () => {
    renderWithActor(
      <>
        <Link to="/?depot=d1&from=2026-07-01&to=2026-09-01">Johannesburg only</Link>
        <Dashboard />
      </>,
      {
        capabilities: ["ViewFleet"],
        withRouter: true,
        initialEntries: ["/?from=2026-07-01&to=2026-09-01"],
      },
    );
    await screen.findByText(/^As at /);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.change(screen.getByLabelText("Inflation period from"), {
        target: { value: "2026-08-01" },
      });
      const link = screen.getByRole("link", { name: "Johannesburg only" });
      // React renders the new location only when act ends, so the timer fires
      // after the history has moved but before the page shows it.
      act(() => {
        link.click();
        vi.advanceTimersByTime(PERIOD_SETTLE_MS + 200);
      });
      await act(() => vi.advanceTimersByTimeAsync(PERIOD_SETTLE_MS + 200));
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() =>
      expect(calls("/api/dashboard")).toEqual([
        "/api/dashboard?from=2026-07-01&to=2026-09-01",
        "/api/dashboard?depot=d1&from=2026-07-01&to=2026-09-01",
        "/api/dashboard?depot=d1&from=2026-08-01&to=2026-09-01",
      ]),
    );
  });

  it("sends a pending period with a depot a same-page link set before it settled", async () => {
    renderWithActor(
      <>
        <Link to="/?depot=d1&from=2026-07-01&to=2026-09-01">Johannesburg only</Link>
        <Dashboard />
      </>,
      {
        capabilities: ["ViewFleet"],
        withRouter: true,
        initialEntries: ["/?from=2026-07-01&to=2026-09-01"],
      },
    );
    await screen.findByText(/^As at /);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      fireEvent.change(screen.getByLabelText("Inflation period from"), {
        target: { value: "2026-08-01" },
      });
      await user.click(screen.getByRole("link", { name: "Johannesburg only" }));
      await act(() => vi.advanceTimersByTimeAsync(PERIOD_SETTLE_MS + 200));
    } finally {
      vi.useRealTimers();
    }
    await act(() => Promise.resolve());
    await waitFor(() =>
      expect(calls("/api/dashboard")).toEqual([
        "/api/dashboard?from=2026-07-01&to=2026-09-01",
        "/api/dashboard?depot=d1&from=2026-07-01&to=2026-09-01",
        "/api/dashboard?depot=d1&from=2026-08-01&to=2026-09-01",
      ]),
    );
  });

  it("explains a failed load and offers a retry, never a blank page", async () => {
    const fetchMock = stubApi();
    const answer = fetchMock.getMockImplementation();
    let failed = false;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      if (!failed && requestedUrl(input).startsWith("/api/dashboard")) {
        failed = true;
        return Promise.reject(new TypeError("Failed to fetch"));
      }
      return answer ? answer(input) : Promise.reject(new Error("no stub"));
    });
    renderWithActor(<Dashboard />, { capabilities: ["ViewFleet"], withRouter: true });
    expect(await screen.findByRole("alert")).toHaveTextContent("We could not load the dashboard.");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("R16,537.50")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("Dashboard while a filter hides rows or a read fails", () => {
  const FIGURES = "GET /api/dashboard";
  const SPARES = "GET /api/spares";
  const DEPOTS = "GET /api/depots";
  const failed = refuse(500, "internal", "no");
  const spares = (rows: SpareRow[]) =>
    ok({ scope: dashboardBody().scope, judgedAt: "TENANT_TODAY", spares: rows });
  const open = (address: string) =>
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet", "ViewValuation"],
      withRouter: true,
      initialEntries: [address],
    });
  const spare = spareRow({ tyreId: "s1" });

  it("keeps the figures, the spares and a half typed date through a refresh that fails, with one notice", async () => {
    const server = fakeServer({
      [FIGURES]: ok(dashboardBody()),
      [SPARES]: spares([spare]),
      [DEPOTS]: ok([]),
    });
    open("/");
    await screen.findByRole("cell", { name: "2102BACS" });
    const from = screen.getByLabelText("Inflation period from");
    fireEvent.change(from, { target: { value: "2026-07-01" } });
    server.now(FIGURES, failed);
    server.now(SPARES, failed);
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(
      await screen.findByText("We could not check the dashboard and the spares."),
    ).toBeVisible();
    expect(screen.getAllByRole("button", { name: "Check again" })).toHaveLength(1);
    expect(screen.getByText("R16,537.50")).toBeVisible();
    expect(screen.getByRole("cell", { name: "2102BACS" })).toBeVisible();
    expect(from).toHaveValue("2026-07-01");
    expect(screen.getByText(/^Read at \d\d:\d\d$/)).toBeVisible();
  });

  it("says in their own card that the spares are loading", async () => {
    fakeServer({ [FIGURES]: ok(dashboardBody()), [SPARES]: held().answer, [DEPOTS]: ok([]) });
    open("/");
    const card = await screen.findByRole("region", { name: "Spares" });
    expect(await within(card).findByText("Loading the spares…")).toBeVisible();
  });

  it("says in their own card that the spares did not load, and one press asks for them alone", async () => {
    const server = fakeServer({
      [FIGURES]: ok(dashboardBody()),
      [SPARES]: failed,
      [DEPOTS]: ok([]),
    });
    open("/");
    const card = await screen.findByRole("region", { name: "Spares" });
    expect(await within(card).findByText("We could not load the spares.")).toBeVisible();
    server.now(SPARES, spares([spare]));
    await userEvent.click(within(card).getByRole("button", { name: "Try again" }));
    expect(await within(card).findByRole("cell", { name: "2102BACS" })).toBeVisible();
    expect(server.sent(FIGURES)).toHaveLength(1);
  });

  it("names the depot that hides the spares, and Clear it keeps the dates", async () => {
    const dates = "from=2026-07-01&to=2026-09-01";
    const server = fakeServer({
      [`${FIGURES}?depot=d1&${dates}`]: ok(dashboardBody()),
      [`${SPARES}?depot=d1`]: spares([]),
      [`${FIGURES}?${dates}`]: ok(dashboardBody()),
      [SPARES]: spares([spare]),
      [DEPOTS]: ok([{ id: "d1", name: "Johannesburg", type: "DEPOT" }]),
    });
    open(`/?depot=d1&${dates}`);
    expect(await screen.findByText("Johannesburg may be hiding the rest.")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Clear it" }));
    expect(await screen.findByRole("cell", { name: "2102BACS" })).toBeVisible();
    expect(server.sent(`${FIGURES}?${dates}`)).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1, name: "Dashboard" })).toHaveFocus();
  });

  it("says that the chosen period hides the readings, and Clear it goes back to the tenant's window", async () => {
    const dates = "from=2026-07-01&to=2026-09-01";
    const base = dashboardBody();
    fakeServer({
      [`${FIGURES}?${dates}`]: ok({
        ...base,
        inflationCompliance: { ...base.inflationCompliance, bands: [] },
      }),
      [FIGURES]: ok(base),
      [SPARES]: spares([spare]),
      [DEPOTS]: ok([]),
    });
    open(`/?${dates}`);
    expect(await screen.findByText("The inflation period may be hiding the rest.")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Clear it" }));
    expect(await screen.findByRole("cell", { name: "Critically under target" })).toBeVisible();
    expect(screen.getByLabelText("Inflation period from")).toHaveValue("");
  });

  it("says once, at the filter, that the depots did not load, and Try again brings them", async () => {
    const server = fakeServer({
      [FIGURES]: ok(dashboardBody()),
      [SPARES]: spares([spare]),
      [DEPOTS]: failed,
    });
    open("/");
    expect(await screen.findAllByText("We could not load the depots.")).toHaveLength(1);
    server.now(DEPOTS, ok([{ id: "d1", name: "Johannesburg", type: "DEPOT" }]));
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await expectPickerOffers(["All depots", "Johannesburg"]);
    expect(server.sent(DEPOTS)).toHaveLength(2);
  });
});
