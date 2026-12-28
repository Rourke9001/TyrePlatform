import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { TripPanel } from "./TripPanel";
import {
  driversKey,
  rigsKey,
  tripBlockersPrefix,
  unitTasksPrefix,
  unitTripsPrefix,
  vehiclesKey,
} from "./queryKeys";
import { ActorContext } from "../../auth/actorContext";
import { getDevTenantId } from "../../api/devTenant";
import type { Rig } from "../../api/combinations";
import type { Driver, Trip, TripBlocker, TripUnit, UnitTrip } from "../../api/trips";
import type { FleetUnit } from "../../api/vehicles";
import {
  type Answer,
  dropped,
  type FakeServer,
  fakeServer,
  held,
  ok,
  refuse,
} from "../../test/fakeServer";
import { signedInAs, testQueryClient, unit } from "../../test/fixtures";
import { keptWhole } from "../../test/keptWhole";
import { said } from "../../test/said";
import { withoutSignal } from "../../test/withoutSignal";

const TENANT = getDevTenantId() ?? "default";
const HORSE = unit({ id: "u9", fleetNumber: "HORSE-1", unitKind: "HORSE" });
const TRAILER = unit({ id: "u5", fleetNumber: "LINK-5", unitKind: "TRAILER" });

const TRIP: Trip = {
  id: "tr1",
  motive: { vehicleId: "u9", fleetNumber: "HORSE-1" },
  driver: { userId: "d1", displayName: "Melusi" },
  startedAt: "2026-09-01T06:00:00Z",
  startedBy: { userId: "c1", displayName: "Nomsa" },
  endedAt: null,
  trailers: [
    { vehicleId: "u5", fleetNumber: "LINK-5" },
    { vehicleId: "u6", fleetNumber: "LINK-6" },
  ],
};

const DRIVERS: Driver[] = [
  { userId: "d1", displayName: "Melusi", staffNumber: null, onTrip: null },
  {
    userId: "d2",
    displayName: "Sipho",
    staffNumber: null,
    onTrip: { vehicleId: "u8", fleetNumber: "HORSE-8" },
  },
];

const VEHICLES: FleetUnit[] = [
  { id: "u9", fleetNumber: "HORSE-1", registration: null, unitKind: "HORSE", status: "ACTIVE" },
  { id: "u5", fleetNumber: "LINK-5", registration: null, unitKind: "TRAILER", status: "ACTIVE" },
  { id: "u6", fleetNumber: "LINK-6", registration: null, unitKind: "TRAILER", status: "ACTIVE" },
  { id: "u7", fleetNumber: "LINK-7", registration: null, unitKind: "TRAILER", status: "ACTIVE" },
  { id: "u3", fleetNumber: "LINK-3", registration: null, unitKind: "TRAILER", status: "DISPOSED" },
  { id: "u2", fleetNumber: "LINK-2", registration: null, unitKind: "TRAILER", status: "ACTIVE" },
];

const RIGS: Rig[] = [
  {
    id: "r1",
    motiveVehicleId: "u9",
    motiveFleetNumber: "HORSE-1",
    effectiveFrom: "2026-08-01T06:00:00Z",
    effectiveTo: null,
    members: [
      { vehicleId: "u9", fleetNumber: "HORSE-1", sequence: 1, descriptor: null, unitKind: "HORSE" },
      {
        vehicleId: "u5",
        fleetNumber: "LINK-5",
        sequence: 2,
        descriptor: null,
        unitKind: "TRAILER",
      },
    ],
  },
  {
    id: "r8",
    motiveVehicleId: "u8",
    motiveFleetNumber: "HORSE-8",
    effectiveFrom: "2026-08-01T06:00:00Z",
    effectiveTo: null,
    members: [
      { vehicleId: "u8", fleetNumber: "HORSE-8", sequence: 1, descriptor: null, unitKind: "HORSE" },
      {
        vehicleId: "u2",
        fleetNumber: "LINK-2",
        sequence: 2,
        descriptor: null,
        unitKind: "TRAILER",
      },
    ],
  },
];

const READ_TRIP = "GET /api/vehicles/u9/trip";
const READ_VEHICLES = "GET /api/vehicles";
const READ_RIGS = "GET /api/combinations";
const DUE = "GET /api/vehicles/u9/trip-blockers";
const START = "POST /api/trips";
const END = "POST /api/trips/tr1/end";

