import { afterEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { Link, MemoryRouter } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";

import { ActorContext } from "./auth/actorContext";
import { ActorProvider } from "./auth/ActorProvider";
import { AppRoutes } from "./routes";
import routesSource from "./routes.tsx?raw";
import { NAV_ITEMS } from "./shell/navigation";
import boundarySource from "./shell/RouteErrorBoundary.tsx?raw";
import { deriveBrandTheme } from "./theme/derive";
import { ThemeContext } from "./theme/themeContext";
import type { Me } from "./auth/me";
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

function renderAt(path: string, me: Me, beside?: ReactNode) {
  render(
    <ThemeContext value={{ branding, theme: deriveBrandTheme(branding.primaryColor) }}>
      <QueryClientProvider client={testQueryClient()}>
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
  "*": "Not found",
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

  it("opens /exceptions for ViewFleet alone and /at-risk with ViewValuation beside it", async () => {
    mockListsByPath();
    renderAt("/exceptions", actor(["ViewFleet"]));
    expect(await screen.findByRole("heading", { level: 1, name: "Exceptions" })).toBeDefined();
    cleanup();
    mockListsByPath();
    renderAt("/at-risk", actor(["ViewFleet", "ViewValuation"]));
    expect(await screen.findByRole("heading", { level: 1, name: "Value at risk" })).toBeDefined();
  });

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

  it("shows nothing at /fleet for an actor who can only capture inspections", () => {
    renderAt("/fleet", actor(["CaptureInspection"]));
    expect(screen.queryByRole("heading", { name: /units/i })).toBeNull();
    expect(screen.queryByText(/loading/i)).toBeNull();
  });

  it("shows an unassigned driver's empty task list rather than an error", async () => {
    mockMyReads(200, [], { trip: null });
    renderAt("/my", actor(["CaptureInspection"]));
    expect(await screen.findByText("You are not on a trip.")).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("surfaces a capability refusal on /api/my/tasks as an error, not an empty list", async () => {
    mockMyReads(403, { error: "forbidden" }, { error: "forbidden" });
    renderAt("/my", actor(["CaptureInspection"]));
    expect((await screen.findAllByRole("alert")).length).toBeGreaterThan(0);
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

  it("explains a refusal at /capture rather than rendering nothing", () => {
    renderAt("/capture/11111111-1111-1111-1111-111111111111", actor(["ViewFleet"]));
    expect(screen.getByRole("alert")).toHaveTextContent(/permission/i);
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
    expect(screen.queryByRole("heading", { name: "Dashboard" })).toBeNull();
    expect(screen.queryByText(/loading/i)).toBeNull();

    release(new Response(JSON.stringify(controller), { status: 200 }));
    expect(await screen.findByRole("heading", { level: 1, name: "Dashboard" })).toBeDefined();
  });

  it("tells an actor without the capability, rather than blanking the screen, at /admin/units/new", () => {
    mockFetchJson(200, []);
    renderAt("/admin/units/new", actor(["CaptureInspection"]));
    expect(screen.getByRole("alert")).toHaveTextContent(/permission/i);
  });

  it("renders the add-a-unit screen for an actor holding ManageAssets", async () => {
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

  it("opens /settings only for an actor holding ManageConfig", async () => {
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

  it("explains a refusal at /fleet/units/:unitId rather than rendering nothing", () => {
    renderAt("/fleet/units/u9", actor(["CaptureInspection"]));
    expect(screen.getByRole("alert")).toHaveTextContent(/permission/i);
    expect(screen.queryByRole("heading", { name: "HORSE-1" })).toBeNull();
    expect(screen.queryByText(/loading/i)).toBeNull();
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

  it("explains a refusal at an inspection's page rather than rendering nothing", () => {
    renderAt("/fleet/units/u9/inspections/i1", actor(["CaptureInspection"]));
    expect(screen.getByRole("alert")).toHaveTextContent(/permission/i);
    expect(screen.queryByText(/loading/i)).toBeNull();
  });

  it("renders the fitments list at /fleet/fitments for a ViewFleet holder", async () => {
    mockFetchJson(200, []);
    renderAt("/fleet/fitments", actor(["ViewFleet"]));
    expect(await screen.findByRole("heading", { name: /fitments/i })).toBeInTheDocument();
  });

  it("shows nothing at /fleet/fitments for an actor without ViewFleet", () => {
    renderAt("/fleet/fitments", actor(["CaptureInspection"]));
    expect(screen.queryByRole("heading", { name: /fitments/i })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/not found/i)).toBeNull();
    expect(screen.queryByText(/loading/i)).toBeNull();
  });

  it("renders the rigs screen at /fleet/rigs for a ViewFleet holder", async () => {
    mockFetchJson(200, []);
    renderAt("/fleet/rigs", actor(["ViewFleet"]));
    expect(await screen.findByRole("heading", { name: "Rigs" })).toBeInTheDocument();
  });

  it("shows nothing at /fleet/rigs for an actor without ViewFleet", () => {
    renderAt("/fleet/rigs", actor(["CaptureInspection"]));
    expect(screen.queryByRole("heading", { name: "Rigs" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/not found/i)).toBeNull();
    expect(screen.queryByText(/loading/i)).toBeNull();
  });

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
