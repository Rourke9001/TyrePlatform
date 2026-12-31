import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrowserRouter, Link } from "react-router";
import { beforeEach, describe, expect, it } from "vitest";

import type { UnitInspectionPage } from "./api/inspections";
import type { UnitTrip } from "./api/trips";
import { ActorContext } from "./auth/actorContext";
import { AppRoutes } from "./routes";
import { deriveBrandTheme } from "./theme/derive";
import { ThemeContext } from "./theme/themeContext";
import { fakeServer, ok, type Answer } from "./test/fakeServer";
import {
  dashboardBody,
  exceptionRecord,
  inspectionDetail,
  signedInAs,
  testQueryClient,
  unit,
  unitInspection,
  unitPosition,
} from "./test/fixtures";

interface Page {
  path: string;
  title: string;
}

const branding = { displayName: "Sandbox Fleet", primaryColor: "#E2202A", logoUrl: null };
const CAPABILITIES = ["ViewFleet", "ManageAssets", "ManageAssignments", "VoidInspection"];

const titled = (page: Page) => screen.findByRole("heading", { level: 1, name: page.title });

async function openBothThenGoBack(first: Page, next: Page) {
  const client = testQueryClient();
  window.history.pushState(null, "", first.path);
  render(
    <ThemeContext value={{ branding, theme: deriveBrandTheme(branding.primaryColor) }}>
      <ActorContext.Provider value={signedInAs({ capabilities: CAPABILITIES })}>
        <QueryClientProvider client={client}>
          <BrowserRouter>
            <Link to={next.path}>Next record</Link>
            <AppRoutes />
          </BrowserRouter>
        </QueryClientProvider>
      </ActorContext.Provider>
    </ThemeContext>,
  );
  await titled(first);
  await userEvent.click(screen.getByRole("link", { name: "Next record" }));
  await titled(next);
  await waitFor(() => expect(client.isFetching()).toBe(0));
  window.history.back();
  await titled(first);
}

async function goForwardTo(next: Page) {
  window.history.forward();
  await titled(next);
  expect(screen.queryByText("Loading…")).toBeNull();
}

