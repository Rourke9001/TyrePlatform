import { afterEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { Link, MemoryRouter } from "react-router";
import { onlineManager, QueryClientProvider } from "@tanstack/react-query";

import { setDevActorId } from "./api/devTenant";
import { officeQueryClient } from "./api/queryClient";
import { forgetAccount, lastKnownToStartOnMy, rememberSubject } from "./api/token";
import { ActorContext } from "./auth/actorContext";
import { myTasksQuery, myTripQuery } from "./driver/driver.data";
import { ActorProvider } from "./auth/ActorProvider";
import { db, startDraft } from "./capture/draft";
import { AppRoutes } from "./routes";
import routesSource from "./routes.tsx?raw";
import { NAV_ITEMS } from "./shell/navigation";
import boundarySource from "./shell/RouteErrorBoundary.tsx?raw";
import { deriveBrandTheme } from "./theme/derive";
import { ThemeContext } from "./theme/themeContext";
import { fetchMe, type Me } from "./auth/me";
import {
  dashboardBody,
  exceptionRecord,
  fitmentRow,
  inspectionDetail,
  me,
  requestedUrl,
  respond,
  signedInAs,
  testQueryClient,
  tyreHistoryRecord,
  unit,
  unitInspection,
  unitPosition,
} from "./test/fixtures";
import { statusLines } from "./test/statusLines";

const actor = (capabilities: string[]): Me =>
  me({ userId: "00000000-0000-0000-0000-000000000001", capabilities });

function mockFetchJson(status: number, body: unknown): Mock<typeof fetch> {
  const mock: Mock<typeof fetch> = vi.fn();
  mock.mockImplementation(() => Promise.resolve(respond(status, body)));
  vi.stubGlobal("fetch", mock);
  return mock;
}

function mockListsByPath(): void {
  const scope = dashboardBody().scope;
  const mock: Mock<typeof fetch> = vi.fn();
  mock.mockImplementation((input: RequestInfo | URL) => {
    const url = requestedUrl(input);
    if (url.startsWith("/api/exceptions")) {
      return Promise.resolve(respond(200, { scope, judgedAt: "SUBMITTED_AT", exceptions: [] }));
    }
    if (url.startsWith("/api/valuation/at-risk")) {
      const { running, spare } = dashboardBody().valueAtRisk;
      return Promise.resolve(respond(200, { scope, judgedAt: "TODAY", running, spare, tyres: [] }));
    }
    return Promise.resolve(respond(200, []));
  });
  vi.stubGlobal("fetch", mock);
}

function mockMyReads(status: number, tasks: unknown, trip: unknown): Mock<typeof fetch> {
  const mock: Mock<typeof fetch> = vi.fn();
  mock.mockImplementation((input: RequestInfo | URL) => {
    const url = requestedUrl(input);
    if (url === "/api/my/tasks") return Promise.resolve(respond(status, tasks));
    if (url === "/api/my/trip") return Promise.resolve(respond(status, trip));
    throw new Error(`unstubbed ${url}`);
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

const DEV_ACTOR_STORAGE_KEY = "tyre.dev.user-id";

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.removeItem(DEV_ACTOR_STORAGE_KEY);
});

const branding = { displayName: "Sandbox Fleet", primaryColor: "#E2202A", logoUrl: null };

function renderAt(path: string, me: Me, beside?: ReactNode, client = testQueryClient()) {
  render(
    <ThemeContext value={{ branding, theme: deriveBrandTheme(branding.primaryColor) }}>
      <QueryClientProvider client={client}>
        <ActorContext.Provider value={signedInAs(me)}>
          <MemoryRouter initialEntries={[path]}>
            {beside}
            <AppRoutes />
          </MemoryRouter>
        </ActorContext.Provider>
      </QueryClientProvider>
    </ThemeContext>,
  );
}

const titleIs = (title: string) => waitFor(() => expect(document.title).toBe(title));

const PAGES: Record<string, string> = {
  "/": "Dashboard",
  "/fleet": "Units",
  "/fleet/rigs": "Rigs",
  "/fleet/tyres": "Tyres",
  "/fleet/tyres/new": "Receive tyres",
  "/fleet/tyres/receipts": "Receipts",
  "/fleet/tyres/:tyreId/history": "Tyre",
  "/fleet/tyres/retreads": "Retreads",
  "/fleet/units/:unitId": "Unit",
  "/fleet/units/:unitId/inspections/:inspectionId": "Inspection",
  "/fleet/fitments": "Fitments",
  "/exceptions": "Exceptions",
  "/exceptions/:exceptionId": "Exception",
  "/at-risk": "Value at risk",
  "/settings": "Fleet settings",
  "/my": "My inspections",
  "/capture/:vehicleId": "Inspection",
  "/admin/units/new": "Add a unit",
  "/admin/users/new": "Add a user",
  "/dev/design": "Design gallery",
  "*": "Page not found",
};

function mockUnitReads(units: Record<string, string>, hold: Record<string, Promise<void>> = {}) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = requestedUrl(input);
      const [, id = "", rest] = /^\/api\/vehicles\/([^/]+)(\/.*)?$/.exec(url) ?? [];
      const fleetNumber = units[id];
      if (fleetNumber !== undefined && rest === undefined) {
        await hold[id];
        return respond(200, unit({ id, fleetNumber, positions: [unitPosition({ id: "p1" })] }));
      }
      if (fleetNumber !== undefined && rest === "/fitments")
        return respond(200, [fitmentRow({ fitmentId: "f1" })]);
      if (fleetNumber !== undefined && rest === "/trip")
        return respond(200, { trip: null, pulledBy: null });
      if (url === "/api/drivers") return respond(200, []);
      if (fleetNumber !== undefined && rest === "/inspection-tasks") return respond(200, []);
      if (fleetNumber !== undefined && rest === "/inspections")
        return respond(200, { inspections: [], nextAfter: null, latestInspectionId: null });
      if (url === `/api/exceptions?vehicle=${id}`)
        return respond(200, {
          scope: dashboardBody().scope,
          judgedAt: "SUBMITTED_AT",
          exceptions: [],
        });
      throw new Error(`unstubbed ${url}`);
    }),
  );
}

