import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import { RigForm } from "./RigForm";
import type { Rig } from "../../api/combinations";
import type { FleetUnit } from "../../api/vehicles";
import { fakeServer, held, ok, refuse } from "../../test/fakeServer";
import { renderWithActor, respond, sentBody, testQueryClient } from "../../test/fixtures";
import { statusLine } from "../../test/statusLines";

function vehicle(overrides: Partial<FleetUnit> & { id: string; fleetNumber: string }): FleetUnit {
  return {
    registration: null,
    unitKind: "HORSE",
    status: "ACTIVE",
    ...overrides,
  };
}

function rig(overrides: Partial<Rig> & { id: string }): Rig {
  return {
    motiveVehicleId: "u1",
    motiveFleetNumber: "HORSE-1",
    effectiveFrom: "2026-08-01T06:00:00Z",
    effectiveTo: null,
    members: [
      { vehicleId: "u1", fleetNumber: "HORSE-1", sequence: 1, descriptor: null, unitKind: "HORSE" },
    ],
    ...overrides,
  };
}

function renderForm(client = testQueryClient()) {
  return renderWithActor(<RigForm />, {
    capabilities: ["ViewFleet", "ManageAssignments"],
    client,
  });
}

function mockLists(rigs: Rig[], vehicles: FleetUnit[]) {
  vi.mocked(fetch)
    .mockResolvedValueOnce(respond(200, rigs))
    .mockResolvedValueOnce(respond(200, vehicles));
}