describe("the next truck", () => {
  const FIRST = unit({ id: "a", fleetNumber: "SBX-H01", registration: "SBX101GP" });
  const NEXT = unit({ id: "b", fleetNumber: "SBX-H02", registration: "SBX102GP" });
  const pageOf = ({ id, fleetNumber }: typeof FIRST) => ({
    path: `/fleet/units/${id}`,
    title: fleetNumber,
  });
  const WHEELS = [unitPosition({ id: "p1", code: "POS1" })];
  const NO_INSPECTIONS: UnitInspectionPage = {
    inspections: [],
    nextAfter: null,
    latestInspectionId: null,
  };
  const OFF_TRIP: UnitTrip = { trip: null, pulledBy: null };
  const onTrip = ({ id, fleetNumber }: typeof FIRST): UnitTrip => ({
    trip: {
      id: `trip-${id}`,
      motive: { vehicleId: id, fleetNumber },
      driver: { userId: "d1", displayName: "Melusi" },
      startedAt: "2026-09-01T06:00:00Z",
      startedBy: null,
      endedAt: null,
      trailers: [],
    },
    pulledBy: null,
  });

  function serve(tripOf: (truck: typeof FIRST) => UnitTrip = () => OFF_TRIP) {
    const own = [FIRST, NEXT].flatMap((truck): [string, Answer][] => {
      const at = `GET /api/vehicles/${truck.id}`;
      return [
        [at, ok({ ...truck, positions: WHEELS })],
        [`${at}/fitments`, ok([])],
        [`${at}/trip`, ok(tripOf(truck))],
        [`${at}/trip-blockers`, ok([])],
        [`${at}/inspection-tasks`, ok([])],
        [`${at}/inspections`, ok(NO_INSPECTIONS)],
        [
          `GET /api/exceptions?vehicle=${truck.id}`,
          ok({ scope: dashboardBody().scope, judgedAt: "SUBMITTED_AT", exceptions: [] }),
        ],
      ];
    });
    fakeServer({
      ...Object.fromEntries(own),
      "GET /api/vehicles": ok([]),
      "GET /api/combinations": ok([]),
      "GET /api/depots": ok([]),
      "GET /api/operating-groups": ok([]),
      "GET /api/drivers": ok([
        { userId: "d1", displayName: "Melusi", staffNumber: null, onTrip: null },
      ]),
      "GET /api/tyres": ok({ tyres: [] }),
      "POST /api/vehicles/a/odometer-readings/check": ok({ previous: null, kmPerDay: null }),
    });
  }

  const trip = () => within(screen.getByRole("region", { name: "Trip" }));
  const field = (name: string) => screen.getByRole("textbox", { name });
  const status = () => screen.getByRole("combobox", { name: "Status" });
  const readOdometer = async () => {
    await userEvent.type(field("Odometer"), "412300");
    await userEvent.click(screen.getByRole("button", { name: "Check" }));
    await screen.findByRole("button", { name: "Record this reading" });
  };
  const chooseDisposed = async () => {
    await userEvent.selectOptions(status(), "DISPOSED");
    await userEvent.type(field("Reason"), "Written off");
  };

  it.each<[string, () => Promise<unknown>, () => void]>([
    [
      "a registration",
      () => userEvent.type(field("Registration"), "X"),
      () => expect(field("Registration")).toHaveValue("SBX102GP"),
    ],
    ["an odometer reading", readOdometer, () => expect(field("Odometer")).toHaveValue("")],
    [
      "a checked reading, one press from the record",
      readOdometer,
      () => expect(screen.queryByRole("button", { name: "Record this reading" })).toBeNull(),
    ],
    [
      "a status and the reason of a disposal",
      chooseDisposed,
      () => {
        expect(status()).toHaveValue("ACTIVE");
        expect(screen.queryByRole("textbox", { name: "Reason" })).toBeNull();
      },
    ],
    [
      "the chosen wheel",
      () => userEvent.click(screen.getByRole("button", { name: /POS1/ })),
      () => {
        expect(screen.queryByRole("heading", { name: "Position POS1" })).toBeNull();
        expect(screen.getByText(/^Pick a position on the plan/)).toBeInTheDocument();
      },
    ],
    [
      "the driver of a trip",
      async () => userEvent.selectOptions(await trip().findByLabelText("Driver"), "d1"),
      () => expect(trip().getByLabelText("Driver")).toHaveValue(""),
    ],
    [
      "the question about a disposal",
      async () => {
        await chooseDisposed();
        await userEvent.click(screen.getByRole("button", { name: "Set status" }));
        await screen.findByRole("dialog", { name: "Set SBX-H01 to Disposed?" });
      },
      () => expect(screen.queryByRole("dialog")).toBeNull(),
    ],
  ])("does not take over %s", async (_, enter, expectNone) => {
    serve();
    await openBothThenGoBack(pageOf(FIRST), pageOf(NEXT));
    await enter();
    await goForwardTo(pageOf(NEXT));
    expectNone();
  });

  it("does not take over the question about the end of a trip", async () => {
    serve(onTrip);
    await openBothThenGoBack(pageOf(FIRST), pageOf(NEXT));
    await userEvent.click(await screen.findByRole("button", { name: "End trip" }));
    await screen.findByRole("dialog", { name: "End the trip of SBX-H01?" });
    await goForwardTo(pageOf(NEXT));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("the next record of another kind", () => {
  beforeEach(() => {
    const inspectionOf = (inspectionId: string, fleetNumber: string) =>
      ok(inspectionDetail({ inspection: unitInspection({ inspectionId, fleetNumber }) }));
    const exceptionOf = (id: string, ruleName: string) =>
      ok(exceptionRecord({ exception: { id, ruleName }, moves: ["action"] }));
    fakeServer({
      "GET /api/vehicles/a/inspections/i1": inspectionOf("i1", "SBX-H01"),
      "GET /api/vehicles/b/inspections/i2": inspectionOf("i2", "SBX-H02"),
      "GET /api/exceptions/e1": exceptionOf("e1", "Pressure under"),
      "GET /api/exceptions/e2": exceptionOf("e2", "Pressure over"),
    });
  });

  it("does not take over the question about an inspection", async () => {
    const next = { path: "/fleet/units/b/inspections/i2", title: "Inspection of SBX-H02" };
    await openBothThenGoBack(
      { path: "/fleet/units/a/inspections/i1", title: "Inspection of SBX-H01" },
      next,
    );
    await userEvent.click(screen.getByRole("button", { name: "Void inspection" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Reason" }), "Wrong truck");
    await goForwardTo(next);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not take over the question about an exception", async () => {
    const next = { path: "/exceptions/e2", title: "Pressure over (FR-EXC-020)" };
    await openBothThenGoBack(
      { path: "/exceptions/e1", title: "Pressure under (FR-EXC-020)" },
      next,
    );
    await userEvent.click(screen.getByRole("button", { name: "Mark actioned" }));
    await screen.findByRole("dialog");
    await goForwardTo(next);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
