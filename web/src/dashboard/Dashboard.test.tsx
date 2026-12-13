import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider, focusManager } from "@tanstack/react-query";
import { lazy, Suspense, type ReactElement } from "react";
import { Link, MemoryRouter, Route, Routes, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getDevTenantId } from "../api/devTenant";
import { ActorContext } from "../auth/actorContext";
import { dashboardBody, me, renderWithActor, requestedUrl, respond } from "../test/fixtures";
import Dashboard from "./Dashboard";
import { PERIOD_SETTLE_MS } from "./dashboardParams";

// renderWithActor's providers with a plain QueryClient, whose retries are
// the library's defaults; the retry test below says why.
function renderWithDefaultRetries(ui: ReactElement) {
  const client = new QueryClient();
  return render(
    <ActorContext.Provider value={{ actor: me({ capabilities: ["ViewFleet"] }), settled: true }}>
      <QueryClientProvider client={client}>
        <MemoryRouter>{ui}</MemoryRouter>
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

// A TECHNICIAN of two depots, one a DEPOT and one a STORE, plus a
// retreader row U85 keeps out of the filter even though it is theirs.
const technician = { role: "TECHNICIAN", depots: ["d1", "d2", "r1"], scope: "DEPOT" };

// U87: role and scope disagree with auth.go's table on purpose, so a
// TypeScript copy of that table fails where reading me.scope passes.
const tenantWideTechnician = { role: "TECHNICIAN", depots: ["d1"], scope: "TENANT" };
const depotScopedController = { role: "CONTROLLER", depots: ["d1"], scope: "DEPOT" };
const depotScopedManager = { role: "DEPOT_MANAGER", depots: ["d1"], scope: "DEPOT" };
const unassignedTechnician = { role: "TECHNICIAN", depots: [], scope: "DEPOT" };

// What the server sends: analytics.go answers TENANT_ONLY, with no window
// and no bands, for any ?depot= request and any depot-scoped actor, and
// valuation.go nulls every money string when money is hidden.
function wireBody(overrides: Parameters<typeof dashboardBody>[0], tenantOnly: boolean) {
  const body = dashboardBody(overrides);
  const { running, spare } = body.valueAtRisk;
  return {
    ...body,
    inflationCompliance: tenantOnly
      ? { from: null, to: null, windowDays: null, unavailable: "TENANT_ONLY", bands: [] }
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

// depotScoped is the server's reading of the actor, which decides the
// unfiltered body's scope and inflation. depotCount is len(a.DepotIDs),
// every user_depot row of any type (scope.go), so the technician's is 3.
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

// Real time, past the point an edit would have been sent, so a request
// that never happens is proved absent rather than not yet due.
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

// Opens the picker and waits for the depots to arrive in it, then reads
// the exact set offered: the count, and each option by its name.
async function expectPickerOffers(user: ReturnType<typeof userEvent.setup>, names: string[]) {
  const picker = screen.getByRole("combobox", { name: "Depot" });
  picker.focus();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(names.length));
  for (const name of names) {
    expect(screen.getByRole("option", { name })).toBeInTheDocument();
  }
}

// A page whose chunk loads only when the test says, so a navigation to it
// stays pending as a slow network leaves it.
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
  // U17 and rule 6: one call, one as-at instant, in the tenant's zone and
  // named once, as the accepted mockup writes it.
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
  });

  // FR-DSH-013 and U41: the button is the only refetch, and it refetches
  // the spares list (its own query, U51) with the dashboard.
  it("refetches only when Refresh is pressed, the spares with it", async () => {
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

  // U41: a focus toggle must not add a second call. In query-core's
  // shouldFetchOn, refetchOnWindowFocus: false short-circuits before
  // staleness is checked, and staleTime: Infinity keeps the query from
  // being stale if that check is reached, so either option alone already
  // blocks the refetch; this test fails only when both are gone.
  it("does not refetch when the window regains focus (U41)", async () => {
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet", "ViewValuation"],
      withRouter: true,
    });
    await screen.findByText("R16,537.50");
    expect(calls("/api/dashboard")).toHaveLength(1);
    try {
      // The client's focus subscriber is async (queryClient.js's mount()),
      // so a refetch it issues lands a microtask later; the awaits below
      // drain that queue before the assertion reads calls().
      await act(async () => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(calls("/api/dashboard")).toHaveLength(1);
    } finally {
      // A later test's own focus state must not inherit this one's toggle.
      focusManager.setFocused(undefined);
    }
  });

  // U41: retry: 0 is the query's own option, not a reliance on the test
  // client's retry: false (fixtures.ts's testQueryClient). A default
  // QueryClient here proves the option, not the harness, stops the retries;
  // without it the alert would wait out three backed-off attempts.
  it("does not retry a failed load (U41)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    renderWithDefaultRetries(<Dashboard />);
    expect(await screen.findByRole("alert")).toHaveTextContent("The dashboard didn't load");
    expect(calls("/api/dashboard")).toHaveLength(1);
  });

  // FR-DSH-011: the filter is the URL, so a depot view is a link.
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
    // U44: me()'s default actor is tenant-wide, so it can widen again.
    expect(
      screen.getByText("Tenant-wide only. Clear the depot filter to see it."),
    ).toBeInTheDocument();
  });

  // Radix shows its placeholder only for an empty value, so a depot named
  // in the URL would read as a blank trigger until the list answers.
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
    expect(screen.getByRole("combobox", { name: "Depot" })).toHaveTextContent("Loading depots");
    await screen.findByText("R16,537.50");
  });

  // The failure is the field's, not the trigger's: with "All depots" offered
  // Radix never shows a placeholder, and the trigger must still name the
  // depot chosen so it can be cleared.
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
      expect(await screen.findByText("Depots did not load")).toBeInTheDocument();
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
    await screen.findByText("Depots did not load");
    expect(screen.getByRole("combobox", { name: "Depot" })).toHaveTextContent("Depot not listed");
    await expectPickerOffers(user, ["All depots", "Depot not listed"]);
    await user.click(screen.getByRole("option", { name: "All depots" }));
    await waitFor(() => expect(calls("/api/dashboard")).toContain("/api/dashboard"));
  });

  // A depot the picker does not offer (a retreader, another depot's link, a
  // closed depot) still reads as chosen and can be cleared; a depot-scoped
  // actor is never shown the name of a depot that is not theirs (U42).
  it.each([
    ["a retreader, to a tenant-wide actor", "r1", false],
    ["another depot, to a depot-scoped actor", "d3", true],
  ])("names %s as a depot not listed", async (_, depot, depotScoped) => {
    const user = userEvent.setup();
    stubDepotScopedApi({ depotScoped });
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet"],
      withRouter: true,
      initialEntries: [`/?depot=${depot}`],
      actor: depotScoped ? technician : tenantWideTechnician,
    });
    const picker = screen.getByRole("combobox", { name: "Depot" });
    await waitFor(() => expect(picker).toHaveTextContent("Depot not listed"));
    expect(picker).not.toHaveTextContent(/Retreaders|Cape Town/);
    await expectPickerOffers(
      user,
      depotScoped
        ? ["All my depots", "Johannesburg", "Durban", "Depot not listed"]
        : ["All depots", "Johannesburg", "Durban", "Cape Town", "Depot not listed"],
    );
  });

  // TYRE-239 DoD, U42, U85, U87: a depot-scoped actor's figures are composed
  // in SQL (B7.2's depot-scope tests are that proof); the page names the
  // scope the server reported and offers only the actor's own DEPOT and
  // STORE depots, before a depot is chosen and after.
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
    await expectPickerOffers(user, ["All my depots", "Johannesburg", "Durban"]);
    await user.click(screen.getByRole("option", { name: "Johannesburg" }));
    await waitFor(() => expect(calls("/api/dashboard")).toContain("/api/dashboard?depot=d1"));
    expect(screen.getByRole("combobox", { name: "Depot" })).toHaveTextContent("Johannesburg");
    expect(await screen.findByText("Not available for a depot view yet.")).toBeInTheDocument();
    await expectPickerOffers(user, ["All my depots", "Johannesburg", "Durban"]);
  });

  // U87: the actor's breadth comes from GET /api/me, so a link straight to
  // a depot view, with no unfiltered read behind it, still narrows the list.
  it("narrows the picker for a depot-scoped actor who arrives on a depot view", async () => {
    const user = userEvent.setup();
    stubDepotScopedApi();
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet"],
      withRouter: true,
      initialEntries: ["/?depot=d1"],
      actor: technician,
    });
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "Depot" })).toHaveTextContent("Johannesburg"),
    );
    expect(calls("/api/dashboard")).toEqual(["/api/dashboard?depot=d1"]);
    expect(await screen.findByText("Not available for a depot view yet.")).toBeInTheDocument();
    await expectPickerOffers(user, ["All my depots", "Johannesburg", "Durban"]);
  });

  // U87 (TYRE-239 comment 13340): the breadth is me.scope, never the role.
  it("offers a tenant-wide actor every depot and store whatever the role", async () => {
    const user = userEvent.setup();
    stubDepotScopedApi({ depotScoped: false });
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet"],
      withRouter: true,
      actor: tenantWideTechnician,
    });
    await screen.findByText(/^As at /);
    await expectPickerOffers(user, ["All depots", "Johannesburg", "Durban", "Cape Town"]);
  });

  it("offers a depot-scoped actor their own depots whatever the role", async () => {
    const user = userEvent.setup();
    stubDepotScopedApi({ depotCount: 1 });
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet"],
      withRouter: true,
      actor: depotScopedController,
    });
    await screen.findByText(/across your 1 depot$/);
    await expectPickerOffers(user, ["All my depots", "Johannesburg"]);
  });

  // TYRE-372, U90: GET /api/depots answers a ManageAssets holder every
  // depot, so the picker's own narrowing is what keeps a depot-scoped depot
  // manager to their own (NFR-SEC-006: presentation of a list they may read).
  it("offers a depot-scoped depot manager only their own depots though the list names every depot", async () => {
    const user = userEvent.setup();
    stubDepotScopedApi({ depotCount: 1 });
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet", "ManageAssets"],
      withRouter: true,
      actor: depotScopedManager,
    });
    await screen.findByText(/across your 1 depot$/);
    await expectPickerOffers(user, ["All my depots", "Johannesburg"]);
  });

  // U286 answer 7: a technician with no depot has an empty filter. The stub
  // answers every depot, so this is the client's own narrowing; the server's
  // empty answer is TestDepotsListGivesAnUnassignedTechnicianNothing.
  it("offers a technician with no depot only the whole of their scope", async () => {
    const user = userEvent.setup();
    stubDepotScopedApi({ depotCount: 0 });
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet"],
      withRouter: true,
      actor: unassignedTechnician,
    });
    await screen.findByText(/^As at /);
    await expectPickerOffers(user, ["All my depots"]);
  });

  // U44, U87: on a depot view only a tenant-wide actor can clear the filter
  // to a figure, so only they are told to.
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

  // FR-DSH-013, H.3 criterion 6: the lists the tiles link to are marked
  // stale with the dashboard, so the hero and the at-risk list it opens
  // never show two different registers.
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

  // U55: one depot is singular.
  it("names one depot in the singular", async () => {
    stubApi(dashboardBody({ scope: { level: "DEPOTS", depotCount: 1, depot: null } }));
    renderWithActor(<Dashboard />, { capabilities: ["ViewFleet"], withRouter: true });
    expect(await screen.findByText(/across your 1 depot$/)).toBeInTheDocument();
  });

  // U44, U48: an empty estate says so once, in the vocabulary's words.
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

  // U87 fails closed: a breadth this client does not know is offered only
  // the actor's own depots, as the server and the inflation wording read it.
  it("offers an actor of an unknown breadth only their own depots", async () => {
    const user = userEvent.setup();
    stubDepotScopedApi();
    renderWithActor(<Dashboard />, {
      capabilities: ["ViewFleet"],
      withRouter: true,
      actor: { role: "CONTROLLER", depots: ["d1"], scope: "REGION" },
    });
    await screen.findByText(/^As at /);
    await expectPickerOffers(user, ["All my depots", "Johannesburg"]);
  });

  // U41: every dashboard call costs seconds on a volume tenant, so a year
  // typed into a date field is one request, not one per keystroke.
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

  // FR-DSH-011: the URL is the filter state, so a link or Back that changes
  // it moves the fields too, and an edit it overtakes is dropped, not sent.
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
    // The settle timer runs on a fake clock from the edit to the click, so no
    // real time passes between them and a loaded host cannot send the edit
    // first (TYRE-380).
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

  // TYRE-500: a navigation to a lazy page leaves this page mounted until its
  // chunk loads, so a period that settles then must not pull the manager back.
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

  // TYRE-501 R2: Back to the dashboard's own entry before the page loads
  // leaves the period's inputs unchanged, so a drop alone would never send
  // the period the fields show.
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

  // TYRE-501 IMPL-1: a same-page link that keeps the period changes none of
  // its inputs either, so a timer that fires before the link's location
  // renders must still send once it has.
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
      // One act: the history moves at the click, and the location it moved
      // to renders only when the act ends, after the timer has fired.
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

  // TYRE-500: dropping on any navigation would lose a period a same-page
  // link did not touch.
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
    expect(await screen.findByRole("alert")).toHaveTextContent("The dashboard didn't load");
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("R16,537.50")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