const OPENED_BY: Record<string, readonly string[]> = {
  "/fleet": ["ViewFleet"],
  "/fleet/rigs": ["ViewFleet"],
  "/fleet/tyres": ["ManageAssets"],
  "/fleet/tyres/new": ["ManageAssets"],
  "/fleet/tyres/receipts": ["ManageAssets"],
  "/fleet/tyres/:tyreId/history": ["ManageAssets"],
  "/fleet/tyres/retreads": ["LogRetread"],
  "/fleet/units/:unitId": ["ViewFleet"],
  "/fleet/units/:unitId/inspections/:inspectionId": ["ViewFleet"],
  "/fleet/fitments": ["ViewFleet"],
  "/exceptions": ["ViewFleet"],
  "/exceptions/:exceptionId": ["ViewFleet"],
  "/at-risk": ["ViewValuation"],
  "/settings": ["ManageConfig"],
  "/capture/:vehicleId": ["CaptureInspection"],
  "/admin/units/new": ["ManageAssets"],
  "/admin/users/new": ["ManageUsers", "InviteDriver"],
};
const RIGHTS = [...new Set(Object.values(OPENED_BY).flat())];
const addressOf = (pattern: string) => pattern.replace(/:\w+/g, "x");

function renderSigningIn(path: string, answers: (url: string) => Response | Promise<Response>) {
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      asked.push(requestedUrl(input));
      return Promise.resolve(answers(requestedUrl(input)));
    }),
  );
  render(
    <ThemeContext value={{ branding, theme: deriveBrandTheme(branding.primaryColor) }}>
      <QueryClientProvider client={officeQueryClient()}>
        <MemoryRouter initialEntries={[path]}>
          <ActorProvider>
            <AppRoutes />
          </ActorProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </ThemeContext>,
  );
  return { timesAsked: (url: string) => asked.filter((one) => one === url).length };
}

const never = () => new Promise<Response>(() => undefined);