const ON_TRIP: UnitTrip = { trip: TRIP, pulledBy: null };
const OFF_TRIP: UnitTrip = { trip: null, pulledBy: null };

function serve(state: UnitTrip, more: Record<string, Answer | Answer[]> = {}): FakeServer {
  return fakeServer({
    [READ_TRIP]: ok(state),
    [READ_VEHICLES]: ok(VEHICLES),
    [READ_RIGS]: ok(RIGS),
    [DUE]: ok([]),
    "GET /api/drivers": ok(DRIVERS),
    ...more,
  });
}

function dueInspection({ vehicleId, fleetNumber }: TripUnit, dueAt: string): TripBlocker {
  return { taskId: `due-${fleetNumber}`, vehicleId, fleetNumber, dueAt };
}

function renderPanel(
  capabilities: string[] = ["ViewFleet", "ManageAssignments"],
  forUnit = HORSE,
  client: QueryClient = testQueryClient(),
) {
  render(
    <ActorContext.Provider value={signedInAs({ capabilities })}>
      <QueryClientProvider client={client}>
        <TripPanel unit={forUnit} />
      </QueryClientProvider>
    </ActorContext.Provider>,
  );
  return client;
}

function expectInvalidated(calls: readonly (readonly unknown[])[]) {
  const keys = calls.map((c) => JSON.stringify((c[0] as { queryKey: unknown }).queryKey));
  for (const key of [
    unitTripsPrefix(),
    unitTasksPrefix(),
    rigsKey(TENANT),
    driversKey(TENANT),
    tripBlockersPrefix(),
  ]) {
    expect(keys).toContain(JSON.stringify(key));
  }
}

