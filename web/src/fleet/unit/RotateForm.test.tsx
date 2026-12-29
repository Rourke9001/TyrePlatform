import { type QueryClient } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import { RotateForm } from "./RotateForm";
import {
  onboardingProgressKey,
  openFitmentsKey,
  rigsKey,
  tyresKey,
  unitConditionKey,
  unitKey,
  vehiclesKey,
} from "./queryKeys";
import { getDevTenantId } from "../../api/devTenant";
import type { Rig } from "../../api/combinations";
import { officeQueryClient } from "../../api/queryClient";
import type { Unit } from "../../api/units";
import {
  openFitment,
  renderWithActor,
  requestedUrl,
  respond,
  sentBody,
  testQueryClient,
  unit,
  unitPosition,
} from "../../test/fixtures";
import { statusLines } from "../../test/statusLines";

const TENANT = getDevTenantId() ?? "default";

function threePositions(): Unit["positions"] {
  return [
    unitPosition({
      id: "p1",
      code: "POS1",
      fitment: openFitment({ fitmentId: "f1", tyreId: "t1", displayCode: "TY001" }),
    }),
    unitPosition({
      id: "p2",
      code: "POS2",
      side: "RIGHT",
      fitment: openFitment({ fitmentId: "f2", tyreId: "t2", displayCode: "TY002" }),
    }),
    unitPosition({ id: "p3", code: "POS3", axleNumber: 2, fitment: null }),
  ];
}

// Position ids belong to the axle layout, so two units can share them. This
// sibling reuses p1, p2 and p3 to cover that.
function sibling(overrides: Partial<Unit> = {}): Unit {
  return unit({
    id: "u5",
    fleetNumber: "LINK-5",
    unitKind: "TRAILER",
    hasOdometer: false,
    positions: [
      unitPosition({
        id: "p1",
        code: "POS1",
        fitment: openFitment({ fitmentId: "f5", tyreId: "t5", displayCode: "TY005" }),
      }),
      unitPosition({ id: "p2", code: "POS2", side: "RIGHT", fitment: null }),
      unitPosition({ id: "p3", code: "POS3", axleNumber: 2, fitment: null }),
    ],
    ...overrides,
  });
}

function rig(overrides: Partial<Rig> = {}): Rig {
  return {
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
    ...overrides,
  };
}

interface Wiring {
  rigs?: Rig[] | (() => Response);
  units?: Unit[];
  trailer?: () => Response;
  rotation?: () => Response;
}

function wireFetch(wiring: Wiring) {
  vi.mocked(fetch).mockImplementation((input) => {
    const url = requestedUrl(input);
    if (url === "/api/combinations") {
      const { rigs = [] } = wiring;
      return Promise.resolve(typeof rigs === "function" ? rigs() : respond(200, rigs));
    }
    if (url.endsWith("/rotations")) {
      return Promise.resolve(wiring.rotation?.() ?? respond(200, { moves: [] }));
    }
    if (url === "/api/vehicles/u5" && wiring.trailer !== undefined) {
      return Promise.resolve(wiring.trailer());
    }
    const read = (wiring.units ?? []).find((u) => url === `/api/vehicles/${u.id}`);
    if (read !== undefined) {
      return Promise.resolve(respond(200, read));
    }
    throw new Error(`unstubbed fetch: ${url}`);
  });
}

function rotationCalls(): number[] {
  return vi
    .mocked(fetch)
    .mock.calls.flatMap((call, index) =>
      requestedUrl(call[0]).endsWith("/rotations") ? [index] : [],
    );
}

function rotationBody(): unknown {
  const calls = rotationCalls();
  if (calls.length !== 1) {
    throw new Error(`expected exactly one rotation POST, saw ${calls.length}`);
  }
  return sentBody(calls[0]);
}