describe("who may open a page", () => {
  it("counts every page that asks for a right", () => {
    const open = ["/", "/my", "/dev/design", "*"];
    expect(Object.keys(OPENED_BY).sort()).toEqual(
      Object.keys(PAGES)
        .filter((pattern) => !open.includes(pattern))
        .sort(),
    );
    expect(Object.keys(OPENED_BY)).toHaveLength(17);
  });

  it.each(Object.entries(OPENED_BY))("%s says no without its right", (pattern, needed) => {
    const others = RIGHTS.filter((right) => !needed.includes(right));
    const fetched = mockFetchJson(200, []);
    for (const held of [others.filter((right) => right !== "ViewFleet"), others]) {
      renderAt(addressOf(pattern), actor(held));
      expect(screen.getByRole("heading", { level: 1, name: PAGES[pattern] })).toBeVisible();
      expect(
        screen.getByText("Your role cannot open this page. Ask a controller if you need it."),
      ).toBeVisible();
      const [button, ...more] = screen.getAllByRole("link");
      expect(more).toEqual([]);
      expect(button).toHaveTextContent(
        held.includes("ViewFleet") ? /^Back to the first page$/ : /^My inspections$/,
      );
      expect(button).toHaveAttribute("href", held.includes("ViewFleet") ? "/" : "/my");
      cleanup();
    }
    expect(fetched).not.toHaveBeenCalled();
  });

  it.each(
    Object.entries(OPENED_BY).flatMap(([pattern, rights]) =>
      rights.map((right) => [pattern, right]),
    ),
  )("%s opens for %s alone", (pattern, right) => {
    mockFetchJson(200, []).mockImplementation(never);
    renderAt(addressOf(pattern), actor([right]));
    expect(screen.queryByText(/Your role cannot/)).toBeNull();
  });

  it.each(Object.entries(OPENED_BY))(
    "%s says that the account did not load, and opens when it does",
    async (pattern, needed) => {
      let works = false;
      renderSigningIn(addressOf(pattern), (url) => {
        if (url !== "/api/me") return never();
        return works
          ? respond(200, actor([...needed]))
          : respond(429, { code: "rate_limited", message: "slow down" });
      });
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(PAGES[pattern]);
      expect(await screen.findByText("We could not load your account.")).toBeVisible();
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(PAGES[pattern]);
      expect(document.body).not.toHaveTextContent(/permission|role/i);
      works = true;
      await userEvent.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(screen.queryByText(/your account/)).toBeNull());
      expect(screen.queryByText(/Your role cannot/)).toBeNull();
    },
  );

  it.each(["/", "/fleet/tyres"])(
    "asks for the account four times at most while it fails for two minutes, at %s",
    async (path) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        let works = false;
        const { timesAsked } = renderSigningIn(path, (url) => {
          if (url !== "/api/me") return never();
          return works
            ? respond(200, actor(RIGHTS))
            : respond(500, { code: "internal", message: "pool closed" });
        });
        await act(() => vi.advanceTimersByTimeAsync(120_000));
        expect(screen.getAllByText("We could not load your account.")).toHaveLength(1);
        expect(timesAsked("/api/me")).toBe(4);
        vi.useRealTimers();
        works = true;
        await userEvent.click(screen.getByRole("button", { name: "Try again" }));
        await waitFor(() => expect(screen.queryByText(/your account/)).toBeNull());
        expect(timesAsked("/api/me")).toBe(5);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("offers a driver's own page beside the sentence on the first page", async () => {
    setDevActorId("d1");
    renderSigningIn("/", (url) => {
      if (url === "/api/me") return respond(429, { code: "rate_limited", message: "slow down" });
      if (url === "/api/my/trip") return respond(200, { trip: null });
      return respond(200, []);
    });
    expect(screen.getByRole("heading", { level: 1, name: "First page" })).toBeVisible();
    expect(screen.getByRole("link", { name: "My inspections" })).toBeVisible();
    expect(await screen.findByText("We could not load your account.")).toBeVisible();
    await titleIs("First page, Sandbox Fleet");
    expect(document.body).not.toHaveTextContent("Dashboard");
    await userEvent.click(screen.getByRole("link", { name: "My inspections" }));
    expect(await screen.findByText("You are not on a trip.")).toBeVisible();
    expect(screen.queryByText(/your account/)).toBeNull();
  });

  describe("an inspection while the account does not load", () => {
    const failing = (url: string) =>
      url === "/api/me" ? respond(429, { code: "rate_limited", message: "slow down" }) : never();
    const startedOn = (vehicleId: string, driverSubject: string) =>
      startDraft({ driverSubject, vehicleId, taskId: null, startedAt: new Date().toISOString() });
    afterEach(async () => {
      await db.drafts.clear();
    });

    it("says that its readings are saved, and leads back to the driver's own page", async () => {
      setDevActorId("d1");
      await startedOn("v-1", "d1");
      renderSigningIn("/capture/v-1", failing);
      expect(await screen.findByText("We could not load your account.")).toBeVisible();
      expect(await screen.findByText("Your readings are saved.")).toBeVisible();
      expect(screen.getByRole("link", { name: "My inspections" })).toHaveAttribute("href", "/my");
    });

    it.each([
      ["another truck", "v-2", "d1"],
      ["another driver", "v-1", "d2"],
    ])("says nothing of readings that belong to %s", async (_, vehicleId, driver) => {
      setDevActorId("d1");
      await startedOn(vehicleId, driver);
      renderSigningIn("/capture/v-1", failing);
      expect(await screen.findByText("We could not load your account.")).toBeVisible();
      expect(screen.getByRole("link", { name: "My inspections" })).toBeVisible();
      expect(screen.queryByText(/readings/)).toBeNull();
    });
  });

  it("offers no driver's page to somebody who has yet to sign in", async () => {
    renderSigningIn("/", (url) =>
      url === "/api/me" ? respond(429, { code: "rate_limited", message: "slow down" }) : never(),
    );
    expect(screen.queryByRole("link")).toBeNull();
    expect(await screen.findByText("We could not load your account.")).toBeVisible();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("leads back from nowhere while nobody is known yet", async () => {
    renderSigningIn("/nowhere", (url) =>
      url === "/api/me" ? respond(429, { code: "rate_limited", message: "slow down" }) : never(),
    );
    await titleIs("Page not found, Sandbox Fleet");
    expect(screen.getByRole("link")).toHaveTextContent(/^Back to the first page$/);
  });

  it("says that an address leads nowhere", () => {
    renderAt("/nowhere", actor(["ViewFleet"]));
    expect(screen.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
    expect(screen.getByText("This address leads nowhere. It may be an old link.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Back to the first page" })).toBeVisible();
  });
});

describe("the first page on a phone that knows its person", () => {
  const slowDown = () => respond(429, { code: "rate_limited", message: "slow down" });
  const PAGE_NAME = "My inspections";
  const DRIVER = actor(["CaptureInspection"]);
  const MANAGER = actor(["CaptureInspection", "ViewFleet"]);
  const SILENT: [string, () => Response | Promise<Response>, boolean][] = [
    ["does not answer", never, true],
    ["cannot be loaded", slowDown, true],
    ["waits for signal", never, false],
  ];

  const openedBy = async (subject: string, me: Me) => {
    setDevActorId(subject);
    rememberSubject(subject);
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(respond(200, me))),
    );
    await fetchMe();
  };

  const openFirstPage = (account: () => Response | Promise<Response>, signal = true) => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(signal);
    return renderSigningIn("/", (url) => {
      if (url === "/api/me") return account();
      if (url === "/api/my/trip") return respond(200, { trip: null });
      return url === "/api/my/tasks" ? respond(200, []) : never();
    });
  };

  afterEach(() => {
    vi.restoreAllMocks();
    onlineManager.setOnline(true);
  });

  it.each(SILENT)("opens a driver's own page when the account %s", async (_, account, signal) => {
    await openedBy("oid-a", DRIVER);
    openFirstPage(account, signal);
    expect(screen.getByRole("heading", { level: 1, name: PAGE_NAME })).toBeVisible();
    expect(screen.queryByText(/your account/)).toBeNull();
    if (signal) expect(await screen.findByText("You are not on a trip.")).toBeVisible();
    await titleIs("My inspections, Sandbox Fleet");
    expect(screen.queryByText(/your account/)).toBeNull();
  });

  it.each(SILENT)(
    "keeps a manager on the first page when the account %s",
    async (_, account, signal) => {
      await openedBy("oid-a", MANAGER);
      openFirstPage(account, signal);
      expect(await screen.findByText(/your account/)).toBeVisible();
      expect(screen.getByRole("link", { name: "My inspections" })).toBeVisible();
      expect(screen.getByRole("heading", { level: 1, name: "First page" })).toBeVisible();
      await titleIs("First page, Sandbox Fleet");
    },
  );

  it("does not know the next person by the one before", async () => {
    await openedBy("oid-a", DRIVER);
    forgetAccount();
    rememberSubject("oid-b");
    openFirstPage(slowDown);
    expect(await screen.findByText("We could not load your account.")).toBeVisible();
    await titleIs("First page, Sandbox Fleet");
  });

  it("is the dashboard by name once the account says that somebody works in the office", async () => {
    await openedBy("oid-a", MANAGER);
    let works = false;
    openFirstPage(() => (works ? respond(200, MANAGER) : slowDown()));
    expect(await screen.findByText("We could not load your account.")).toBeVisible();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(/^First page$/);
    works = true;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
    await titleIs("Dashboard, Sandbox Fleet");
    expect(screen.queryByText("First page")).toBeNull();
  });

  it("opens the first page for a driver who is now a manager, once the account has said so", async () => {
    await openedBy("oid-a", DRIVER);
    openFirstPage(() => respond(200, MANAGER));
    expect(screen.getByRole("heading", { level: 1, name: PAGE_NAME })).toBeVisible();
    await waitFor(() => expect(lastKnownToStartOnMy()).toBe(false));
    cleanup();
    openFirstPage(never);
    expect(await screen.findByText(/your account/)).toBeVisible();
    cleanup();
    openFirstPage(() => respond(200, MANAGER));
    expect(await screen.findByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
  });
});

