import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { TripPanel } from "./TripPanel";
import {
  driversKey,
  rigsKey,
  tripBlockersPrefix,
  unitTasksPrefix,
  unitTripKey,
  unitTripsPrefix,
  vehiclesKey,
} from "./queryKeys";
import { ActorContext } from "../../auth/actorContext";
import { getDevTenantId } from "../../api/devTenant";
import type { Rig } from "../../api/combinations";
import type { Driver, Trip, TripBlocker, TripUnit, UnitTrip } from "../../api/trips";
import type { FleetUnit } from "../../api/vehicles";
import { PageReads } from "../../office/PageReads";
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
import { offTheNetwork, withoutSignal } from "../../test/withoutSignal";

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
  { id: "u2", fleetNumber: "LINK-2", registration: null, unitKind: "TRAILER", status: "ACTIVE" },
  { id: "u3", fleetNumber: "LINK-3", registration: null, unitKind: "TRAILER", status: "DISPOSED" },
  { id: "u5", fleetNumber: "LINK-5", registration: null, unitKind: "TRAILER", status: "ACTIVE" },
  { id: "u6", fleetNumber: "LINK-6", registration: null, unitKind: "TRAILER", status: "ACTIVE" },
  { id: "u7", fleetNumber: "LINK-7", registration: null, unitKind: "TRAILER", status: "ACTIVE" },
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
        <PageReads>
          <TripPanel unit={forUnit} />
        </PageReads>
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
    expect(within(question).getByText("Loading the due inspections…")).toBeInTheDocument();

    reply.settle(ok([]));
    await waitFor(() =>
      expect(within(question).queryByText("Loading the due inspections…")).toBeNull(),
    );
    expect(question).not.toHaveTextContent("another trip");
  });

  it.each([
    ["is still running", held().answer, "Loading the due inspections…"],
    ["failed", dropped, "We could not load the due inspections."],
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
    await offTheNetwork(async () => {
      const question = await askToEnd();
      expect(question).toHaveTextContent(
        "You have no signal.We will load the due inspections when it is back.",
      );
      expect(question).not.toHaveTextContent("Loading");
    });
    await waitFor(() =>
      expect(screen.getByRole("dialog")).toHaveTextContent(
        "The truck cannot start another trip until the inspection of LINK-6 is done.",
      ),
    );
    expect(screen.getByRole("dialog")).not.toHaveTextContent("signal");
  });

  it("keeps the due inspections it has read when the signal goes", async () => {
    const due = ok([dueInspection(LINK_6, "2026-09-04T22:30:00Z")]);
    serve(ON_TRIP, { [DUE]: due });
    renderPanel();
    const until = "until the inspection of LINK-6 is done.";
    const question = await askToEnd();
    await waitFor(() => expect(question).toHaveTextContent(until));
    await userEvent.click(within(question).getByRole("button", { name: "Keep it going" }));
    await offTheNetwork(async () => {
      const again = await askToEnd();
      expect(again).toHaveTextContent(until);
      expect(again).toHaveTextContent(/You have no signal\.What you see was read at \d\d:\d\d/);
    });
  });

  it("keeps the unit it named when the check fails again, and asks again from inside the question", async () => {
    const until = "until the inspection of LINK-6 is done.";
    const server = serve(ON_TRIP, { [DUE]: ok([dueInspection(LINK_6, "2026-09-04T22:30:00Z")]) });
    const client = renderPanel();
    const question = await askToEnd();
    await waitFor(() => expect(question).toHaveTextContent(until));

    server.now(DUE, refuse(500, "boom", "down"));
    await act(() => client.refetchQueries({ queryKey: tripBlockersPrefix() }));
    expect(question).toHaveTextContent(until);
    expect(await within(question).findByRole("alert")).toHaveTextContent(
      "We could not check the due inspections.",
    );
    expect(screen.getAllByRole("alert")).toHaveLength(1);

    server.now(DUE, ok([]));
    await userEvent.click(within(question).getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(question).not.toHaveTextContent(until));
    expect(within(question).queryByRole("alert")).toBeNull();
    expect(question).toContainElement(document.activeElement as HTMLElement);
  });

  it("keeps the open question when the trip itself cannot be read again", async () => {
    const server = serve(ON_TRIP);
    const client = renderPanel();
    const question = await askToEnd();

    server.now(READ_TRIP, refuse(500, "boom", "down"));
    await act(() => client.refetchQueries({ queryKey: unitTripsPrefix() }));
    expect(question).toBeInTheDocument();
    expect(question).toHaveTextContent("LINK-5 and LINK-6 stay coupled to it.");
    expect(await within(question).findByRole("alert")).toHaveTextContent(
      "We could not check its trip.",
    );
    expect(within(question).getByRole("button", { name: "Check again" })).toBeEnabled();
  });

  it("the card says that the trip is loading, and then what it is", async () => {
    const reply = held();
    serve(ON_TRIP, { [READ_TRIP]: reply.answer });
    renderPanel();
    expect(await screen.findByText("Loading its trip…")).toBeInTheDocument();
    reply.settle(ok(ON_TRIP));
    expect(await screen.findByText("Driver: Melusi")).toBeInTheDocument();
    expect(screen.queryByText("Loading its trip…")).toBeNull();
  });

  it("the card says that there is no signal, and fills by itself when it returns", async () => {
    serve(ON_TRIP);
    await offTheNetwork(async () => {
      renderPanel();
      expect(await screen.findByText("We will load its trip when it is back.")).toBeInTheDocument();
      expect(screen.queryByText(/^Loading/)).toBeNull();
      expect(screen.queryByRole("button")).toBeNull();
    });
    expect(await screen.findByText("Driver: Melusi")).toBeInTheDocument();
    expect(screen.queryByText("You have no signal.")).toBeNull();
  });

  describe("each list that fills a box says how it stands beside its box", () => {
    const BOXES = [
      ["the drivers", "GET /api/drivers", "Driver", "Melusi"],
      ["the units", READ_VEHICLES, "Add a trailer", "LINK-7"],
      ["the rigs", READ_RIGS, "Add a trailer", "LINK-7"],
    ] as const;
    const choicesIn = (box: string) =>
      within(screen.getByLabelText(box))
        .getAllByRole("option")
        .map((option) => option.textContent);

    it.each(BOXES)("%s are slow", async (what, line, box, choice) => {
      const reply = held();
      serve(OFF_TRIP, { [line]: reply.answer });
      renderPanel();
      expect(await screen.findByText(`Loading ${what}…`)).toBeInTheDocument();
      expect(choicesIn(box)).toEqual(["Choose…"]);
      reply.settle(ok({ [READ_VEHICLES]: VEHICLES, [READ_RIGS]: RIGS }[line as string] ?? DRIVERS));
      expect(await screen.findByRole("option", { name: choice })).toBeInTheDocument();
      expect(screen.queryByText(`Loading ${what}…`)).toBeNull();
    });

    it.each(BOXES)("%s wait for a signal", async (what, _line, box, choice) => {
      serve(OFF_TRIP);
      const client = testQueryClient();
      client.setQueryData(unitTripKey("u9"), OFF_TRIP);
      await offTheNetwork(async () => {
        renderPanel(undefined, HORSE, client);
        expect(
          await screen.findByText(`We will load ${what} when it is back.`),
        ).toBeInTheDocument();
        expect(choicesIn(box)).toEqual(["Choose…"]);
      });
      expect(await screen.findByRole("option", { name: choice })).toBeInTheDocument();
    });

    it.each(BOXES)("%s failed", async (what, line, box, choice) => {
      const server = serve(OFF_TRIP, { [line]: refuse(429, "slow_down", "too many") });
      renderPanel();
      expect(await screen.findByRole("alert")).toHaveTextContent(`We could not load ${what}.`);
      expect(choicesIn(box)).toEqual(["Choose…"]);
      server.now(
        line,
        ok({ [READ_VEHICLES]: VEHICLES, [READ_RIGS]: RIGS }[line as string] ?? DRIVERS),
      );
      await userEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(await screen.findByRole("option", { name: choice })).toBeInTheDocument();
      expect(screen.queryByRole("alert")).toBeNull();
    });
  });

  it("lets go of a driver who has left the list, for the trip and for a due inspection", async () => {
    const server = serve(OFF_TRIP, {
      [DUE]: [ok([]), ok([dueInspection(LINK_6, "2026-09-04T22:30:00Z")])],
      [START]: ok(TRIP),
    });
    const client = renderPanel();
    await screen.findByRole("option", { name: "Melusi" });
    const driver = screen.getByLabelText("Driver");
    await userEvent.selectOptions(driver, "d1");
    const start = screen.getByRole("button", { name: "Start trip" });
    await waitFor(() => expect(start).toBeEnabled());

    const withoutMelusi = DRIVERS.filter(({ userId }) => userId !== "d1");
    server.now("GET /api/drivers", ok(withoutMelusi));
    await act(() => client.invalidateQueries({ queryKey: driversKey(TENANT) }));
    await waitFor(() => expect(driver).toHaveValue(""));
    expect(start).toBeDisabled();
    fireEvent.submit(driver.closest("form")!);
    expect(server.sent(START)).toEqual([]);

    server.now("GET /api/drivers", ok(DRIVERS));
    await act(() => client.invalidateQueries());
    const nominee = await screen.findByLabelText("Driver for LINK-6");
    await userEvent.selectOptions(nominee, "d1");
    const nominate = screen.getByRole("button", { name: "Nominate" });
    expect(nominate).toBeEnabled();
    server.now("GET /api/drivers", ok(withoutMelusi));
    await act(() => client.invalidateQueries({ queryKey: driversKey(TENANT) }));
    await waitFor(() => expect(nominee).toHaveValue(""));
    expect(nominate).toBeDisabled();
  });

  it("starts a trip on the answer it has when the due inspections cannot be checked again", async () => {
    const server = serve(OFF_TRIP, { [START]: ok(TRIP) });
    const client = renderPanel();
    await screen.findByRole("option", { name: "Melusi" });
    await userEvent.selectOptions(screen.getByLabelText("Driver"), "d1");
    const start = screen.getByRole("button", { name: "Start trip" });
    await waitFor(() => expect(start).toBeEnabled());

    server.now(DUE, refuse(500, "boom", "down"));
    await act(() => client.refetchQueries({ queryKey: tripBlockersPrefix() }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We could not check the due inspections.",
    );
    expect(start).toBeEnabled();
    await userEvent.click(start);
    await waitFor(() =>
      expect(server.sent(START)).toEqual([
        { motiveVehicleId: "u9", driverUserId: "d1", addTrailers: [] },
      ]),
    );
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
    await offTheNetwork(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Add" }));
      expect(
        screen.getByText("We will load the due inspections when it is back."),
      ).toBeInTheDocument();
      expect(screen.queryByText(/^Loading/)).toBeNull();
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
    expect(screen.getByText("Loading the rigs…")).toBeInTheDocument();

    reply.settle(ok(RIGS));
    expect(await screen.findByRole("option", { name: "LINK-7" })).toBeInTheDocument();
    expect(screen.queryByText("Loading the rigs…")).toBeNull();
  });

  it("offers no trailer, and Try again, when the rigs read fails", async () => {
    serve(OFF_TRIP, { [READ_RIGS]: [refuse(500, "boom", "down"), ok(RIGS)] });
    const client = renderPanel();
    await screen.findByText("Not on a trip.");
    await waitFor(() => expect(client.getQueryData(vehiclesKey(TENANT))).toBeDefined());

    expect(await screen.findByText("We could not load the rigs.")).toBeInTheDocument();
    expect(trailersOffered()).toHaveLength(1);

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("option", { name: "LINK-7" })).toBeInTheDocument();
    expect(screen.queryByText("We could not load the rigs.")).toBeNull();
  });

  it("holds Start, and says that they are loading, while the due inspections are loading", async () => {
    const reply = held();
    serve(OFF_TRIP, { [DUE]: reply.answer });
    renderPanel();
    await screen.findByText("Not on a trip.");
    await within(screen.getByLabelText("Driver")).findByRole("option", { name: "Melusi" });
    await userEvent.selectOptions(screen.getByLabelText("Driver"), "d1");

    expect(screen.getByText("Loading the due inspections…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start trip" })).toBeDisabled();

    reply.settle(ok([]));
    await waitFor(() => expect(screen.getByRole("button", { name: "Start trip" })).toBeEnabled());
    expect(screen.queryByText("Loading the due inspections…")).toBeNull();
  });

  it("holds Start, and offers Try again, when the due inspections cannot be loaded", async () => {
    serve(OFF_TRIP, { [DUE]: [refuse(500, "boom", "down"), ok([])] });
    renderPanel();
    await screen.findByText("Not on a trip.");
    await within(screen.getByLabelText("Driver")).findByRole("option", { name: "Melusi" });
    await userEvent.selectOptions(screen.getByLabelText("Driver"), "d1");

    expect(await screen.findByText("We could not load the due inspections.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start trip" })).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Start trip" })).toBeEnabled());
    expect(screen.queryByText("We could not load the due inspections.")).toBeNull();
  });

  it("says which setting stops the check, and keeps the start closed", async () => {
    const words =
      "the setting due_inspection_blocks_trip has no value for this fleet; call support to have it set";
    const sentence =
      "The setting due_inspection_blocks_trip has no value for this fleet; call support to have it set.";
    serve(OFF_TRIP, { [DUE]: refuse(422, "TY005", words) });
    renderPanel();
    await within(await screen.findByLabelText("Driver")).findByRole("option", { name: "Melusi" });
    await userEvent.selectOptions(screen.getByLabelText("Driver"), "d1");

    expect(await screen.findByRole("alert")).toHaveTextContent(
      `We could not load the due inspections.${sentence}`,
    );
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
