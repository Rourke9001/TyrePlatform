import { afterEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { Link, MemoryRouter, Route, Routes } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";

import { ActorContext } from "./auth/actorContext";
import { ActorProvider } from "./auth/ActorProvider";
import { AppRoutes, UnitRoute } from "./routes";
import routesSource from "./routes.tsx?raw";
import { NAV_ITEMS } from "./shell/navigation";
import { deriveBrandTheme } from "./theme/derive";
import { ThemeContext } from "./theme/themeContext";
import type { Me } from "./auth/me";
import {
  dashboardBody,
  fitmentRow,
  inspectionDetail,
  me,
  requestedUrl,
  respond,
  testQueryClient,
  exceptionRecord,
  tyreHistoryRecord,
  unit,
  unitInspection,
  unitPosition,
} from "./test/fixtures";

const actor = (capabilities: string[]): Me =>
  me({ userId: "00000000-0000-0000-0000-000000000001", capabilities });

// fetch is stubbed with a real Response so every route can be driven to a
// specific status; a fresh Response per call, since a body can only be read
// once and /fleet/rigs drives two concurrent queries (TYRE-75).
function mockFetchJson(status: number, body: unknown): Mock<typeof fetch> {
  const mock: Mock<typeof fetch> = vi.fn();
  mock.mockImplementation(() => Promise.resolve(respond(status, body)));
  vi.stubGlobal("fetch", mock);
  return mock;
}

// The two list pages each expect their own body; any other read (the
// depots behind a depot name) answers an empty list.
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

// The driver's home reads two things; each answers its own body.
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

function renderAt(path: string, me: Me, beside?: ReactNode) {
  render(
    <ThemeContext value={{ branding, theme: deriveBrandTheme(branding.primaryColor) }}>
      <QueryClientProvider client={testQueryClient()}>
        <ActorContext.Provider value={{ actor: me, settled: true }}>
          <MemoryRouter initialEntries={[path]}>
            {beside}
            <AppRoutes />
          </MemoryRouter>
        </ActorContext.Provider>
      </QueryClientProvider>
    </ThemeContext>,
  );
}

// WCAG 2.4.2, TYRE-457: the tab names the page and the tenant.
const titleIs = (title: string) => waitFor(() => expect(document.title).toBe(title));

// Every route in routes.tsx, as it writes the path, and the page it names.
// A record's own name replaces its page once the record is read.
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
  "*": "Not found",
};

// The reads of the unit screen, for each unit in `units`. hold keeps a
// unit's own read pending until its promise settles, so a title can be read
// while the record is unread.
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
      // The trip panel, the schedule panel and the task list are part of
      // this screen, so their reads are stubbed too, or they'd render as
      // failed queries under a heading assertion that still passed.
      if (fleetNumber !== undefined && rest === "/trip")
        return respond(200, { trip: null, pulledBy: null });
      if (url === "/api/drivers") return respond(200, []);
      if (fleetNumber !== undefined && rest === "/inspection-tasks") return respond(200, []);
      // The inspections card and the condition on the plan (TYRE-325).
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