function renderForm(overrides: Partial<Unit> = {}, client: QueryClient = testQueryClient()) {
  const u = unit({ id: "u9", positions: threePositions(), ...overrides });
  return {
    client,
    ...renderWithActor(<RotateForm unit={u} />, {
      capabilities: ["ManageAssets"],
      withRouter: true,
      client,
    }),
  };
}

async function rigsSettled(client: QueryClient) {
  await waitFor(() => {
    expect(client.getQueryState(rigsKey(TENANT))?.status).toBe("success");
  });
}

async function siblingSettled(client: QueryClient) {
  await rigsSettled(client);
  await waitFor(() => {
    expect(client.getQueryState(unitKey("u5"))?.status).toBe("success");
  });
}

function optionNames(name: string): string[] {
  return within(screen.getByRole("combobox", { name }))
    .getAllByRole("option")
    .map((option) => option.textContent ?? "");
}

function selectValue(name: string): string {
  const element = screen.getByRole("combobox", { name });
  if (!(element instanceof HTMLSelectElement)) {
    throw new Error(`${name} is not a select`);
  }
  return element.value;
}

function submitPastValidation() {
  const form = screen.getByRole("button", { name: "Rotate" }).closest("form");
  if (form === null) {
    throw new Error("the rotate button is not inside a form");
  }
  fireEvent.submit(form);
}