describe("AppRoutes", () => {
  it("lands a driver on their own work rather than a fleet view they cannot read", async () => {
    mockMyReads(200, [], { trip: null });
    renderAt("/", actor(["CaptureInspection"]));
    expect(
      screen.getByRole("heading", { level: 1, name: /^(Morning|Afternoon|Evening)\b/ }),
    ).toBeDefined();
    await titleIs("My inspections, Sandbox Fleet");
  });

  it("lands a ViewFleet holder on the dashboard rather than the driver view", async () => {
    const mock: Mock<typeof fetch> = vi.fn();
    mock.mockImplementation((input: RequestInfo | URL) => {
      const url = requestedUrl(input);
      if (url.startsWith("/api/dashboard")) return Promise.resolve(respond(200, dashboardBody()));
      if (url.startsWith("/api/spares")) {
        return Promise.resolve(
          respond(200, { scope: dashboardBody().scope, judgedAt: "TENANT_TODAY", spares: [] }),
        );
      }
      return Promise.resolve(respond(200, []));
    });
    vi.stubGlobal("fetch", mock);
    renderAt("/", actor(["ViewFleet"]));
    expect(await screen.findByRole("heading", { level: 1, name: "Dashboard" })).toBeDefined();
    await titleIs("Dashboard, Sandbox Fleet");
  });

  it.each(Object.entries(PAGES).filter(([pattern]) => pattern !== "/"))(
    "names %s and the tenant in the document title",
    async (pattern, page) => {
      if (pattern === "/my") mockMyReads(200, [], { trip: null });
      else mockFetchJson(200, []);
      document.title = "Tyre Track";
      renderAt(pattern.replace(/:\w+/g, "x").replace("*", "/nowhere"), actor([]));
      await titleIs(`${page}, Sandbox Fleet`);
    },
  );

  it("names a page for every route in routes.tsx", () => {
    const written = new Set([...routesSource.matchAll(/path="([^"]+)"/g)].map((m) => m[1]));
    expect([...written].sort()).toEqual(Object.keys(PAGES).sort());
    for (const item of NAV_ITEMS) expect(PAGES[item.to]).toBe(item.label);
  });

  it("keeps each address that RouteErrorBoundary matches a route in routes.tsx", () => {
    const matched = [...boundarySource.matchAll(/useMatch\(([^)]*)\)/g)].map((m) => m[1]);
    expect(matched).toHaveLength(2);
    for (const address of matched) expect(routesSource).toContain(`path=${address}`);
  });

  it("changes the title on navigation", async () => {
    mockFetchJson(200, []);
    renderAt("/exceptions", actor([]), <Link to="/fleet">Go to units</Link>);
    await titleIs("Exceptions, Sandbox Fleet");
    await userEvent.click(screen.getByRole("link", { name: "Go to units" }));
    await titleIs("Units, Sandbox Fleet");
  });

  it("opens /exceptions for ViewFleet alone and /at-risk with ViewValuation beside it", async () => {
    mockListsByPath();
    renderAt("/exceptions", actor(["ViewFleet"]));
    expect(await screen.findByRole("heading", { level: 1, name: "Exceptions" })).toBeDefined();
    cleanup();
    mockListsByPath();
    renderAt("/at-risk", actor(["ViewFleet", "ViewValuation"]));
    expect(await screen.findByRole("heading", { level: 1, name: "Value at risk" })).toBeDefined();
  });

  it("opens /exceptions/:exceptionId for ViewFleet", async () => {
    mockFetchJson(200, exceptionRecord());
    renderAt("/exceptions/r1", actor(["ViewFleet"]));
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Tread below removal threshold (FR-EXC-020)",
      }),
    ).toBeDefined();
  });

  it("opens /fleet/tyres/:tyreId/history for ManageAssets", async () => {
    mockFetchJson(200, tyreHistoryRecord());
    renderAt("/fleet/tyres/t1/history", actor(["ManageAssets"]));
    expect(await screen.findByRole("heading", { level: 1, name: "T-0412" })).toBeDefined();
    await titleIs("Tyre T-0412, Sandbox Fleet");
  });

  it("shows an unassigned driver's empty task list rather than an error", async () => {
    mockMyReads(200, [], { trip: null });
    renderAt("/my", actor(["CaptureInspection"]));
    expect(await screen.findByText("You are not on a trip.")).toBeDefined();
    expect(statusLines()).toEqual([]);
  });

  it("says once, above the greeting, that neither of a driver's lists could be read again", async () => {
    const client = testQueryClient();
    client.setQueryData(myTasksQuery().queryKey, []);
    client.setQueryData(myTripQuery().queryKey, { trip: null });
    mockMyReads(429, { code: "rate_limited" }, { code: "rate_limited" });
    renderAt("/my", actor(["CaptureInspection"]), undefined, client);

    const notice = await screen.findByText("We could not check your trip and your inspections.");
    const heading = screen.getByRole("heading", { level: 1 });
    expect(notice.compareDocumentPosition(heading)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getAllByRole("button", { name: "Check again" })).toHaveLength(1);
    expect(screen.getByText("You are not on a trip.")).toBeVisible();
  });

  it("surfaces a capability refusal on /api/my/tasks as an error, not an empty list", async () => {
    mockMyReads(403, { error: "forbidden" }, { error: "forbidden" });
    renderAt("/my", actor(["CaptureInspection"]));
    expect((await screen.findAllByRole("status")).length).toBeGreaterThan(0);
    expect(screen.queryByText(/nothing due/i)).toBeNull();
    expect(screen.queryByText("You are not on a trip.")).toBeNull();
  });

  it("sends the dev actor id from localStorage as X-User-ID on every request", async () => {
    const devActorId = "b85aef08-6081-80db-9d4d-dad38ae40545";
    window.localStorage.setItem(DEV_ACTOR_STORAGE_KEY, devActorId);
    const fetchMock = mockMyReads(200, [], { trip: null });
    renderAt("/my", actor(["CaptureInspection"]));
    await screen.findByText("You are not on a trip.");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([url]) => url).sort()).toEqual([
      "/api/my/tasks",
      "/api/my/trip",
    ]);
    for (const [, init] of fetchMock.mock.calls) {
      expect(new Headers(init?.headers).get("X-User-ID")).toBe(devActorId);
    }
  });

  it("waits for the actor before choosing a landing view", async () => {
    const controller = me({
      userId: "u1",
      displayName: "Nomsa",
      capabilities: ["ViewFleet", "CaptureInspection"],
    });
    let release!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => (release = resolve));
    vi.stubGlobal(
      "fetch",
      vi.fn(() => pending),
    );

    render(
      <ThemeContext value={{ branding, theme: deriveBrandTheme(branding.primaryColor) }}>
        <QueryClientProvider client={testQueryClient()}>
          <MemoryRouter initialEntries={["/"]}>
            <ActorProvider>
              <AppRoutes />
            </ActorProvider>
          </MemoryRouter>
        </QueryClientProvider>
      </ThemeContext>,
    );

    expect(screen.queryByRole("heading", { name: /inspections/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Refresh/ })).toBeNull();
    expect(screen.getByText("Loading your account…")).toBeVisible();

    release(new Response(JSON.stringify(controller), { status: 200 }));
    expect(await screen.findByRole("heading", { level: 1, name: "Dashboard" })).toBeDefined();
  });

  it("renders the add-a-unit screen for an actor holding ManageAssets", async () => {
    mockFetchJson(200, []);
    renderAt("/admin/units/new", actor(["ManageAssets"]));
    expect(await screen.findByRole("heading", { name: /add a unit/i })).toBeInTheDocument();
  });

  it("renders the add-a-user screen for an actor holding ManageUsers", async () => {
    renderAt("/admin/users/new", actor(["ManageUsers"]));
    expect(await screen.findByRole("heading", { name: /add a user/i })).toBeInTheDocument();
  });

  it("renders the add-a-user screen for an actor holding InviteDriver alone", async () => {
    renderAt("/admin/users/new", actor(["InviteDriver"]));
    expect(await screen.findByRole("heading", { name: /add a user/i })).toBeInTheDocument();
  });

  it("renders the tyre register for an actor holding ManageAssets", async () => {
    mockFetchJson(200, { tyres: [] });
    renderAt("/fleet/tyres", actor(["ViewFleet", "ManageAssets"]));
    expect(await screen.findByRole("heading", { name: /tyres/i })).toBeInTheDocument();
  });

  it("opens /settings for an actor holding ManageConfig", async () => {
    mockFetchJson(200, {
      fleet: {
        timezone: "Africa/Johannesburg",
        currency: "ZAR",
        pressureUnit: "KPA",
        distanceUnit: "KM",
        historyHorizon: null,
      },
      thresholds: [],
      consent: [],
      priceList: [],
      catalogue: { sizes: [], brands: [], patterns: [] },
      moneyVisible: true,
    });
    renderAt("/settings", actor(["ViewFleet", "ManageConfig"]));
    expect(await screen.findByRole("heading", { name: "Fleet settings" })).toBeInTheDocument();
  });

  it("renders the receive-tyre screen for an actor holding ManageAssets", async () => {
    mockFetchJson(200, { sizes: [], brands: [], patterns: [] });
    renderAt("/fleet/tyres/new", actor(["ViewFleet", "ManageAssets"]));
    expect(await screen.findByRole("heading", { name: /receive tyres/i })).toBeInTheDocument();
  });

  it("renders the unit screen at /fleet/units/:unitId for a ViewFleet holder", async () => {
    mockUnitReads({ u9: "HORSE-1" });
    renderAt("/fleet/units/u9", actor(["ViewFleet"]));
    expect(await screen.findByRole("heading", { name: "HORSE-1" })).toBeInTheDocument();
    await titleIs("Unit HORSE-1, Sandbox Fleet");
  });

  it("names the page, not the last unit, while the next unit is unread", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockUnitReads({ u1: "HORSE-1", u2: "HORSE-2" }, { u2: held });
    renderAt("/fleet/units/u1", actor(["ViewFleet"]), <Link to="/fleet/units/u2">Next unit</Link>);
    await titleIs("Unit HORSE-1, Sandbox Fleet");

    await userEvent.click(screen.getByRole("link", { name: "Next unit" }));
    await titleIs("Unit, Sandbox Fleet");
    release();
    await titleIs("Unit HORSE-2, Sandbox Fleet");
  });

  it("renders an inspection's page at /fleet/units/:unitId/inspections/:inspectionId for a ViewFleet holder", async () => {
    mockFetchJson(
      200,
      inspectionDetail({
        inspection: unitInspection({ inspectionId: "i1", fleetNumber: "LINK-6" }),
      }),
    );
    renderAt("/fleet/units/u9/inspections/i1", actor(["ViewFleet"]));
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent("LINK-6");
  });

  it("renders the fitments list at /fleet/fitments for a ViewFleet holder", async () => {
    mockFetchJson(200, []);
    renderAt("/fleet/fitments", actor(["ViewFleet"]));
    expect(await screen.findByRole("heading", { name: /fitments/i })).toBeInTheDocument();
  });

  it("renders the rigs screen at /fleet/rigs for a ViewFleet holder", async () => {
    mockFetchJson(200, []);
    renderAt("/fleet/rigs", actor(["ViewFleet"]));
    expect(await screen.findByRole("heading", { name: "Rigs" })).toBeInTheDocument();
  });

  it("shows Open rigs without the Set a rig form for a ViewFleet holder alone", async () => {
    mockFetchJson(200, []);
    renderAt("/fleet/rigs", actor(["ViewFleet"]));
    expect(await screen.findByRole("heading", { name: "Open rigs" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Set a rig" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Set rig" })).toBeNull();
  });

  it("renders the retread queue for an actor holding LogRetread", async () => {
    mockFetchJson(200, []);
    renderAt("/fleet/tyres/retreads", actor(["LogRetread"]));
    expect(await screen.findByRole("heading", { name: /retreads/i })).toBeInTheDocument();
  });
});