describe("setting a rig", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("offers uncoupled units in use: anything but a trailer as motive, and only trailers as towed", async () => {
    mockLists(
      [
        rig({
          id: "r1",
          motiveVehicleId: "u9",
          motiveFleetNumber: "COUPLED-HORSE-9",
          members: [
            {
              vehicleId: "u9",
              fleetNumber: "COUPLED-HORSE-9",
              sequence: 1,
              descriptor: null,
              unitKind: "HORSE",
            },
            {
              vehicleId: "u5",
              fleetNumber: "COUPLED-LINK-5",
              sequence: 2,
              descriptor: null,
              unitKind: "TRAILER",
            },
          ],
        }),
      ],
      [
        vehicle({ id: "u1", fleetNumber: "HORSE-1", unitKind: "HORSE", status: "ACTIVE" }),
        vehicle({ id: "u9", fleetNumber: "COUPLED-HORSE-9", unitKind: "HORSE", status: "ACTIVE" }),
        vehicle({ id: "u2", fleetNumber: "TRAILER-2", unitKind: "TRAILER", status: "ACTIVE" }),
        vehicle({ id: "u5", fleetNumber: "COUPLED-LINK-5", unitKind: "TRAILER", status: "ACTIVE" }),
        vehicle({ id: "u3", fleetNumber: "DISPOSED-3", unitKind: "TRAILER", status: "DISPOSED" }),
        vehicle({ id: "u6", fleetNumber: "PARKED-6", unitKind: "TRAILER", status: "PARKED" }),
        vehicle({ id: "u7", fleetNumber: "WORKSHOP-7", unitKind: "HORSE", status: "WORKSHOP" }),
        vehicle({ id: "u10", fleetNumber: "INACTIVE-10", unitKind: "HORSE", status: "INACTIVE" }),
        vehicle({ id: "u11", fleetNumber: "INACTIVE-11", unitKind: "TRAILER", status: "INACTIVE" }),
        vehicle({ id: "u12", fleetNumber: "OUT-12", unitKind: "HORSE", status: "OUT_OF_SERVICE" }),
        vehicle({
          id: "u13",
          fleetNumber: "OUT-13",
          unitKind: "TRAILER",
          status: "OUT_OF_SERVICE",
        }),
      ],
    );
    renderForm();

    await screen.findByRole("option", { name: "HORSE-1" });
    const motive = screen.getByLabelText(/motive unit/i);
    const motiveOptions = within(motive)
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(motiveOptions).toContain("HORSE-1");
    expect(motiveOptions).not.toContain("COUPLED-HORSE-9");
    expect(motiveOptions).not.toContain("TRAILER-2");
    expect(motiveOptions).toContain("WORKSHOP-7");
    expect(motiveOptions).toContain("OUT-12");
    expect(motiveOptions).not.toContain("INACTIVE-10");

    const trailer = screen.getByLabelText(/^trailer$/i);
    const trailerOptions = within(trailer)
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(trailerOptions).toContain("TRAILER-2");
    expect(trailerOptions).not.toContain("COUPLED-LINK-5");
    expect(trailerOptions).not.toContain("DISPOSED-3");
    expect(trailerOptions).not.toContain("HORSE-1");
    expect(trailerOptions).toContain("PARKED-6");
    expect(trailerOptions).toContain("OUT-13");
    expect(trailerOptions).not.toContain("INACTIVE-11");
  });

  it("adds a towed row, reorders it, and removes it", async () => {
    mockLists(
      [],
      [
        vehicle({ id: "u1", fleetNumber: "HORSE-1" }),
        vehicle({ id: "u2", fleetNumber: "LINK-A", unitKind: "TRAILER" }),
        vehicle({ id: "u3", fleetNumber: "LINK-B", unitKind: "TRAILER" }),
      ],
    );
    renderForm();
    await screen.findByRole("option", { name: "LINK-A" });

    await userEvent.selectOptions(screen.getByLabelText(/^trailer$/i), "u2");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    await userEvent.selectOptions(screen.getByLabelText(/^trailer$/i), "u3");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));

    expect(screen.getByText("LINK-A")).toBeInTheDocument();
    expect(screen.getByText("LINK-B")).toBeInTheDocument();

    const towedList = screen.getByRole("list");
    const rowsBefore = within(towedList).getAllByRole("listitem");
    expect(within(rowsBefore[0]).getByText("1")).toBeInTheDocument();
    expect(within(rowsBefore[1]).getByText("2")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Move LINK-B up" }));
    expect(screen.getByRole("button", { name: "Move LINK-B up" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    const rowsAfter = within(towedList).getAllByRole("listitem");
    expect(within(rowsAfter[0]).getByText("LINK-B")).toBeInTheDocument();
    expect(within(rowsAfter[0]).getByText("1")).toBeInTheDocument();
    expect(within(rowsAfter[1]).getByText("LINK-A")).toBeInTheDocument();
    expect(within(rowsAfter[1]).getByText("2")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Remove LINK-A" }));
    expect(within(screen.getByRole("list")).queryByText("LINK-A")).not.toBeInTheDocument();
  });

  it("disables Set rig until a motive and at least one trailer are chosen", async () => {
    mockLists(
      [],
      [
        vehicle({ id: "u1", fleetNumber: "HORSE-1" }),
        vehicle({ id: "u2", fleetNumber: "LINK-A", unitKind: "TRAILER" }),
      ],
    );
    renderForm();
    await screen.findByRole("option", { name: "HORSE-1" });

    expect(screen.getByRole("button", { name: "Set rig" })).toBeDisabled();

    await userEvent.selectOptions(screen.getByLabelText(/motive unit/i), "u1");
    expect(screen.getByRole("button", { name: "Set rig" })).toBeDisabled();

    await userEvent.selectOptions(screen.getByLabelText(/^trailer$/i), "u2");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByRole("button", { name: "Set rig" })).toBeEnabled();
  });

  it("says in its card that the units did not load, and fills the boxes on Try again", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(200, []))
      .mockResolvedValueOnce(respond(500, { code: "boom", message: "down" }));
    renderForm();

    const card = await screen.findByRole("region", { name: "Set a rig" });
    expect(await within(card).findByText("We could not load the units.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Set rig" })).toBeNull();

    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, [vehicle({ id: "u1", fleetNumber: "HORSE-1" })]),
    );
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("option", { name: "HORSE-1" });
  });

  it("never prefills the effective-from date", async () => {
    mockLists([], [vehicle({ id: "u1", fleetNumber: "HORSE-1" })]);
    renderForm();
    expect(await screen.findByLabelText(/effective from/i)).toHaveValue("");
  });

  it("submits motiveVehicleId and towed, omitting effectiveOn when the date is blank", async () => {
    mockLists(
      [],
      [
        vehicle({ id: "u1", fleetNumber: "HORSE-1" }),
        vehicle({ id: "u2", fleetNumber: "LINK-A", unitKind: "TRAILER" }),
      ],
    );
    renderForm();
    await screen.findByRole("option", { name: "HORSE-1" });
    await userEvent.selectOptions(screen.getByLabelText(/motive unit/i), "u1");
    await userEvent.selectOptions(screen.getByLabelText(/^trailer$/i), "u2");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    await userEvent.type(screen.getByLabelText(/descriptor for link-a/i), "front");

    vi.mocked(fetch)
      .mockResolvedValueOnce(
        respond(201, rig({ id: "r1", motiveVehicleId: "u1", motiveFleetNumber: "HORSE-1" })),
      )
      .mockResolvedValueOnce(respond(200, []))
      .mockResolvedValueOnce(
        respond(200, [
          vehicle({ id: "u1", fleetNumber: "HORSE-1" }),
          vehicle({ id: "u2", fleetNumber: "LINK-A", unitKind: "TRAILER" }),
        ]),
      );
    await userEvent.click(screen.getByRole("button", { name: "Set rig" }));

    const status = await statusLine();
    expect(status).toHaveTextContent("Rig set for HORSE-1.");
    expect(sentBody(2)).toStrictEqual({
      motiveVehicleId: "u1",
      towed: [{ vehicleId: "u2", descriptor: "front" }],
    });
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it("speaks a TY017 refusal in role=alert", async () => {
    mockLists(
      [],
      [
        vehicle({ id: "u1", fleetNumber: "HORSE-1" }),
        vehicle({ id: "u2", fleetNumber: "LINK-A", unitKind: "TRAILER" }),
      ],
    );
    renderForm();
    await screen.findByRole("option", { name: "HORSE-1" });
    await userEvent.selectOptions(screen.getByLabelText(/motive unit/i), "u1");
    await userEvent.selectOptions(screen.getByLabelText(/^trailer$/i), "u2");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));

    vi.mocked(fetch).mockResolvedValueOnce(
      respond(422, { code: "TY017", message: "u2 is named twice in this rig" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Set rig" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("u2 is named twice in this rig");
  });

  it("waits for the rigs before it offers a unit, and asks for both at once", async () => {
    const rigs = held();
    const server = fakeServer({
      "GET /api/combinations": rigs.answer,
      "GET /api/vehicles": ok([vehicle({ id: "u1", fleetNumber: "HORSE-1" })]),
    });
    renderForm();
    await waitFor(() => expect(server.sent("GET /api/vehicles")).toHaveLength(1));
    expect(screen.getByText("Loading the rigs…")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Set a rig" })).toBeNull();

    rigs.settle(ok([rig({ id: "r1" })]));
    const motive = await screen.findByLabelText(/motive unit/i);
    expect(within(motive).queryByRole("option", { name: "HORSE-1" })).toBeNull();
    expect(server.sent("GET /api/combinations")).toHaveLength(1);
    expect(server.sent("GET /api/vehicles")).toHaveLength(1);
  });

  it("keeps what was chosen and typed through a refresh that fails", async () => {
    const down = refuse(500, "internal", "down");
    const server = fakeServer({
      "GET /api/combinations": ok([]),
      "GET /api/vehicles": ok([
        vehicle({ id: "u1", fleetNumber: "HORSE-1" }),
        vehicle({ id: "u2", fleetNumber: "LINK-A", unitKind: "TRAILER" }),
      ]),
    });
    const client = testQueryClient();
    renderForm(client);
    const motive = await screen.findByLabelText(/motive unit/i);
    await userEvent.selectOptions(motive, "u1");
    await userEvent.selectOptions(screen.getByLabelText(/^trailer$/i), "u2");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    const descriptor = screen.getByLabelText("Descriptor for LINK-A");
    await userEvent.type(descriptor, "front");

    server.now("GET /api/combinations", down);
    server.now("GET /api/vehicles", down);
    await act(() => client.refetchQueries());
    expect(await screen.findByText("We could not check the rigs and the units.")).toBeVisible();
    expect(motive).toHaveValue("u1");
    expect(descriptor).toHaveValue("front");
    expect(descriptor).toHaveFocus();
    expect(screen.getByRole("button", { name: "Set rig" })).toBeEnabled();
  });

  it("takes back a motive that somebody else coupled meanwhile", async () => {
    const server = fakeServer({
      "GET /api/combinations": ok([]),
      "GET /api/vehicles": ok([
        vehicle({ id: "u1", fleetNumber: "HORSE-1" }),
        vehicle({ id: "u2", fleetNumber: "LINK-A", unitKind: "TRAILER" }),
        vehicle({ id: "u3", fleetNumber: "LINK-B", unitKind: "TRAILER" }),
      ]),
    });
    const client = testQueryClient();
    renderForm(client);
    const motive = await screen.findByLabelText(/motive unit/i);
    await userEvent.selectOptions(motive, "u1");
    await userEvent.selectOptions(screen.getByLabelText(/^trailer$/i), "u2");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    await userEvent.selectOptions(screen.getByLabelText(/^trailer$/i), "u3");

    const [horse] = rig({ id: "r1" }).members;
    const link = { ...horse, vehicleId: "u3", fleetNumber: "LINK-B", sequence: 2 };
    server.now("GET /api/combinations", ok([rig({ id: "r1", members: [horse, link] })]));
    await act(() => client.refetchQueries());
    await waitFor(() => expect(motive).toHaveValue(""));
    expect(screen.getByRole("button", { name: "Set rig" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(within(screen.getByRole("list")).getAllByRole("listitem")).toHaveLength(1);
  });
});