describe("rotating tyres across the units of a rig", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    wireFetch({});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("offers only the occupied positions, an empty one has nothing to move", () => {
    renderForm();
    expect(screen.getByRole("checkbox", { name: "Rotate POS1" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Rotate POS3" })).toBeNull();
  });

  it("sends one move per checked position, each with its target and tread", async () => {
    const user = userEvent.setup();
    renderForm({ hasOdometer: true });

    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS2" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS1" }), "p2");
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS2" }), "p1");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS1" }), "11.0");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS2" }), "12.5");
    await user.type(screen.getByRole("textbox", { name: "Odometer" }), "220000");
    await user.click(screen.getByRole("button", { name: "Rotate" }));

    expect(await screen.findByText("The rotation was applied.")).toBeTruthy();
    const url = requestedUrl(vi.mocked(fetch).mock.calls[rotationCalls()[0]][0]);
    expect(url).toBe("/api/vehicles/u9/rotations");
    expect(rotationBody()).toEqual({
      moves: [
        { tyreId: "t1", toPositionId: "p2", treadMm: "11.0" },
        { tyreId: "t2", toPositionId: "p1", treadMm: "12.5" },
      ],
      odometer: 220000,
    });
  });

  it("refuses a tread the server would round, at the field of the position it is for", async () => {
    const user = userEvent.setup();
    renderForm({ hasOdometer: false });

    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS2" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS1" }), "p2");
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS2" }), "p1");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS1" }), "11.0");
    const misshapen = screen.getByRole("textbox", { name: "Tread for POS2" });
    await user.type(misshapen, "12.55");
    await user.click(screen.getByRole("button", { name: "Rotate" }));

    expect(misshapen).toBeInvalid();
    expect(misshapen).toHaveAccessibleDescription(/depth in millimetres/);
    expect(misshapen).toHaveFocus();
    expect(screen.getByRole("textbox", { name: "Tread for POS1" })).toBeValid();
    expect(rotationCalls()).toEqual([]);
  });

  it("names no destination unit, and offers no unit column, outside an open rig", async () => {
    wireFetch({ rigs: [rig({ effectiveTo: "2026-08-20T06:00:00Z" })] });
    const user = userEvent.setup();
    const { client } = renderForm({ hasOdometer: false });
    await rigsSettled(client);

    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS2" }));
    expect(screen.queryByRole("combobox", { name: "Unit for POS1" })).toBeNull();

    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS1" }), "p3");
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS2" }), "p1");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS1" }), "11.0");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS2" }), "12.5");
    await user.click(screen.getByRole("button", { name: "Rotate" }));

    await screen.findByText("The rotation was applied.");
    const body = rotationBody();
    expect(body).toEqual({
      moves: [
        { tyreId: "t1", toPositionId: "p3", treadMm: "11.0" },
        { tyreId: "t2", toPositionId: "p1", treadMm: "12.5" },
      ],
    });
    expect(JSON.stringify(body)).not.toContain("toVehicleId");
  });

  it("offers the rig's units in each picked row, defaulting to this one", async () => {
    wireFetch({ rigs: [rig()], units: [sibling()] });
    const user = userEvent.setup();
    const { client } = renderForm({ hasOdometer: true });
    await siblingSettled(client);

    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));

    expect(optionNames("Unit for POS1")).toEqual(["HORSE-1", "LINK-5"]);
    expect(selectValue("Unit for POS1")).toBe("u9");
  });

  it("draws no line above the positions while the rig loads, and says it where the unit is chosen", async () => {
    const waits: Record<string, (response: Response) => void> = {};
    vi.mocked(fetch).mockImplementation(
      (input) => new Promise((resolve) => (waits[requestedUrl(input)] = resolve)),
    );
    renderForm();
    expect(screen.queryByText(/^Loading/)).toBeNull();
    await userEvent.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    expect(screen.getByText("Loading the rigs…")).toBeVisible();

    waits["/api/combinations"](respond(200, [rig()]));
    await waitFor(() =>
      expect(optionNames("Unit for POS1")).toEqual(["HORSE-1", "Loading LINK-5…"]),
    );
    expect(screen.getByRole("option", { name: "Loading LINK-5…" })).toBeDisabled();
    expect(screen.getAllByText(/^Loading/)).toHaveLength(1);

    waits["/api/vehicles/u5"](respond(200, sibling()));
    await waitFor(() => expect(optionNames("Unit for POS1")).toEqual(["HORSE-1", "LINK-5"]));
    expect(screen.getByRole("option", { name: "LINK-5" })).toBeEnabled();
  });

  it("offers only the positions free on the chosen unit, per (unit, position) pair", async () => {
    wireFetch({ rigs: [rig()], units: [sibling()] });
    const user = userEvent.setup();
    const { client } = renderForm({
      hasOdometer: true,
      positions: [
        ...threePositions(),
        unitPosition({
          id: "p4",
          code: "POS4",
          axleNumber: 2,
          side: "RIGHT",
          fitment: openFitment({ fitmentId: "f4", tyreId: "t4", displayCode: "TY004" }),
        }),
      ],
    });
    await siblingSettled(client);

    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS2" }));

    expect(optionNames("Target for POS1")).toEqual(["Choose…", "POS1", "POS2", "POS3"]);

    await user.selectOptions(screen.getByRole("combobox", { name: "Unit for POS1" }), "u5");

    expect(optionNames("Target for POS1")).toEqual(["Choose…", "POS2", "POS3"]);
    expect(selectValue("Target for POS1")).toBe("");
  });

  it("refuses a target that has stopped being offerable since it was picked", async () => {
    const user = userEvent.setup();
    renderForm({
      hasOdometer: false,
      positions: [
        ...threePositions(),
        unitPosition({
          id: "p4",
          code: "POS4",
          axleNumber: 2,
          side: "RIGHT",
          fitment: openFitment({ fitmentId: "f4", tyreId: "t4", displayCode: "TY004" }),
        }),
      ],
    });

    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS2" }));
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS4" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS1" }), "p2");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS1" }), "11.0");
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS4" }), "p3");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS4" }), "13.0");

    await user.click(screen.getByRole("checkbox", { name: "Rotate POS2" }));

    expect(optionNames("Target for POS1")).toEqual(["Choose…", "POS1", "POS3", "POS4"]);
    expect(selectValue("Target for POS1")).toBe("");

    await user.click(screen.getByRole("button", { name: "Rotate" }));

    expect(screen.getByRole("alert").textContent).toBe(
      "Every picked position needs a target and a tread reading.",
    );
    expect(rotationCalls()).toEqual([]);
  });

  it("asks an odometer per unit and sends odometers when the rotation crosses units", async () => {
    wireFetch({ rigs: [rig()], units: [sibling()] });
    const user = userEvent.setup();
    const { client } = renderForm({ hasOdometer: true });
    await siblingSettled(client);

    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS2" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Unit for POS1" }), "u5");
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS1" }), "p2");
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS2" }), "p1");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS1" }), "11.0");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS2" }), "12.5");

    expect(screen.queryByRole("textbox", { name: "Odometer" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Odometer for LINK-5" })).toBeNull();
    await user.type(screen.getByRole("textbox", { name: "Odometer for HORSE-1" }), "220000");
    await user.click(screen.getByRole("button", { name: "Rotate" }));

    await screen.findByText("The rotation was applied.");
    expect(rotationBody()).toEqual({
      moves: [
        { tyreId: "t1", toVehicleId: "u5", toPositionId: "p2", treadMm: "11.0" },
        { tyreId: "t2", toPositionId: "p1", treadMm: "12.5" },
      ],
      odometers: { u9: 220000 },
    });
  });

  it("still sends the single odometer when every move stays on this unit", async () => {
    wireFetch({ rigs: [rig()], units: [sibling()] });
    const user = userEvent.setup();
    const { client } = renderForm({ hasOdometer: true });
    await siblingSettled(client);

    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS2" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS1" }), "p2");
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS2" }), "p1");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS1" }), "11.0");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS2" }), "12.5");
    await user.type(screen.getByRole("textbox", { name: "Odometer" }), "220000");
    await user.click(screen.getByRole("button", { name: "Rotate" }));

    await screen.findByText("The rotation was applied.");
    expect(rotationBody()).toEqual({
      moves: [
        { tyreId: "t1", toPositionId: "p2", treadMm: "11.0" },
        { tyreId: "t2", toPositionId: "p1", treadMm: "12.5" },
      ],
      odometer: 220000,
    });
  });

  it("invalidates every unit of the rig, not only this one", async () => {
    wireFetch({ rigs: [rig()], units: [sibling()] });
    const user = userEvent.setup();
    const client = testQueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    renderForm({ hasOdometer: false }, client);
    await siblingSettled(client);

    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS2" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Unit for POS1" }), "u5");
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS1" }), "p2");
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS2" }), "p1");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS1" }), "11.0");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS2" }), "12.5");
    await user.click(screen.getByRole("button", { name: "Rotate" }));

    await screen.findByText("The rotation was applied.");
    for (const id of ["u5", "u9"]) {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: unitKey(id) });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: unitConditionKey(id) });
    }
    expect(invalidate).toHaveBeenCalledWith({ queryKey: tyresKey(TENANT) });
  });

  it("drops the standing confirmation when the next attempt is refused", async () => {
    const user = userEvent.setup();
    renderForm({ hasOdometer: false });

    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS2" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS1" }), "p2");
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS2" }), "p1");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS1" }), "11.0");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS2" }), "12.5");
    await user.click(screen.getByRole("button", { name: "Rotate" }));
    await screen.findByText("The rotation was applied.");

    await user.click(screen.getByRole("checkbox", { name: "Rotate POS2" }));
    await user.click(screen.getByRole("button", { name: "Rotate" }));

    expect(screen.getByRole("alert").textContent).toContain("two positions");
    expect(screen.queryByText("The rotation was applied.")).toBeNull();
  });

  it.each(["125 000", "125.7"])(
    "refuses the odometer %s rather than sending a truncated reading",
    async (typed) => {
      const user = userEvent.setup();
      renderForm({ hasOdometer: true });

      await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
      await user.click(screen.getByRole("checkbox", { name: "Rotate POS2" }));
      await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS1" }), "p2");
      await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS2" }), "p1");
      await user.type(screen.getByRole("textbox", { name: "Tread for POS1" }), "11.0");
      await user.type(screen.getByRole("textbox", { name: "Tread for POS2" }), "12.5");
      await user.type(screen.getByRole("textbox", { name: "Odometer" }), typed);
      await user.click(screen.getByRole("button", { name: "Rotate" }));

      expect(screen.getByRole("alert").textContent).toContain("digits only");
      expect(rotationCalls()).toEqual([]);
    },
  );

  it("refuses a per-unit odometer that is not whole kilometres", async () => {
    wireFetch({ rigs: [rig()], units: [sibling({ hasOdometer: true })] });
    const user = userEvent.setup();
    const { client } = renderForm({ hasOdometer: true });
    await siblingSettled(client);

    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS2" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Unit for POS1" }), "u5");
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS1" }), "p2");
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS2" }), "p1");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS1" }), "11.0");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS2" }), "12.5");
    await user.type(screen.getByRole("textbox", { name: "Odometer for HORSE-1" }), "220000");
    await user.type(screen.getByRole("textbox", { name: "Odometer for LINK-5" }), "88 000");
    await user.click(screen.getByRole("button", { name: "Rotate" }));

    expect(screen.getByRole("alert").textContent).toContain("digits only");
    expect(rotationCalls()).toEqual([]);
  });

  it("refuses a blank odometer on a unit that has one", async () => {
    const user = userEvent.setup();
    renderForm({ hasOdometer: true });

    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS2" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS1" }), "p2");
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS2" }), "p1");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS1" }), "11.0");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS2" }), "12.5");
    submitPastValidation();

    expect(screen.getByRole("alert").textContent).toBe(
      "Enter the odometer: this unit needs a reading with every write.",
    );
    expect(rotationCalls()).toEqual([]);
  });

  it("refuses a blank per-unit odometer when the rotation crosses units", async () => {
    wireFetch({ rigs: [rig()], units: [sibling({ hasOdometer: true })] });
    const user = userEvent.setup();
    const { client } = renderForm({ hasOdometer: true });
    await siblingSettled(client);

    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS2" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Unit for POS1" }), "u5");
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS1" }), "p2");
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS2" }), "p1");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS1" }), "11.0");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS2" }), "12.5");
    await user.type(screen.getByRole("textbox", { name: "Odometer for HORSE-1" }), "220000");
    submitPastValidation();

    expect(screen.getByRole("alert").textContent).toBe(
      "Enter the odometer: this unit needs a reading with every write.",
    );
    expect(rotationCalls()).toEqual([]);
  });

  it("refuses to send a rotation of one position", async () => {
    const user = userEvent.setup();
    renderForm({ hasOdometer: false });

    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS1" }), "p3");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS1" }), "11.0");
    await user.click(screen.getByRole("button", { name: "Rotate" }));

    expect(rotationCalls()).toEqual([]);
    expect(screen.getByRole("alert").textContent).toContain("two positions");
  });

  it("marks the unit list and its fleet figure stale", async () => {
    const user = userEvent.setup();
    const client = testQueryClient();
    const keys = [vehiclesKey(TENANT), onboardingProgressKey(TENANT)];
    for (const key of keys) client.setQueryData(key, []);
    renderForm({ hasOdometer: false }, client);

    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS2" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS1" }), "p2");
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS2" }), "p1");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS1" }), "11.0");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS2" }), "12.5");
    await user.click(screen.getByRole("button", { name: "Rotate" }));

    await waitFor(() => {
      for (const key of keys) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    });
  });

  it("invalidates the fleet-wide fitments list its moves make stale", async () => {
    const user = userEvent.setup();
    const client = testQueryClient();
    const key = openFitmentsKey(TENANT);
    client.setQueryData(key, []);
    renderForm({ hasOdometer: false }, client);

    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS2" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS1" }), "p2");
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS2" }), "p1");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS1" }), "11.0");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS2" }), "12.5");
    await user.click(screen.getByRole("button", { name: "Rotate" }));

    await waitFor(() => {
      expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    });
  });

  it("speaks TY009 rather than the general sentence", async () => {
    const message = "fitment odometer is required for a unit that has one";
    wireFetch({ rotation: () => respond(422, { code: "TY009", message }) });
    const user = userEvent.setup();
    renderForm({ hasOdometer: false });

    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS2" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS1" }), "p2");
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS2" }), "p1");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS1" }), "11.0");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS2" }), "12.5");
    await user.click(screen.getByRole("button", { name: "Rotate" }));

    expect((await screen.findByRole("alert")).textContent).toBe(message);
  });

  it("speaks TY014 verbatim rather than the general sentence", async () => {
    const message = "tyre TY001 is not on this unit or its rig";
    wireFetch({
      rigs: [rig()],
      units: [sibling()],
      rotation: () => respond(422, { code: "TY014", message }),
    });
    const user = userEvent.setup();
    const { client } = renderForm({ hasOdometer: false });
    await siblingSettled(client);

    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS2" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Unit for POS1" }), "u5");
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS1" }), "p2");
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS2" }), "p1");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS1" }), "11.0");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS2" }), "12.5");
    await user.click(screen.getByRole("button", { name: "Rotate" }));

    expect((await screen.findByRole("alert")).textContent).toBe(message);
  });

  it("names every row control by visible text, with no aria-label", async () => {
    wireFetch({ rigs: [rig()], units: [sibling()] });
    const user = userEvent.setup();
    const { client } = renderForm({ hasOdometer: false });
    await siblingSettled(client);

    const pick = screen.getByRole("checkbox", { name: "Rotate POS1" });
    expect(pick.hasAttribute("aria-label")).toBe(false);
    await user.click(pick);
    for (const name of ["Unit for POS1", "Target for POS1"]) {
      const control = screen.getByLabelText(name);
      expect(control.tagName).toBe("SELECT");
      expect(control.hasAttribute("aria-label")).toBe(false);
    }
    const tread = screen.getByLabelText("Tread for POS1");
    expect(tread.tagName).toBe("INPUT");
    expect(tread.hasAttribute("aria-label")).toBe(false);
  });

  it("never asks a trailer for an odometer and asks a horse for one", () => {
    const { unmount } = renderForm({ hasOdometer: true });
    expect(screen.getByRole("textbox", { name: "Odometer" }).hasAttribute("required")).toBe(true);
    unmount();

    renderForm({ hasOdometer: false, unitKind: "TRAILER" });
    expect(screen.queryByRole("textbox", { name: "Odometer" })).toBeNull();
  });
});

