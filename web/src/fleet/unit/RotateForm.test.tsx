import { type QueryClient } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi, beforeEach, afterEach } from "vitest";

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
import { Load } from "../../office/Load";
import { thisTruck } from "../../office/reads";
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

const elsewhere = () => respond(404, { code: "not_found", message: "no such vehicle" });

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

  it("shows a truck of the rig in another depot as a choice that cannot be picked, and no error", async () => {
    wireFetch({ rigs: [rig()], trailer: elsewhere });
    const user = userEvent.setup();
    renderForm();
    await user.click(await screen.findByRole("checkbox", { name: "Rotate POS1" }));
    await waitFor(() =>
      expect(optionNames("Unit for POS1")).toEqual([
        "HORSE-1",
        "LINK-5 (belongs to another depot)",
      ]),
    );
    expect(screen.getByRole("option", { name: /LINK-5/ })).toBeDisabled();
    expect(screen.queryByText(/could not find/)).toBeNull();
    expect(statusLines()).toEqual([]);
    expect(screen.queryByRole("link", { name: "Back to Units" })).toBeNull();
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

describe("a choice that leaves its list while the form is open", () => {
  const ENDED = rig({ effectiveTo: "2026-08-20T06:00:00Z" });
  const NOT_IN_THE_RIG = "LINK-5 is not in this unit's rig at that time";
  const chooseAgain = (code: string) => `Choose another unit for ${code}.`;
  const box = (name: string) => screen.getByRole("combobox", { name });

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    wireFetch({ rigs: [rig()], units: [sibling()] });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function sendPos1ToTheTrailer(user: ReturnType<typeof userEvent.setup>, target = true) {
    const form = renderForm({ hasOdometer: true });
    await siblingSettled(form.client);
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS2" }));
    await user.selectOptions(box("Unit for POS1"), "u5");
    if (target) await user.selectOptions(box("Target for POS1"), "p2");
    await user.selectOptions(box("Target for POS2"), "p1");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS1" }), "11.0");
    await user.type(screen.getByRole("textbox", { name: "Tread for POS2" }), "12.5");
    await user.type(screen.getByRole("textbox", { name: "Odometer for HORSE-1" }), "220000");
    return form;
  }

  async function nowAnswers(client: QueryClient, wiring: Wiring) {
    wireFetch(wiring);
    await act(() => client.refetchQueries());
  }

  it("keeps the unit and its target by their names when the rig ends, and says the server's words", async () => {
    const user = userEvent.setup();
    const { client } = await sendPos1ToTheTrailer(user);
    const odometer = screen.getByRole("textbox", { name: "Odometer for HORSE-1" });
    const rotation = () => respond(422, { code: "TY014", message: NOT_IN_THE_RIG });
    await nowAnswers(client, { rigs: [ENDED], rotation });

    await waitFor(() =>
      expect(box("Unit for POS1")).toHaveDisplayValue("LINK-5 (no longer listed)"),
    );
    expect(box("Target for POS1")).toHaveDisplayValue("POS2 (no longer listed)");
    expect(odometer).toHaveFocus();
    expect(screen.queryByRole("combobox", { name: "Unit for POS2" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Rotate" }));
    expect(await screen.findByText(NOT_IN_THE_RIG)).toBeVisible();
    expect(rotationBody()).toEqual({
      moves: [
        { tyreId: "t1", toVehicleId: "u5", toPositionId: "p2", treadMm: "11.0" },
        { tyreId: "t2", toPositionId: "p1", treadMm: "12.5" },
      ],
      odometers: { u9: 220000 },
    });
  });

  it("can be put right after the rig has ended, without losing the place", async () => {
    const user = userEvent.setup();
    const { client } = await sendPos1ToTheTrailer(user);
    await nowAnswers(client, { rigs: [ENDED] });
    await waitFor(() =>
      expect(optionNames("Unit for POS1")).toEqual(["HORSE-1", "LINK-5 (no longer listed)"]),
    );

    await user.selectOptions(box("Unit for POS1"), "u9");
    expect(box("Unit for POS1")).toHaveFocus();
    expect(optionNames("Unit for POS1")).toEqual(["HORSE-1"]);
    expect(box("Target for POS1")).toHaveDisplayValue("Choose…");
    await user.selectOptions(box("Target for POS1"), "p2");
    expect(screen.getByRole("textbox", { name: "Odometer" })).toHaveValue("220000");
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

  it("asks for another unit when the rig ended before a target was chosen", async () => {
    const user = userEvent.setup();
    const { client } = await sendPos1ToTheTrailer(user, false);
    await nowAnswers(client, { rigs: [ENDED] });
    await screen.findByRole("option", { name: "LINK-5 (no longer listed)" });
    await user.click(screen.getByRole("button", { name: "Rotate" }));
    expect(screen.getByRole("alert")).toHaveTextContent(chooseAgain("POS1"));
    expect(rotationCalls()).toEqual([]);
  });

  it("names a chosen unit once when it moves to another depot, and sends no tyre there", async () => {
    const user = userEvent.setup();
    const { client } = await sendPos1ToTheTrailer(user);
    await nowAnswers(client, { rigs: [rig()], trailer: elsewhere });
    await waitFor(() =>
      expect(optionNames("Unit for POS1")).toEqual([
        "HORSE-1",
        "LINK-5 (belongs to another depot)",
      ]),
    );
    expect(box("Unit for POS1")).toHaveDisplayValue("LINK-5 (belongs to another depot)");
    expect(statusLines()).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Rotate" }));
    expect(screen.getByRole("alert")).toHaveTextContent(chooseAgain("POS1"));
    expect(rotationCalls()).toEqual([]);

    await nowAnswers(client, { rigs: [rig()], units: [sibling()] });
    await waitFor(() => expect(box("Unit for POS1")).toHaveDisplayValue("LINK-5"));
    expect(box("Target for POS1")).toHaveDisplayValue("POS2");
  });

  it("keeps asking for the odometer of a chosen unit after the rig has ended", async () => {
    const horse = sibling({ hasOdometer: true });
    wireFetch({ rigs: [rig()], units: [horse] });
    const user = userEvent.setup();
    const { client } = await sendPos1ToTheTrailer(user);
    await user.type(screen.getByRole("textbox", { name: "Odometer for LINK-5" }), "88000");
    await nowAnswers(client, { rigs: [ENDED], units: [horse] });
    await screen.findByRole("option", { name: "LINK-5 (no longer listed)" });
    expect(screen.getByRole("textbox", { name: "Odometer for LINK-5" })).toHaveValue("88000");
    await user.click(screen.getByRole("button", { name: "Rotate" }));
    await screen.findByText("The rotation was applied.");
    expect(rotationBody()).toHaveProperty("odometers", { u9: 220000, u5: 88000 });
  });

  it("calls a chosen unit by its newest name, and keeps its odometer", async () => {
    const horse = sibling({ hasOdometer: true });
    wireFetch({ rigs: [rig()], units: [horse] });
    const user = userEvent.setup();
    const { client } = await sendPos1ToTheTrailer(user);
    await user.type(screen.getByRole("textbox", { name: "Odometer for LINK-5" }), "88000");
    await nowAnswers(client, { rigs: [rig()], units: [{ ...horse, fleetNumber: "LINK-6" }] });
    expect(await screen.findByRole("textbox", { name: "Odometer for LINK-6" })).toHaveValue(
      "88000",
    );
  });

  it("forgets the unit of a position that is no longer picked", async () => {
    const user = userEvent.setup();
    const { client } = await sendPos1ToTheTrailer(user);
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    expect(box("Unit for POS1")).toHaveDisplayValue("HORSE-1");
    expect(box("Target for POS1")).toHaveDisplayValue("Choose…");

    await user.selectOptions(box("Unit for POS1"), "u5");
    await nowAnswers(client, { rigs: [ENDED] });
    await screen.findByRole("option", { name: "LINK-5 (no longer listed)" });
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
    expect(screen.queryByRole("combobox", { name: "Unit for POS1" })).toBeNull();
    expect(optionNames("Target for POS1")).toEqual(["Choose…", "POS1", "POS2", "POS3"]);
  });

  it("keeps a target on the trailer when the same position of this unit is no longer picked", async () => {
    const user = userEvent.setup();
    await sendPos1ToTheTrailer(user);
    await user.click(screen.getByRole("checkbox", { name: "Rotate POS2" }));
    expect(box("Target for POS1")).toHaveDisplayValue("POS2");
  });

  it("keeps a target by its name when a colleague has fitted a tyre there", async () => {
    const taken = "position POS2 carries a tyre this rotation does not move";
    const user = userEvent.setup();
    const { client } = await sendPos1ToTheTrailer(user);
    const [p1, p2, p3] = sibling().positions;
    const fitment = openFitment({ fitmentId: "f6", tyreId: "t6", displayCode: "TY006" });
    await nowAnswers(client, {
      rigs: [rig()],
      units: [sibling({ positions: [p1, { ...p2, fitment }, p3] })],
      rotation: () => respond(422, { code: "TY014", message: taken }),
    });
    await waitFor(() =>
      expect(box("Target for POS1")).toHaveDisplayValue("POS2 (no longer listed)"),
    );
    await user.click(screen.getByRole("button", { name: "Rotate" }));
    expect(await screen.findByText(taken)).toBeVisible();
  });
});

describe("a pick belongs to the tyre that stood there", () => {
  const [first, second, empty] = threePositions();
  const now = (position: Unit["positions"][number], n: number) => ({
    ...position,
    fitment: openFitment({ fitmentId: `now${n}`, tyreId: `t${n}`, displayCode: `TY00${n}` }),
  });
  const third = now(empty, 3);
  const swapped = [now(first, 2), now(second, 1), third];
  const replaced = [now(first, 9), second, third];
  const ALREADY_THERE = "The tyres already stand where you want them. This press sent nothing.";
  const moved = sibling({
    positions: sibling().positions.map((p) => (p.id === "p2" ? now(p, 1) : p)),
  });
  const MOVED_ON =
    "The tyre at POS1 is now TY002, and you picked TY001. Take the tick away, pick POS1 again, enter the tread of TY002 and choose the targets again.";
  const REPLACED =
    "The tyre at POS1 is now TY009, and you picked TY001. Take the tick away, pick POS1 again, enter the tread of TY009 and choose the targets again.";

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const tick = (code: string) =>
    userEvent.click(screen.getByRole("checkbox", { name: `Rotate ${code}` }));
  const press = () => userEvent.click(screen.getByRole("button", { name: "Rotate" }));
  const alerts = () => screen.getAllByRole("alert").map((line) => line.textContent);

  async function typed(...moves: [from: string, target: string, tread: string, unit?: string][]) {
    const client = testQueryClient();
    const stands = (positions: Unit["positions"], wiring: Wiring = {}) => {
      const trailer = () => respond(200, sibling());
      const units = [unit({ id: "u9", hasOdometer: false, positions })];
      wireFetch({
        rigs: moves.some((move) => move.length > 3) ? [rig()] : [],
        units,
        trailer,
        ...wiring,
      });
    };
    stands([first, second, third]);
    renderWithActor(<Load of={thisTruck("u9")}>{(read) => <RotateForm unit={read} />}</Load>, {
      capabilities: ["ManageAssets"],
      withRouter: true,
      client,
    });
    await screen.findByRole("checkbox", { name: "Rotate POS1" });
    for (const [from] of moves) await tick(from);
    for (const [from, target, tread, to] of moves) {
      if (to !== undefined) {
        await siblingSettled(client);
        await userEvent.selectOptions(screen.getByLabelText(`Unit for ${from}`), to);
      }
      await userEvent.selectOptions(screen.getByLabelText(`Target for ${from}`), target);
      await userEvent.type(screen.getByLabelText(`Tread for ${from}`), tread);
    }
    const readAgain = (positions: Unit["positions"]) => {
      stands(positions);
      return act(() => client.refetchQueries());
    };
    return { stands, readAgain };
  }

  const swap = () => typed(["POS1", "p2", "4.5"], ["POS2", "p1", "12.5"]);

  it.each([
    ["the tyre was replaced", [replaced], REPLACED],
    ["the tyre was taken off and another fitted", [[empty], replaced], REPLACED],
    ["the same rotation is on the truck already", [swapped], ALREADY_THERE],
  ])("sends nothing when %s, and says so", async (_, reads, said) => {
    const { readAgain } = await swap();
    for (const positions of reads) await readAgain(positions);
    await press();
    expect(alerts()).toEqual([said]);
    expect(screen.getByLabelText("Tread for POS1")).toHaveValue("4.5");
    expect(rotationCalls()).toEqual([]);
  });

  it("does not send the rest of a rotation when one of its tyres was taken off", async () => {
    const { readAgain } = await typed(
      ["POS1", "p2", "4.5"],
      ["POS2", "p3", "12.5"],
      ["POS3", "p1", "9"],
    );
    await readAgain([first, second, empty]);
    await press();
    expect(alerts()).toEqual([
      "TY003 is no longer at POS3. Take the tick away at POS3 and choose the targets again.",
    ]);
    expect(rotationCalls()).toEqual([]);

    await tick("POS3");
    expect(screen.queryByRole("checkbox", { name: "Rotate POS3" })).toBeNull();
    expect(screen.getByRole("button", { name: "Rotate" })).toHaveFocus();
    await userEvent.selectOptions(screen.getByLabelText("Target for POS2"), "p3");
    await press();
    await screen.findByText("The rotation was applied.");
    expect(rotationBody()).toEqual({
      moves: [
        { tyreId: "t1", toPositionId: "p2", treadMm: "4.5" },
        { tyreId: "t2", toPositionId: "p3", treadMm: "12.5" },
      ],
    });
  });

  const lost = () => {
    throw new TypeError("Failed to fetch");
  };

  it("reads the truck again after an answer that was lost, so the next press sends nothing", async () => {
    const { stands } = await swap();
    stands(swapped, { rotation: lost });
    await press();
    await screen.findByText(/^The rotation could not be applied/);
    await press();
    expect(alerts()).toEqual([ALREADY_THERE]);
    expect(rotationCalls()).toHaveLength(1);
  });

  it.each([
    ["knows that a tyre stands on the trailer already", () => respond(200, moved), ALREADY_THERE],
    ["compares with this truck alone when the trailer cannot be read", lost, MOVED_ON],
  ])("after a lost answer it %s, and sends nothing", async (_, trailer, said) => {
    const { stands } = await typed(["POS1", "p2", "4.5", "u5"], ["POS2", "p1", "12.5"]);
    stands([now(first, 2), { ...second, fitment: null }, third], { rotation: lost, trailer });
    await press();
    await screen.findByText(/^The rotation could not be applied/);
    await press();
    expect(alerts()[0]).toBe(said);
    expect(rotationCalls()).toHaveLength(1);
  });

  it("brings what the form says into the window, at each press", async () => {
    const shown = vi.spyOn(Element.prototype, "scrollIntoView");
    onTestFinished(() => shown.mockRestore());
    const { readAgain } = await swap();
    await readAgain(replaced);
    await press();
    await press();
    expect(shown.mock.contexts.map((line) => (line as Element).textContent)).toEqual([
      REPLACED,
      REPLACED,
    ]);
    await userEvent.type(screen.getByLabelText("Tread for POS1"), "1");
    expect(shown).toHaveBeenCalledTimes(2);
  });

  it("starts without a tread when the position is picked again, and then sends the new tyre", async () => {
    const { readAgain } = await swap();
    await readAgain(replaced);
    await tick("POS1");
    await tick("POS1");
    expect(screen.getByLabelText("Tread for POS1")).toHaveValue("");

    await userEvent.selectOptions(screen.getByLabelText("Target for POS1"), "p2");
    await userEvent.selectOptions(screen.getByLabelText("Target for POS2"), "p1");
    await userEvent.type(screen.getByLabelText("Tread for POS1"), "18");
    await press();
    await screen.findByText("The rotation was applied.");
    expect(rotationBody()).toEqual({
      moves: [
        { tyreId: "t9", toPositionId: "p2", treadMm: "18" },
        { tyreId: "t2", toPositionId: "p1", treadMm: "12.5" },
      ],
    });
    expect(screen.queryByRole("checkbox", { checked: true })).toBeNull();
  });

  it("sends what was typed when the same tyre was taken off and fitted again", async () => {
    const { readAgain } = await swap();
    await readAgain([now(first, 1), second, third]);
    await press();
    await screen.findByText("The rotation was applied.");
    expect(rotationBody()).toHaveProperty("moves.0", {
      tyreId: "t1",
      toPositionId: "p2",
      treadMm: "4.5",
    });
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