describe("AppRoutes", () => {
  it("lands a driver on their own work rather than a fleet view they cannot read", async () => {
    mockMyReads(200, [], { trip: null });
    renderAt("/", actor(["CaptureInspection"]));
    // Today greets the driver by the tenant's hour (TYRE-448, spec D7).
    expect(
      screen.getByRole("heading", { level: 1, name: /^(Morning|Afternoon|Evening)\b/ }),
    ).toBeDefined();
    await titleIs("My inspections, Sandbox Fleet");
  });

  it("lands a ViewFleet holder on the dashboard rather than the driver view", async () => {
    // The dashboard page also reads /api/spares and /api/depots, which
    // expect their own shapes; a one-body mock would hand them the
    // dashboard body and crash the filters, so this mock answers by path.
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

  // Each route names its page once, so a person with several tabs open, or a
  // screen reader announcing the page, never hears the same title twice
  // (WCAG 2.4.2, TYRE-457). A refused or hidden route still names its page.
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

  it("changes the title on navigation", async () => {
    mockFetchJson(200, []);
    renderAt("/exceptions", actor([]), <Link to="/fleet">Go to units</Link>);
    await titleIs("Exceptions, Sandbox Fleet");
    await userEvent.click(screen.getByRole("link", { name: "Go to units" }));
    await titleIs("Units, Sandbox Fleet");
  });

  // D7: a destination refuses out loud.
  it("refuses /at-risk out loud without ViewValuation", async () => {
    mockFetchJson(200, []);
    renderAt("/at-risk", actor(["ViewFleet"]));
    expect(await screen.findByRole("alert")).toHaveTextContent("You do not have permission");
  });

  it("refuses /exceptions out loud without ViewFleet", async () => {
    mockFetchJson(200, []);
    renderAt("/exceptions", actor(["CaptureInspection"]));
    expect(await screen.findByRole("alert")).toHaveTextContent("You do not have permission");
  });

  // Each list's gate is the one capability its API checks: ViewFleet for
  // /exceptions (exceptions.go), ViewValuation for /at-risk (valuation.go).
  it("opens /exceptions for ViewFleet alone and /at-risk with ViewValuation beside it", async () => {
    mockListsByPath();
    renderAt("/exceptions", actor(["ViewFleet"]));
    expect(await screen.findByRole("heading", { level: 1, name: "Exceptions" })).toBeDefined();
    cleanup();
    mockListsByPath();
    renderAt("/at-risk", actor(["ViewFleet", "ViewValuation"]));
    expect(await screen.findByRole("heading", { level: 1, name: "Value at risk" })).toBeDefined();
  });

  // TYRE-243 D9: a record opens from the list under the list's own gate.
  it("opens /exceptions/:exceptionId for ViewFleet and refuses it out loud without", async () => {
    mockFetchJson(200, exceptionRecord());
    renderAt("/exceptions/r1", actor(["ViewFleet"]));
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Tread below removal threshold (FR-EXC-020)",
      }),
    ).toBeDefined();
    cleanup();
    mockFetchJson(200, exceptionRecord());
    renderAt("/exceptions/r1", actor(["CaptureInspection"]));
    expect(await screen.findByRole("alert")).toHaveTextContent("You do not have permission");
  });

  // TYRE-287: a tyre's history opens under the register's own gate.
  it("opens /fleet/tyres/:tyreId/history for ManageAssets and refuses it out loud without", async () => {
    mockFetchJson(200, tyreHistoryRecord());
    renderAt("/fleet/tyres/t1/history", actor(["ManageAssets"]));
    expect(await screen.findByRole("heading", { level: 1, name: "T-0412" })).toBeDefined();
    await titleIs("Tyre T-0412, Sandbox Fleet");
    cleanup();
    mockFetchJson(200, tyreHistoryRecord());
    renderAt("/fleet/tyres/t1/history", actor(["ViewFleet"]));
    expect(await screen.findByRole("alert")).toHaveTextContent("You do not have permission");
    expect(screen.queryByText(/Loading/)).toBeNull();
  });

  it("renders a not-found view for an unknown path", () => {
    renderAt("/nowhere", actor(["ViewFleet"]));
    expect(screen.getByText(/not found/i)).toBeDefined();
  });

  // A pasted link or bookmark must be refused the same as the landing
  // redirect, not just hidden from the nav; RequireCapability hides
  // silently, so "refused" reads as the heading never appearing.
  it("shows nothing at /fleet for an actor who can only capture inspections", () => {
    renderAt("/fleet", actor(["CaptureInspection"]));
    expect(screen.queryByRole("heading", { name: /units/i })).toBeNull();
    // VehicleList is lazy, so with the guard gone and its chunk not yet
    // loaded this render shows only the Suspense fallback, and the heading
    // check alone would pass. The same holds for the two hidden pages below.
    expect(screen.queryByText(/loading/i)).toBeNull();
  });

  // GET /api/my/tasks returns 200 with [] for an unassigned driver. An empty
  // result is a legitimate answer, not a refusal, and must not render as one.
  it("shows an unassigned driver's empty task list rather than an error", async () => {
    mockMyReads(200, [], { trip: null });
    renderAt("/my", actor(["CaptureInspection"]));
    expect(await screen.findByText("You are not on a trip.")).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // The server re-checks the capability on every request (NFR-SEC-006); a
  // refusal reaching the client after the route already rendered must surface
  // as an error state, not silently look like an empty list.
  it("surfaces a capability refusal on /api/my/tasks as an error, not an empty list", async () => {
    mockMyReads(403, { error: "forbidden" }, { error: "forbidden" });
    renderAt("/my", actor(["CaptureInspection"]));
    expect((await screen.findAllByRole("alert")).length).toBeGreaterThan(0);
    expect(screen.queryByText(/nothing due/i)).toBeNull();
    expect(screen.queryByText("You are not on a trip.")).toBeNull();
  });

  // The API's dev actor middleware 401s any request missing X-User-ID, and
  // nothing else in this suite asserts on apiGet's headers, so this is the
  // only place a regression here would be caught.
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
    // Normalised through Headers: apiGet builds a plain object, but
    // HeadersInit also allows an array of pairs or a Headers instance, and
    // this must hold regardless of which shape apiGet chooses to send.
    for (const [, init] of fetchMock.mock.calls) {
      expect(new Headers(init?.headers).get("X-User-ID")).toBe(devActorId);
    }
  });

  // /capture is the one route that refuses out loud: a link followed to a
  // blank screen has no way to tell refusal from a broken app (NFR-USE-005);
  // the server re-checks regardless (NFR-SEC-006).
  it("explains a refusal at /capture rather than rendering nothing", () => {
    renderAt("/capture/11111111-1111-1111-1111-111111111111", actor(["ViewFleet"]));
    expect(screen.getByRole("alert")).toHaveTextContent(/permission/i);
  });

  // The redirect is one-shot and never revised after GET /api/me answers;
  // mounting the real provider is the only way to exercise that, since
  // renderAt injects the actor synchronously.
  it("waits for the actor before choosing a landing view", async () => {
    const controller = me({
      userId: "u1",
      displayName: "Nomsa",
      capabilities: ["ViewFleet", "CaptureInspection"],
    });
    // Deliberately not resolved yet: the assertion below is that nothing has
    // navigated while it is outstanding.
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
    expect(screen.queryByRole("heading", { name: "Dashboard" })).toBeNull();
    // Dashboard is lazy: rendered before the actor settles, this first
    // render shows the Suspense fallback, and the heading check alone
    // would pass whenever no earlier test had loaded the chunk.
    expect(screen.queryByText(/loading/i)).toBeNull();

    release(new Response(JSON.stringify(controller), { status: 200 }));
    expect(await screen.findByRole("heading", { level: 1, name: "Dashboard" })).toBeDefined();
  });

  it("tells an actor without the capability, rather than blanking the screen", () => {
    mockFetchJson(200, []);
    renderAt("/admin/units/new", actor(["CaptureInspection"]));
    expect(screen.getByRole("alert")).toHaveTextContent(/permission/i);
  });

  it("renders the add-a-unit screen for an actor holding ManageAssets", async () => {
    // The screen fetches the configuration library on mount; an unstubbed
    // relative-URL fetch throws in node, so stub it even though the heading
    // renders outside the query's branches.
    mockFetchJson(200, []);
    renderAt("/admin/units/new", actor(["ManageAssets"]));
    expect(await screen.findByRole("heading", { name: /add a unit/i })).toBeInTheDocument();
  });

  it("tells an actor without the capability, rather than blanking the screen, at /admin/users/new", () => {
    mockFetchJson(200, []);
    renderAt("/admin/users/new", actor(["CaptureInspection"]));
    expect(screen.getByRole("alert")).toHaveTextContent(/permission/i);
  });

  it("renders the add-a-user screen for an actor holding ManageUsers", async () => {
    renderAt("/admin/users/new", actor(["ManageUsers"]));
    expect(await screen.findByRole("heading", { name: /add a user/i })).toBeInTheDocument();
  });

  // D9 split the invite: a CONTROLLER or DEPOT_MANAGER holds InviteDriver and
  // not ManageUsers, and the whole point of the split is that they reach this
  // screen anyway (ADR-0011).
  it("renders the add-a-user screen for an actor holding InviteDriver alone", async () => {
    renderAt("/admin/users/new", actor(["InviteDriver"]));
    expect(await screen.findByRole("heading", { name: /add a user/i })).toBeInTheDocument();
  });

  it("tells an actor without the capability, rather than blanking the screen, at /fleet/tyres", () => {
    renderAt("/fleet/tyres", actor(["ViewFleet"]));
    expect(screen.getByRole("alert")).toHaveTextContent(/permission/i);
  });

  it("renders the tyre register for an actor holding ManageAssets", async () => {
    mockFetchJson(200, { tyres: [] });
    renderAt("/fleet/tyres", actor(["ViewFleet", "ManageAssets"]));
    expect(await screen.findByRole("heading", { name: /tyres/i })).toBeInTheDocument();
  });

  // The settings page is a manager's (ManageConfig); nothing on it is
  // editable, but it shows prices and consent.
  it("is reachable only with ManageConfig", async () => {
    renderAt("/settings", actor(["ViewFleet", "ManageAssets"]));
    expect(screen.getByRole("alert")).toHaveTextContent(/permission/i);
    cleanup();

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

  it("tells an actor without the capability, rather than blanking the screen, at /fleet/tyres/new", () => {
    renderAt("/fleet/tyres/new", actor(["ViewFleet"]));
    expect(screen.getByRole("alert")).toHaveTextContent(/permission/i);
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

  // TYRE-457: the unit's name is the title only while its own read stands. A
  // route that is not keyed (UnitRoute) keeps the screen mounted from one
  // unit to the next, so the last unit's name must not outlast its read.
  it("names the page, not the last unit, while the next unit is unread", async () => {
    let release = () => undefined;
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

  // A unit is reached by following a link from the unit list, so it is a
  // destination someone navigated to and says why it is refused, routes.tsx's
  // own rule, the same one /capture answers to.
  it("explains a refusal at /fleet/units/:unitId rather than rendering nothing", () => {
    renderAt("/fleet/units/u9", actor(["CaptureInspection"]));
    expect(screen.getByRole("alert")).toHaveTextContent(/permission/i);
    expect(screen.queryByRole("heading", { name: "HORSE-1" })).toBeNull();
    // UnitDetail is lazy: with the guard gone this first synchronous render
    // shows the Suspense fallback, or UnitDetail's own pending read once an
    // earlier test has loaded the chunk, and both say "Loading".
    expect(screen.queryByText(/loading/i)).toBeNull();
  });

  // TYRE-325: an inspection's page, a destination a link sends a reader to,
  // refuses out loud as the unit screen does.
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

  it("explains a refusal at an inspection's page rather than rendering nothing", () => {
    renderAt("/fleet/units/u9/inspections/i1", actor(["CaptureInspection"]));
    expect(screen.getByRole("alert")).toHaveTextContent(/permission/i);
    expect(screen.queryByText(/loading/i)).toBeNull();
  });

  // Unreachable through AppRoutes' own path table (:unitId never matches an
  // empty segment). Mirrors CaptureRoute's defensive shape, so this drives
  // UnitRoute directly rather than through a URL nothing can produce.
  it("renders not-found from UnitRoute itself when unitId is absent", () => {
    render(
      <MemoryRouter initialEntries={["/no-id"]}>
        <Routes>
          <Route path="/no-id" element={<UnitRoute />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByText(/not found/i)).toBeDefined();
  });

  it("renders the fitments list at /fleet/fitments for a ViewFleet holder", async () => {
    mockFetchJson(200, []);
    renderAt("/fleet/fitments", actor(["ViewFleet"]));
    expect(await screen.findByRole("heading", { name: /fitments/i })).toBeInTheDocument();
  });

  // D7 keeps the fitments list hidden rather than refused, like /fleet: it is
  // a menu destination, not somewhere a link inside the app sends a reader who
  // cannot read it.
  it("shows nothing at /fleet/fitments for an actor without ViewFleet", () => {
    renderAt("/fleet/fitments", actor(["CaptureInspection"]));
    expect(screen.queryByRole("heading", { name: /fitments/i })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    // Distinguishes RequireCapability's silent hide from the catch-all
    // NotFound route: the route must exist and hide, not be absent.
    expect(screen.queryByText(/not found/i)).toBeNull();
    expect(screen.queryByText(/loading/i)).toBeNull();
  });

  // "Rigs", exact: /rigs/i would also match the list's own "Open rigs" and
  // "Ended rigs" headings once rigs.isSuccess renders them.
  it("renders the rigs screen at /fleet/rigs for a ViewFleet holder", async () => {
    mockFetchJson(200, []);
    renderAt("/fleet/rigs", actor(["ViewFleet"]));
    expect(await screen.findByRole("heading", { name: "Rigs" })).toBeInTheDocument();
  });

  // U2: rig writes gate on ManageAssignments, reads on ViewFleet, the same
  // split D7 already drew for Fitments.
  it("shows nothing at /fleet/rigs for an actor without ViewFleet", () => {
    renderAt("/fleet/rigs", actor(["CaptureInspection"]));
    expect(screen.queryByRole("heading", { name: "Rigs" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/not found/i)).toBeNull();
    expect(screen.queryByText(/loading/i)).toBeNull();
  });

  // U2/D5: RigsScreen itself, not the route, gates Set a rig on
  // ManageAssignments. A ViewFleet-only actor reads the register and never
  // sees the write form.
  it("shows Open rigs without the Set a rig form for a ViewFleet holder alone", async () => {
    mockFetchJson(200, []);
    renderAt("/fleet/rigs", actor(["ViewFleet"]));
    expect(await screen.findByRole("heading", { name: "Open rigs" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Set a rig" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Set rig" })).toBeNull();
  });

  it("tells an actor without the capability, rather than blanking the screen, at /fleet/tyres/retreads", () => {
    renderAt("/fleet/tyres/retreads", actor(["ViewFleet"]));
    expect(screen.getByRole("alert")).toHaveTextContent(/permission/i);
  });

  it("renders the retread queue for an actor holding LogRetread", async () => {
    mockFetchJson(200, []);
    renderAt("/fleet/tyres/retreads", actor(["LogRetread"]));
    expect(await screen.findByRole("heading", { name: /retreads/i })).toBeInTheDocument();
  });
});