describe("what the rotation could not read", () => {
  const boom = () => respond(500, { code: "internal", message: "pool closed" });

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("says that the rigs did not load, and keeps what is typed when they do", async () => {
    wireFetch({ rigs: boom });
    const user = userEvent.setup();
    renderForm();
    expect(await screen.findByText("We could not load the rigs.")).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    await user.type(screen.getByRole("textbox", { name: "Tread for POS1" }), "11.0");
    expect(screen.queryByRole("combobox", { name: "Unit for POS1" })).toBeNull();

    wireFetch({ rigs: [rig()], units: [sibling()] });
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(optionNames("Unit for POS1")).toEqual(["HORSE-1", "LINK-5"]));
    expect(statusLines()).toEqual([]);
    expect(screen.getByRole("textbox", { name: "Tread for POS1" })).toHaveValue("11.0");
  });

  it("names the truck of the rig that did not load, and offers it once it does", async () => {
    wireFetch({ rigs: [rig()], trailer: boom });
    const user = userEvent.setup();
    renderForm();
    expect(await screen.findByText("We could not load LINK-5.")).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    expect(optionNames("Unit for POS1")).toEqual(["HORSE-1"]);

    wireFetch({ rigs: [rig()], units: [sibling()] });
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(optionNames("Unit for POS1")).toEqual(["HORSE-1", "LINK-5"]));
    expect(statusLines()).toEqual([]);
  });

  it("says that a truck of the rig is still loading while its failed read is asked again", async () => {
    wireFetch({ rigs: [rig()], trailer: boom });
    const user = userEvent.setup();
    const { client } = renderForm({}, officeQueryClient());
    await waitFor(() =>
      expect(client.getQueryState(unitKey("u5"))?.fetchFailureCount).toBeGreaterThan(0),
    );
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    expect(optionNames("Unit for POS1")).toEqual(["HORSE-1", "Loading LINK-5…"]);
  });

  it("does not blame the server for a truck of the rig in another depot", async () => {
    wireFetch({
      rigs: [rig()],
      trailer: () => respond(404, { code: "not_found", message: "no such vehicle" }),
    });
    renderForm();
    expect(await screen.findByText("We could not find LINK-5.")).toBeInTheDocument();
    expect(statusLines()[0]).toHaveTextContent("it may be outside your depots.");
    expect(screen.getByRole("link", { name: "Back to Units" })).toHaveAttribute("href", "/fleet");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("says in the page's notice that a truck of the rig could not be checked", async () => {
    wireFetch({ rigs: [rig()], units: [sibling()] });
    const { client } = renderForm();
    await siblingSettled(client);

    wireFetch({ rigs: [rig()], trailer: boom });
    await act(() => client.refetchQueries());
    expect(await screen.findByText("We could not check LINK-5.")).toBeInTheDocument();
  });
});