describe("the trip panel", () => {
  it("names a motive's trip, its driver, its start and what it tows", async () => {
    serve(ON_TRIP);
    renderPanel();

    expect(await screen.findByRole("heading", { name: "Trip" })).toBeInTheDocument();
    expect(await screen.findByText("Driver: Melusi")).toBeInTheDocument();
    expect(screen.getByText(/^Started 01 Sept? 2026 08:00 by Nomsa$/)).toBeInTheDocument();
    expect(screen.getByText("Towing LINK-5, LINK-6")).toBeInTheDocument();
  });

  async function askToEnd(): Promise<HTMLElement> {
    await userEvent.click(await screen.findByRole("button", { name: "End trip" }));
    return screen.getByRole("dialog", { name: "End the trip of HORSE-1?" });
  }

  function answerEnd(question: HTMLElement) {
    return userEvent.click(within(question).getByRole("button", { name: "End trip" }));
  }

  it("IR-UI-009 the first press on End trip sends nothing and asks about the truck by number", async () => {
    const server = serve(ON_TRIP, { [READ_TRIP]: [ok(ON_TRIP), ok(OFF_TRIP)], [END]: ok(TRIP) });
    const client = renderPanel();
    const spy = vi.spyOn(client, "invalidateQueries");

    const question = await askToEnd();
    expect(within(question).getByText("This cannot be undone.")).toHaveProperty(
      "tagName",
      "STRONG",
    );
    expect(server.sent(END)).toEqual([]);

    await answerEnd(question);
    expect(await screen.findByText("Not on a trip.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(server.sent(END)).toEqual([{}]);
    expectInvalidated(spy.mock.calls);
  });

  it.each([
    ["that two trailers stay", TRIP.trailers, ["LINK-5 and LINK-6 stay coupled to it."]],
    ["that one trailer stays", TRIP.trailers.slice(0, 1), ["LINK-5 stays coupled to it."]],
    ["nothing of a trailer when there is none", [], []],
  ])("the question says %s", async (_, trailers, stays) => {
    serve({ trip: { ...TRIP, trailers }, pulledBy: null });
    renderPanel();
    const question = await askToEnd();
    await waitFor(() => expect(said(question)).toEqual([...stays, "This cannot be undone."]));
    expect(keptWhole(question)).toEqual(["HORSE-1", ...trailers.map((t) => t.fleetNumber)]);
  });

  const [LINK_5, LINK_6] = TRIP.trailers;
  it.each([
    ["the truck's own inspection", [TRIP.motive], "its inspection is done.", []],
    ["a trailer's inspection", [LINK_6], "the inspection of LINK-6 is done.", ["LINK-6"]],
    [
      "every unit that is due",
      [TRIP.motive, LINK_5, LINK_6],
      "the inspections of HORSE-1, LINK-5 and LINK-6 are done.",
      ["HORSE-1", "LINK-5", "LINK-6"],
    ],
    [
      "the truck once for two inspections",
      [TRIP.motive, TRIP.motive],
      "its inspections are done.",
      [],
    ],
    [
      "a trailer once for two inspections",
      [LINK_6, LINK_6],
      "the inspections of LINK-6 are done.",
      ["LINK-6"],
    ],
  ])("the question says that the next trip waits for %s", async (_, units, until, whole) => {
    const due = units.map((u, i) => ({
      ...dueInspection(u, "2026-09-04T22:30:00Z"),
      taskId: `t${i}`,
    }));
    serve(ON_TRIP, { [DUE]: ok(due) });
    renderPanel();
    const question = await askToEnd();
    await waitFor(() =>
      expect(said(question)).toEqual([
        "LINK-5 and LINK-6 stay coupled to it.",
        `The truck cannot start another trip until ${until}`,
        "This cannot be undone.",
      ]),
    );
    expect(keptWhole(question)).toEqual(["HORSE-1", "LINK-5", "LINK-6", ...whole]);
  });

  it("the question says nothing of the next trip when no inspection is due", async () => {
    const reply = held();
    serve(ON_TRIP, { [DUE]: reply.answer });
    renderPanel();
    const question = await askToEnd();
    expect(within(question).getByText("Checking for due inspections…")).toBeInTheDocument();

    reply.settle(ok([]));
    await waitFor(() =>
      expect(within(question).queryByText("Checking for due inspections…")).toBeNull(),
    );
    expect(question).not.toHaveTextContent("another trip");
  });

  it.each([
    ["is still running", held().answer, "Checking for due inspections…"],
    ["failed", dropped, "The due inspections could not be checked."],
  ])("a trip can be ended while the check %s", async (_, answer, said) => {
    const server = serve(ON_TRIP, { [DUE]: answer, [END]: ok(TRIP) });
    renderPanel();
    const question = await askToEnd();
    expect(await within(question).findByText(said)).toBeInTheDocument();
    await answerEnd(question);
    await waitFor(() => expect(server.sent(END)).toEqual([{}]));
  });

  it("says at once that the check failed without signal, and names the unit when the signal returns", async () => {
    serve(ON_TRIP, { [DUE]: ok([dueInspection(LINK_6, "2026-09-04T22:30:00Z")]) });
    renderPanel();
    await screen.findByRole("button", { name: "End trip" });
    await withoutSignal(async () => {
      const question = await askToEnd();
      expect(question).toHaveTextContent("The due inspections could not be checked.");
      expect(question).not.toHaveTextContent("Checking for due inspections…");
    });
    await waitFor(() =>
      expect(screen.getByRole("dialog")).toHaveTextContent(
        "The truck cannot start another trip until the inspection of LINK-6 is done.",
      ),
    );
    expect(screen.getByRole("dialog")).not.toHaveTextContent("could not be checked");
  });

  it("keeps the due inspections it has read when the signal goes", async () => {
    const due = ok([dueInspection(LINK_6, "2026-09-04T22:30:00Z")]);
    serve(ON_TRIP, { [DUE]: due });
    renderPanel();
    const until = "until the inspection of LINK-6 is done.";
    const question = await askToEnd();
    await waitFor(() => expect(question).toHaveTextContent(until));
    await userEvent.click(within(question).getByRole("button", { name: "Keep it going" }));
    await withoutSignal(async () => {
      const again = await askToEnd();
      expect(again).toHaveTextContent(until);
      expect(again).not.toHaveTextContent("could not be checked");
    });
  });

  it("the start form says so too, offers no start, and offers it when the signal returns", async () => {
    serve(OFF_TRIP, { [`${DUE}?addTrailers=u7`]: ok([]) });
    renderPanel();
    await screen.findByRole("option", { name: "Melusi" });
    await screen.findByRole("option", { name: "LINK-7" });
    await userEvent.selectOptions(screen.getByLabelText("Driver"), "d1");
    const start = screen.getByRole("button", { name: "Start trip" });
    await waitFor(() => expect(start).toBeEnabled());
    await userEvent.selectOptions(screen.getByLabelText("Add a trailer"), "u7");
    await withoutSignal(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Add" }));
      expect(screen.getByRole("alert")).toHaveTextContent(
        "The due inspections could not be checked.",
      );
      expect(screen.queryByText("Checking due inspections…")).toBeNull();
      expect(start).toBeDisabled();
    });
    await waitFor(() => expect(start).toBeEnabled());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("sends one end for a double press, and keeps the trip on Keep it going", async () => {
    const server = serve(ON_TRIP, { [END]: held().answer });
    renderPanel();
    const kept = await askToEnd();
    await userEvent.click(within(kept).getByRole("button", { name: "Keep it going" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "End trip" })).toHaveFocus();
    expect(server.sent(END)).toEqual([]);

    await userEvent.dblClick(within(await askToEnd()).getByRole("button", { name: "End trip" }));
    expect(server.sent(END)).toEqual([{}]);
  });

  it("says so at once without signal, can be closed, and ends nothing when the signal returns", async () => {
    const server = serve(ON_TRIP, { [END]: dropped });
    renderPanel();
    const question = await askToEnd();

    await withoutSignal(async () => {
      await answerEnd(question);
      expect(await within(question).findByRole("alert")).toHaveTextContent(
        "The trip could not be changed. Retry.",
      );
      await userEvent.keyboard("{Escape}");
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    await askToEnd();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(server.sent(END)).toHaveLength(1);
  });

  it("does not ask about one trip with the question of another", async () => {
    serve(ON_TRIP, {
      [READ_TRIP]: [ok(ON_TRIP), ok({ trip: { ...TRIP, id: "tr2" }, pulledBy: null })],
    });
    const client = renderPanel();
    await askToEnd();
    await client.invalidateQueries({ queryKey: unitTripsPrefix() });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("names no starter when none is recorded, says it tows nothing, and offers a reader no End trip", async () => {
    serve({ trip: { ...TRIP, startedBy: null, trailers: [] }, pulledBy: null });
    renderPanel(["ViewFleet"]);

    expect(await screen.findByText("Driver: Melusi")).toBeInTheDocument();
    expect(screen.getByText(/^Started 01 Sept? 2026 08:00$/)).toBeInTheDocument();
    expect(screen.getByText("Towing nothing.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "End trip" })).toBeNull();
  });

  it("shows a reader Not on a trip with no start form", async () => {
    serve(OFF_TRIP);
    renderPanel(["ViewFleet"]);

    expect(await screen.findByText("Not on a trip.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start trip" })).toBeNull();
  });

  it("starts a trip with a driver and free trailers in the order added", async () => {
    const server = serve(OFF_TRIP, {
      [START]: ok(TRIP),
      [`${DUE}?addTrailers=u7`]: ok([]),
      [`${DUE}?addTrailers=u7,u6`]: ok([]),
      [`${DUE}?addTrailers=u6`]: ok([]),
      [`${DUE}?addTrailers=u6,u7`]: ok([]),
    });
    const client = renderPanel();
    const spy = vi.spyOn(client, "invalidateQueries");

    expect(await screen.findByText("Not on a trip.")).toBeInTheDocument();
    expect(await screen.findByText("Coupled now: LINK-5")).toBeInTheDocument();
    const add = screen.getByLabelText("Add a trailer");
    await within(add).findByRole("option", { name: "LINK-7" });
    const offered = within(add)
      .getAllByRole("option")
      .map((o) => [o.textContent, (o as HTMLOptionElement).disabled]);
    expect(offered).toEqual([
      ["Choose…", false],
      ["LINK-2, coupled to HORSE-8", true],
      ["LINK-6", false],
      ["LINK-7", false],
    ]);

    const start = screen.getByRole("button", { name: "Start trip" });
    expect(start).toBeDisabled();
    await within(screen.getByLabelText("Driver")).findByRole("option", {
      name: "Sipho, on the trip with HORSE-8",
    });
    await userEvent.selectOptions(screen.getByLabelText("Driver"), "d2");

    await userEvent.selectOptions(add, "u7");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    await userEvent.selectOptions(add, "u6");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    const list = screen.getByRole("list", { name: "Trailers to add" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((li) => li.firstChild?.textContent),
    ).toEqual(["LINK-7", "LINK-6"]);
    await userEvent.click(within(list).getAllByRole("button", { name: /remove/i })[0]);
    await userEvent.selectOptions(add, "u7");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Start trip" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Start trip" }));
    await waitFor(() =>
      expect(server.sent(START)).toEqual([
        { motiveVehicleId: "u9", driverUserId: "d2", addTrailers: ["u6", "u7"] },
      ]),
    );
    await waitFor(() => expectInvalidated(spy.mock.calls));
  });

  it("names each due inspection that holds the start, disables Start, and offers its nomination", async () => {
    const NOMINATE = "POST /api/inspection-tasks/k1/nominations";
    const BLOCK: TripBlocker = {
      taskId: "k1",
      vehicleId: "u7",
      fleetNumber: "LINK-7",
      dueAt: "2026-09-04T22:30:00Z",
    };
    const server = serve(OFF_TRIP, {
      [`${DUE}?addTrailers=u7`]: ok([BLOCK]),
      [NOMINATE]: ok({
        id: "k1",
        vehicleId: "u7",
        fleetNumber: "LINK-7",
        dueAt: BLOCK.dueAt,
        state: "OPEN",
        overdue: false,
        escalated: false,
        responsibleUserId: "d1",
        responsibleDisplayName: "Melusi",
        responsibleVia: "NOMINATION",
      }),
    });
    renderPanel();
    await screen.findByText("Not on a trip.");
    await within(screen.getByLabelText("Driver")).findByRole("option", { name: "Melusi" });
    await userEvent.selectOptions(screen.getByLabelText("Driver"), "d1");
    expect(screen.queryByText(/must be done before the trip starts/)).toBeNull();

    const add = screen.getByLabelText("Add a trailer");
    await within(add).findByRole("option", { name: "LINK-7" });
    await userEvent.selectOptions(add, "u7");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));

    expect(
      await screen.findByText("These inspections are due and must be done before the trip starts:"),
    ).toBeInTheDocument();
    const block = screen.getByRole("list", { name: "Due inspections" });
    expect(within(block).getByText("LINK-7, due 05 Sept 2026")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start trip" })).toBeDisabled();
    await within(block).findByRole("option", { name: "Sipho, on the trip with HORSE-8" });
    await userEvent.selectOptions(within(block).getByRole("combobox"), "d1");
    await userEvent.click(within(block).getByRole("button", { name: "Nominate" }));
    await waitFor(() => expect(server.sent(NOMINATE)).toEqual([{ userId: "d1" }]));
  });

  function trailersOffered(): HTMLElement[] {
    return within(screen.getByLabelText("Add a trailer")).getAllByRole("option");
  }

  it("offers no trailer, and says why, while the rigs are loading", async () => {
    const reply = held();
    serve(OFF_TRIP, { [READ_RIGS]: reply.answer });
    const client = renderPanel();
    await screen.findByText("Not on a trip.");
    await waitFor(() => expect(client.getQueryData(vehiclesKey(TENANT))).toBeDefined());

    expect(trailersOffered()).toHaveLength(1);
    expect(screen.getByText("Trailers show once the rigs load.")).toBeInTheDocument();

    reply.settle(ok(RIGS));
    expect(await screen.findByRole("option", { name: "LINK-7" })).toBeInTheDocument();
    expect(screen.queryByText("Trailers show once the rigs load.")).toBeNull();
  });

  it("offers no trailer, and a Retry, when the rigs read fails", async () => {
    serve(OFF_TRIP, { [READ_RIGS]: [refuse(500, "boom", "down"), ok(RIGS)] });
    const client = renderPanel();
    await screen.findByText("Not on a trip.");
    await waitFor(() => expect(client.getQueryData(vehiclesKey(TENANT))).toBeDefined());

    expect(
      await screen.findByText("The rigs could not be loaded. Trailers show once they load."),
    ).toBeInTheDocument();
    expect(trailersOffered()).toHaveLength(1);

    await userEvent.click(screen.getByRole("button", { name: "Retry loading rigs" }));
    expect(await screen.findByRole("option", { name: "LINK-7" })).toBeInTheDocument();
    expect(screen.queryByText(/The rigs could not be loaded/)).toBeNull();
  });

  it("holds Start, and says it is checking, while the due inspections are loading", async () => {
    const reply = held();
    serve(OFF_TRIP, { [DUE]: reply.answer });
    renderPanel();
    await screen.findByText("Not on a trip.");
    await within(screen.getByLabelText("Driver")).findByRole("option", { name: "Melusi" });
    await userEvent.selectOptions(screen.getByLabelText("Driver"), "d1");

    expect(screen.getByText("Checking due inspections…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start trip" })).toBeDisabled();

    reply.settle(ok([]));
    await waitFor(() => expect(screen.getByRole("button", { name: "Start trip" })).toBeEnabled());
    expect(screen.queryByText("Checking due inspections…")).toBeNull();
  });

  it("holds Start, and offers a Retry, when the due inspections cannot be checked", async () => {
    serve(OFF_TRIP, { [DUE]: [refuse(500, "boom", "down"), ok([])] });
    renderPanel();
    await screen.findByText("Not on a trip.");
    await within(screen.getByLabelText("Driver")).findByRole("option", { name: "Melusi" });
    await userEvent.selectOptions(screen.getByLabelText("Driver"), "d1");

    expect(
      await screen.findByText("The due inspections could not be checked."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start trip" })).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: "Retry checking due inspections" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Start trip" })).toBeEnabled());
    expect(screen.queryByText("The due inspections could not be checked.")).toBeNull();
  });

  it("says which setting stops the check, and keeps the start closed", async () => {
    const words =
      "the setting due_inspection_blocks_trip has no value for this fleet; call support to have it set";
    serve(OFF_TRIP, { [DUE]: refuse(422, "TY005", words) });
    renderPanel();
    await within(await screen.findByLabelText("Driver")).findByRole("option", { name: "Melusi" });
    await userEvent.selectOptions(screen.getByLabelText("Driver"), "d1");

    expect(await screen.findByRole("alert")).toHaveTextContent(words);
    expect(screen.getByRole("button", { name: "Start trip" })).toBeDisabled();
  });

  it.each([
    [
      "TY005",
      "the setting due_inspection_blocks_trip has no value for this fleet; call support to have it set",
      "the setting due_inspection_blocks_trip has no value for this fleet; call support to have it set",
    ],
    [
      "TY028",
      "a trip cannot start before its due inspections are done: HORSE-1 due 2026-09-04",
      "a trip cannot start before its due inspections are done: HORSE-1 due 2026-09-04",
    ],
    [
      "invalid_submission",
      "driverUserId is on the trip with HORSE-8, outside your depots; end it there first",
      "driverUserId is on the trip with HORSE-8, outside your depots; end it there first",
    ],
    ["forbidden", "no", "You do not have permission to start or end a trip."],
    ["boom", "down", "The trip could not be changed. Retry."],
  ])("speaks a %s refusal of a start", async (code, message, shown) => {
    serve(OFF_TRIP, { [START]: refuse(code === "forbidden" ? 403 : 422, code, message) });
    renderPanel();
    await screen.findByText("Not on a trip.");
    await within(screen.getByLabelText("Driver")).findByRole("option", { name: "Melusi" });
    await userEvent.selectOptions(screen.getByLabelText("Driver"), "d1");
    await waitFor(() => expect(screen.getByRole("button", { name: "Start trip" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Start trip" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(shown);
  });

  it("speaks a TY028 refusal of an end verbatim inside the question, and only once", async () => {
    const words = "this trip has already ended; refresh to see who is on the truck now";
    serve(ON_TRIP, { [END]: refuse(422, "TY028", words) });
    renderPanel();
    const question = await askToEnd();
    await answerEnd(question);
    expect(await within(question).findByRole("alert")).toHaveTextContent(words);

    await userEvent.click(within(question).getByRole("button", { name: "Keep it going" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(within(await askToEnd()).queryByRole("alert")).toBeNull();
  });

  it.each<[string, UnitTrip, string]>([
    [
      "on its motive's trip",
      { trip: TRIP, pulledBy: { vehicleId: "u9", fleetNumber: "HORSE-1" } },
      "Pulled by HORSE-1, on Melusi's trip.",
    ],
    [
      "pulled by a motive between trips",
      { trip: null, pulledBy: { vehicleId: "u9", fleetNumber: "HORSE-1" } },
      "Pulled by HORSE-1, not on a trip.",
    ],
    ["free", { trip: null, pulledBy: null }, "Free."],
  ])("names a trailer %s, with no controls for anyone", async (_name, state, words) => {
    serve(state, { "GET /api/vehicles/u5/trip": ok(state) });
    renderPanel(["ViewFleet", "ManageAssignments"], TRAILER);

    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
