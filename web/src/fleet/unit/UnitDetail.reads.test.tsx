import { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { UnitDetail } from "./UnitDetail";
import { unitInspectionsKey, unitKey } from "./queryKeys";
import type { Rig } from "../../api/combinations";
import { TimedOut } from "../../api/deadline";
import { officeQueryClient } from "../../api/queryClient";
import type { Driver, UnitTrip } from "../../api/trips";
import type { Unit } from "../../api/units";
import type { FleetUnit } from "../../api/vehicles";
import {
  type Answer,
  dropped,
  held,
  type FakeServer,
  fakeServer,
  noContent,
  ok,
  refuse,
} from "../../test/fakeServer";
import {
  dashboardBody,
  exceptionRow,
  openFitment,
  renderWithActor,
  testQueryClient,
  unit,
  unitInspection,
  unitPosition,
} from "../../test/fixtures";
import { offTheNetwork } from "../../test/withoutSignal";
import { statusLines } from "../../test/statusLines";

const TRUCK = "GET /api/vehicles/u9";
const COLOURS = "GET /api/exceptions?vehicle=u9";
const LATEST = "GET /api/vehicles/u9/inspections";
const FITMENTS = "GET /api/vehicles/u9/fitments";
const TRIP = "GET /api/vehicles/u9/trip";
const DUE = "GET /api/vehicles/u9/trip-blockers";
const TASKS = "GET /api/vehicles/u9/inspection-tasks";
const RIGS = "GET /api/combinations";
const DRIVERS = "GET /api/drivers";
const UNITS = "GET /api/vehicles";
const READS = [TRUCK, COLOURS, LATEST, FITMENTS, TRIP, DUE, TASKS, RIGS, DRIVERS, UNITS];

const HORSE = unit({
  id: "u9",
  hasOdometer: false,
  positions: [
    unitPosition({ id: "p1", code: "POS1" }),
    unitPosition({
      id: "p2",
      code: "POS2",
      side: "RIGHT",
      fitment: openFitment({ fitmentId: "f2", tyreId: "t1", displayCode: "TY100" }),
    }),
  ],
});

const trailer = (id: string, fleetNumber: string): FleetUnit => ({
  id,
  fleetNumber,
  registration: null,
  unitKind: "TRAILER",
  status: "ACTIVE",
});

const RIG: Rig = {
  id: "r1",
  motiveVehicleId: "u9",
  motiveFleetNumber: "HORSE-1",
  effectiveFrom: "2026-08-01T06:00:00Z",
  effectiveTo: null,
  members: [
    { vehicleId: "u9", fleetNumber: "HORSE-1", sequence: 1, descriptor: null, unitKind: "HORSE" },
    { vehicleId: "u5", fleetNumber: "LINK-5", sequence: 2, descriptor: null, unitKind: "TRAILER" },
  ],
};

const MELUSI: Driver = { userId: "d1", displayName: "Melusi", staffNumber: null, onTrip: null };
const OFF_TRIP: UnitTrip = { trip: null, pulledBy: null };
const CRITICAL = exceptionRow({
  subjectId: "t1",
  vehicleId: "u9",
  positionCode: "POS2",
  severity: "CRITICAL",
});

const boom = refuse(500, "internal", "pool closed");
const colours = (...exceptions: unknown[]) =>
  ok({ scope: dashboardBody().scope, judgedAt: "SUBMITTED_AT", exceptions });

function serve(more: Record<string, Answer | Answer[]> = {}): FakeServer {
  return fakeServer({
    [TRUCK]: ok(HORSE),
    [COLOURS]: colours(),
    [LATEST]: ok({ inspections: [], nextAfter: null, latestInspectionId: null }),
    [FITMENTS]: ok([]),
    [TRIP]: ok(OFF_TRIP),
    [DUE]: ok([]),
    [`${DUE}?addTrailers=u6`]: ok([]),
    [TASKS]: ok([]),
    [RIGS]: ok([RIG]),
    "GET /api/vehicles/u5": ok(unit({ id: "u5", fleetNumber: "LINK-5", unitKind: "TRAILER" })),
    [DRIVERS]: ok([MELUSI]),
    [UNITS]: ok([trailer("u5", "LINK-5"), trailer("u6", "LINK-6"), trailer("u7", "LINK-7")]),
    "GET /api/depots": ok([]),
    "GET /api/operating-groups": ok([]),
    "GET /api/tyres": ok({ tyres: [] }),
    ...more,
  });
}

function openPage(
  capabilities = ["ViewFleet", "ManageAssets", "ManageAssignments"],
  client: QueryClient = testQueryClient(),
) {
  return {
    client,
    user: userEvent.setup(),
    ...renderWithActor(<UnitDetail unitId="u9" />, { capabilities, withRouter: true, client }),
  };
}

const card = (name: string) => screen.findByRole("region", { name });

describe("what the truck page says of its reads", () => {
  it("asks for the truck, its colours, its rig and its fitments at once, and each one once", async () => {
    const server = serve({ [TRUCK]: () => new Promise<Response>(() => undefined) });
    const { unmount } = openPage();
    await waitFor(() => {
      for (const line of [TRUCK, COLOURS, RIGS, FITMENTS])
        expect(server.sent(line)).toHaveLength(1);
    });
    unmount();

    const all = serve();
    const { client } = openPage();
    await screen.findByRole("heading", { level: 1, name: "HORSE-1" });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    const twoReadsAsk = 2;
    for (const line of READS)
      expect([line, all.sent(line).length]).toEqual([line, line === LATEST ? twoReadsAsk : 1]);
  });

  it.each([
    [
      404,
      "We could not find this truck.",
      "It may have been removed, or it may be outside your depots.",
    ],
    [403, "You are not allowed to see this truck.", "Ask a controller if you need it."],
  ])("a truck that answers %d is said after one request, with the way to Units", async (...row) => {
    const [status, lead, rest] = row;
    const server = serve({ [TRUCK]: refuse(status, "not_found", "no such unit") });
    openPage(["ViewFleet"]);
    expect(await screen.findByRole("heading", { level: 1, name: lead })).toBeInTheDocument();
    expect(screen.getByText(rest)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to Units" })).toHaveAttribute("href", "/fleet");
    expect(server.sent(TRUCK)).toHaveLength(1);
  });

  it("a trip that fails from the start is said in both its cards, and one press serves both", async () => {
    const server = serve({ [TRIP]: boom });
    const { user } = openPage();
    const trip = await card("Trip");
    const schedule = await card("Schedule an inspection");
    expect(await within(trip).findByText("We could not load its trip.")).toBeInTheDocument();
    expect(within(schedule).getByText("We could not load its trip.")).toBeInTheDocument();
    expect(within(schedule).queryByLabelText("Driver")).toBeNull();
    expect(within(schedule).getByRole("button", { name: "Schedule inspection" })).toBeEnabled();

    server.now(TRIP, ok(OFF_TRIP));
    const before = server.sent(TRIP).length;
    await user.click(within(schedule).getByRole("button", { name: "Try again" }));
    expect(await within(trip).findByText("Not on a trip.")).toBeInTheDocument();
    expect(within(schedule).getByLabelText("Driver")).toHaveFocus();
    expect(server.sent(TRIP)).toHaveLength(before + 1);
    expect(screen.queryByText("We could not load its trip.")).toBeNull();
  });

  it("rigs and drivers that fail from the start are said at each box, and one press serves one read", async () => {
    const server = serve({ [RIGS]: boom, [DRIVERS]: boom });
    const { user } = openPage();
    const trip = await card("Trip");
    await within(trip).findByText("We could not load the drivers.");
    await within(trip).findByText("We could not load the rigs.");
    const schedule = await card("Schedule an inspection");
    expect(within(schedule).getByText("We could not load the drivers.")).toBeInTheDocument();
    expect(screen.getAllByText("We could not load the rigs.")).toHaveLength(3);
    expect(screen.getAllByText("We could not load the drivers.")).toHaveLength(2);

    server.now(DRIVERS, ok([MELUSI]));
    server.now(RIGS, ok([RIG]));
    const asked = server.sent(DRIVERS).length;
    await user.click(within(schedule).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByText("We could not load the drivers.")).toBeNull());
    expect(server.sent(DRIVERS)).toHaveLength(asked + 1);
    expect(screen.getAllByRole("option", { name: "Melusi" })).toHaveLength(2);
    expect(screen.getAllByText("We could not load the rigs.")).toHaveLength(3);

    await user.click(within(trip).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("link", { name: "LINK-5" })).toBeInTheDocument();
    expect(within(trip).getByLabelText("Add a trailer")).toHaveFocus();
    expect(statusLines()).toEqual([]);
  });

  describe("the past inspections", () => {
    const OLDER = `${LATEST}?after=i1`;
    const pageOf = (id: string, nextAfter: string | null) =>
      ok({
        inspections: [unitInspection({ inspectionId: id })],
        nextAfter,
        latestInspectionId: null,
      });
    const rows = () =>
      within(screen.getByRole("table", { name: "Inspections, newest first" })).getAllByRole("row")
        .length - 1;

    async function withOlder(older: Answer, client?: QueryClient) {
      const server = serve({ [LATEST]: pageOf("i1", "i1"), [OLDER]: older });
      const opened = openPage(undefined, client);
      await opened.user.click(
        await screen.findByRole("button", { name: "Show older inspections" }),
      );
      return { server, ...opened };
    }

    it("an older page that fails is said at its button and nowhere else", async () => {
      const answer = held();
      await withOlder(answer.answer);
      const button = screen.getByRole("button", { name: "Show older inspections" });
      const line = within(button.parentElement!).getByRole("status");
      expect(line).toBeEmptyDOMElement();
      answer.settle(boom);
      await waitFor(() =>
        expect(line).toHaveTextContent("We could not load the older inspections."),
      );
      expect(statusLines()).toHaveLength(1);
      expect(rows()).toBe(1);
    });

    it("an older page that runs out of time is said there at once, while it is asked for again", async () => {
      const cutOff: Answer = () => Promise.reject(new TimedOut("request"));
      const slow = new QueryClient({
        defaultOptions: { queries: { retry: 1, retryDelay: 60_000 } },
      });
      const { client } = await withOlder(cutOff, slow);
      const failures = () => client.getQueryState(unitInspectionsKey("u9"))?.fetchFailureCount;
      await waitFor(() => expect(failures()).toBe(1));
      expect(await screen.findByText("We could not load the older inspections.")).toBeVisible();
      expect(statusLines()).toHaveLength(1);
      expect(rows()).toBe(1);
    });

    it("an older page without signal says so, and comes when the signal is back", async () => {
      const { server } = await withOlder(boom);
      await screen.findByText("We could not load the older inspections.");
      server.now(OLDER, pageOf("i0", null));
      const user = userEvent.setup();
      await offTheNetwork(async () => {
        await user.click(screen.getByRole("button", { name: "Show older inspections" }));
        expect(await screen.findByText("You have no signal.")).toBeVisible();
      });
      await user.click(screen.getByRole("button", { name: "Show older inspections" }));
      await waitFor(() => expect(rows()).toBe(2));
      expect(document.body).not.toHaveFocus();
    });

    const press = () =>
      userEvent.click(screen.getByRole("button", { name: "Show older inspections" }));

    it.each([
      ["pressed for the first time", false],
      ["after the server had failed", true],
    ])("no signal stands at the button until it is back, %s", async (_, failedBefore) => {
      const client = officeQueryClient();
      const { queries } = client.getDefaultOptions();
      client.setDefaultOptions({ queries: { ...queries, retryDelay: 0 } });
      const server = serve({ [LATEST]: pageOf("i1", "i1"), [OLDER]: boom });
      openPage(undefined, client);
      await screen.findByRole("button", { name: "Show older inspections" });
      if (failedBefore) {
        await press();
        await screen.findByText("We could not load the older inspections.");
      }
      server.now(OLDER, pageOf("i0", null));
      await offTheNetwork(async () => {
        await press();
        await waitFor(() =>
          expect(client.getQueryState(unitInspectionsKey("u9"))?.fetchStatus).toBe("paused"),
        );
        expect(await screen.findByText("You have no signal.")).toBeVisible();
        expect(screen.queryByText("We could not load the older inspections.")).toBeNull();
        expect(screen.getByRole("button", { name: "Show older inspections" })).toHaveAttribute(
          "aria-busy",
        );
      });
      await waitFor(() => expect(rows()).toBe(2));
      expect(statusLines()).toEqual([]);
    });

    it("an older page that failed is still said while the list is read again", async () => {
      const { server, client } = await withOlder(boom);
      await screen.findByText("We could not load the older inspections.");
      const reply = held();
      server.now(LATEST, reply.answer);
      act(() => void client.refetchQueries({ queryKey: unitInspectionsKey("u9") }));
      await waitFor(() => expect(client.isFetching()).toBe(1));
      expect(screen.getByText("We could not load the older inspections.")).toBeVisible();
      expect(screen.queryByText("We could not check the past inspections.")).toBeNull();
      reply.settle(pageOf("i1", "i1"));
      await waitFor(() => expect(statusLines()).toEqual([]));
    });

    it("a refresh that fails keeps every page, in the page's notice", async () => {
      const { server, client } = await withOlder(pageOf("i0", null));
      await waitFor(() => expect(rows()).toBe(2));
      server.now(LATEST, boom);
      await act(() => client.refetchQueries());
      expect(
        await screen.findByText("We could not check the past inspections."),
      ).toBeInTheDocument();
      expect(rows()).toBe(2);
    });
  });

  it("keeps everything chosen and typed when every read fails on a refresh, with one notice", async () => {
    const server = serve();
    const { user, client } = openPage();
    const trip = await card("Trip");
    await within(trip).findByRole("option", { name: "Melusi" });
    await within(trip).findByRole("option", { name: "LINK-6" });
    await user.selectOptions(within(trip).getByLabelText("Driver"), "d1");
    await user.selectOptions(within(trip).getByLabelText("Add a trailer"), "u6");
    await user.click(within(trip).getByRole("button", { name: "Add" }));
    await user.selectOptions(within(trip).getByLabelText("Add a trailer"), "u7");
    const description = screen.getByRole("textbox", { name: "Description" });
    await user.type(description, "Bull bar");
    await waitFor(() => expect(client.isFetching()).toBe(0));

    for (const line of [...READS, `${DUE}?addTrailers=u6`]) server.now(line, dropped);
    for (const line of ["depots", "operating-groups"]) server.now(`GET /api/${line}`, dropped);
    await act(() => client.refetchQueries());

    expect(
      await screen.findByText(/^The server could not be reached\. What you see was read at/),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Check again" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
    expect(screen.getByText("We could not check its colours.")).toBeInTheDocument();
    expect(description).toHaveFocus();
    expect(description).toHaveValue("Bull bar");
    expect(within(trip).getByLabelText("Driver")).toHaveValue("d1");
    expect(within(trip).getByLabelText("Add a trailer")).toHaveValue("u7");
    expect(within(trip).getByRole("list", { name: "Trailers to add" })).toHaveTextContent("LINK-6");
    expect(within(trip).getByRole("button", { name: "Start trip" })).toBeEnabled();
  });

  it("starts a trip on the due inspections it has, after leaving the page and coming back without signal", async () => {
    serve();
    const first = openPage();
    await screen.findByRole("option", { name: "LINK-7" });
    await waitFor(() => expect(first.client.isFetching()).toBe(0));
    first.unmount();

    await offTheNetwork(async () => {
      openPage(undefined, first.client);
      const trip = await card("Trip");
      await userEvent.selectOptions(within(trip).getByLabelText("Driver"), "d1");
      expect(within(trip).getByRole("button", { name: "Start trip" })).toBeEnabled();
      expect(screen.getAllByRole("alert").map((line) => line.textContent)).toContainEqual(
        expect.stringMatching(/^You have no signal\.What you see was read at \d\d:\d\d\.$/),
      );
    });
  });

  it("draws no colour on a new tyre, nor the old one's, when the colours fail after a removal", async () => {
    const server = serve({
      [COLOURS]: colours(CRITICAL),
      "POST /api/fitments/f2/remove": noContent,
    });
    const { client } = openPage();
    await screen.findByRole("button", { name: "Position POS2: TY100, Critical" });

    const changed: Unit = {
      ...HORSE,
      positions: [
        HORSE.positions[0],
        { ...HORSE.positions[1], fitment: openFitment({ tyreId: "t2", displayCode: "TY200" }) },
      ],
    };
    server.now(TRUCK, ok(changed));
    server.now(COLOURS, boom);
    await act(() => client.invalidateQueries());

    expect(await screen.findByRole("button", { name: "Position POS2: TY200" })).toBeInTheDocument();
    expect(await screen.findByText("We could not check its colours.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Critical/ })).toBeNull();
  });

  it("keeps the picked position and its half typed form while the colours come and go", async () => {
    const server = serve();
    const { user, client } = openPage();
    await user.click(await screen.findByRole("button", { name: "Position POS1: empty" }));
    const tread = await screen.findByRole("textbox", { name: "Tread (mm)" });
    await user.type(tread, "14");
    server.now(COLOURS, boom);
    await act(() => client.refetchQueries());
    expect(await screen.findByText("We could not check its colours.")).toBeInTheDocument();
    expect(tread).toHaveValue("14");
    expect(tread).toHaveFocus();
  });

  it("the edit form follows the newest read of the truck, and sends only what was typed", async () => {
    const server = serve({ "PATCH /api/vehicles/u9": ok(HORSE) });
    const { user, client } = openPage();
    await user.type(await screen.findByRole("textbox", { name: "Description" }), "Bull bar");
    server.now(TRUCK, ok({ ...HORSE, registration: "SBX777GP" }));
    await act(() => client.refetchQueries({ queryKey: unitKey("u9") }));
    expect(await screen.findByRole("textbox", { name: "Registration" })).toHaveValue("SBX777GP");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("The unit was saved.");
    expect(server.sent("PATCH /api/vehicles/u9")).toEqual([
      { description: "Bull bar", seen: { description: "" } },
    ]);

    server.now(TRUCK, ok({ ...HORSE, registration: "SBX888GP" }));
    await act(() => client.refetchQueries({ queryKey: unitKey("u9") }));
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Registration" })).toHaveValue("SBX888GP"),
    );
  });

  it("a rig line that waits says nothing, for a technician too", async () => {
    serve({ [RIGS]: [() => new Promise<Response>(() => undefined)] });
    openPage(["ViewFleet"]);
    await screen.findByRole("heading", { level: 1, name: "HORSE-1" });
    expect(screen.queryByText("Loading the rigs…")).toBeNull();
  });

  it("a rig line that failed says so where only that line reads the rigs", async () => {
    serve({ [RIGS]: boom });
    openPage(["ViewFleet"]);
    expect(await screen.findByText("We could not load the rigs.")).toBeInTheDocument();
  });

  it("a list of open inspections says that the drivers failed once, and not in each row", async () => {
    const task = (id: string) => ({
      id,
      vehicleId: "u9",
      fleetNumber: "HORSE-1",
      dueAt: "2026-09-04T22:30:00Z",
      state: "OPEN",
      overdue: false,
      escalated: false,
      responsibleUserId: null,
      responsibleDisplayName: null,
      responsibleVia: null,
    });
    serve({ [TASKS]: ok([task("k1"), task("k2")]), [DRIVERS]: boom });
    openPage();
    const open = await card("Open inspections");
    expect(await within(open).findAllByText("We could not load the drivers.")).toHaveLength(1);
    expect(within(open).getAllByRole("row")).toHaveLength(3);
    expect(within(open).queryByRole("button", { name: "Nominate" })).toBeNull();
  });
});