describe("a rotation recorded for an earlier day", () => {
  const WHY = "Why it is recorded late";

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    wireFetch({});
    vi.useFakeTimers({ now: new Date("2026-11-25T10:00:00Z"), toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function pickTheSwap(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS2" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS1" }), "p2");
    await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS2" }), "p1");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS1" }), "11.0");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS2" }), "12.5");
  }

  it("asks why for an earlier day and sends the day with the reason", async () => {
    const user = userEvent.setup();
    renderForm({ hasOdometer: false });
    await pickTheSwap(user);

    expect(screen.queryByRole("textbox", { name: WHY })).toBeNull();
    fireEvent.change(screen.getByLabelText("Occurred on"), { target: { value: "2026-11-20" } });
    const why = screen.getByRole("textbox", { name: WHY });
    await user.type(why, "  ");
    await user.click(screen.getByRole("button", { name: "Rotate" }));
    expect(
      await screen.findByText("Say why this movement is recorded for an earlier day."),
    ).toBeTruthy();
    expect(rotationCalls()).toHaveLength(0);

    await user.clear(why);
    await user.type(why, "job card");
    await user.click(screen.getByRole("button", { name: "Rotate" }));
    expect(await screen.findByText("The rotation was applied.")).toBeTruthy();
    expect(rotationBody()).toEqual({
      moves: [
        { tyreId: "t1", toPositionId: "p2", treadMm: "11.0" },
        { tyreId: "t2", toPositionId: "p1", treadMm: "12.5" },
      ],
      occurredOn: "2026-11-20",
      backdateReason: "job card",
    });
  });

  it("sends a typed future day and speaks the database's refusal", async () => {
    const message = "a movement is recorded on or before today, never on a future date";
    wireFetch({ rotation: () => respond(422, { code: "TY014", message }) });
    const user = userEvent.setup();
    renderForm({ hasOdometer: false });
    await pickTheSwap(user);

    fireEvent.change(screen.getByLabelText("Occurred on"), { target: { value: "2999-01-01" } });
    submitPastValidation();

    expect((await screen.findByRole("alert")).textContent).toBe(message);
    expect(rotationBody()).toEqual({
      moves: [
        { tyreId: "t1", toPositionId: "p2", treadMm: "11.0" },
        { tyreId: "t2", toPositionId: "p1", treadMm: "12.5" },
      ],
      occurredOn: "2999-01-01",
    });
  });
});
