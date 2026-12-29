import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import type { ReactElement } from "react";

import { AddUnit } from "./AddUnit";
import { Load } from "../office/Load";
import { theUnits } from "../office/reads";
import { fakeServer, ok, refuse } from "../test/fakeServer";
import { renderWithActor, respond, testQueryClient } from "../test/fixtures";
import { readTheFirstPage } from "../test/readTheFirstPage";
import { withoutSignal } from "../test/withoutSignal";

function renderScreen() {
  return renderWithActor(<AddUnit />);
}

const CONFIGS = [{ id: "c1", code: "HORSE_6X4", name: "Horse 6x4", version: 1, axleCount: 3 }];

const down = refuse(500, "internal", "down");

describe("adding a unit", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("creates the unit and confirms it by fleet number", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(200, CONFIGS))
      .mockResolvedValueOnce(respond(201, { id: "v1", fleetNumber: "H99", registration: null }));

    renderScreen();
    await screen.findByRole("option", { name: /Horse 6x4/ });
    await userEvent.type(screen.getByLabelText(/fleet number/i), "H99");
    await userEvent.selectOptions(screen.getByLabelText(/unit kind/i), "HORSE");
    await userEvent.click(screen.getByRole("button", { name: /add unit/i }));

    expect(await screen.findByRole("status")).toHaveTextContent(/H99/);
  });

  it("is on Units at once, although Units was read just before, and is counted on the first page", async () => {
    const units = [{ id: "v1", fleetNumber: "H98", registration: null, unitKind: "HORSE" }];
    const server = fakeServer({
      "GET /api/axle-configurations": ok(CONFIGS),
      "GET /api/vehicles": ok(units),
      "POST /api/vehicles": ok({ id: "v2", fleetNumber: "H99", registration: null }),
    });
    const client = testQueryClient();
    const show = (screenOf: ReactElement) =>
      renderWithActor(screenOf, { capabilities: ["ViewFleet"], withRouter: true, client });
    const list = <Load of={theUnits()}>{(read) => read.map((u) => u.fleetNumber).join(", ")}</Load>;

    const before = show(list);
    await screen.findByText("H98");
    before.unmount();

    const form = show(<AddUnit />);
    await userEvent.type(await screen.findByLabelText(/fleet number/i), "H99");
    await userEvent.selectOptions(screen.getByLabelText(/unit kind/i), "HORSE");
    server.now("GET /api/vehicles", ok([...units, { ...units[0], id: "v2", fleetNumber: "H99" }]));
    const { stillFresh } = readTheFirstPage(client);
    await userEvent.click(screen.getByRole("button", { name: /add unit/i }));
    await screen.findByRole("status");
    expect(stillFresh()).toEqual([]);
    form.unmount();

    show(list);
    expect(await screen.findByText("H98, H99")).toBeInTheDocument();
  });

  it("says so at once without signal, and adds nothing when the signal returns", async () => {
    vi.mocked(fetch).mockImplementation((_, init) =>
      init?.method === "POST"
        ? Promise.reject(new TypeError("Failed to fetch"))
        : Promise.resolve(respond(200, CONFIGS)),
    );

    renderScreen();
    await screen.findByRole("option", { name: /Horse 6x4/ });
    await userEvent.type(screen.getByLabelText(/fleet number/i), "H99");
    await userEvent.selectOptions(screen.getByLabelText(/unit kind/i), "HORSE");
    await withoutSignal(async () => {
      await userEvent.click(screen.getByRole("button", { name: /add unit/i }));
      expect(await screen.findByRole("alert")).toHaveTextContent(/the unit could not be added/i);
    });

    await userEvent.type(screen.getByLabelText(/fleet number/i), "9");
    expect(screen.getByRole("button", { name: /add unit/i })).toBeEnabled();
    const sent = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST");
    expect(sent).toHaveLength(1);
  });

  it("says which conflict happened when the fleet number is taken", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(200, CONFIGS))
      .mockResolvedValueOnce(
        respond(409, {
          code: "fleet_number_taken",
          message: "a unit with that fleet number already exists",
        }),
      );

    renderScreen();
    await screen.findByRole("option", { name: /Horse 6x4/ });
    await userEvent.type(screen.getByLabelText(/fleet number/i), "H1");
    await userEvent.selectOptions(screen.getByLabelText(/unit kind/i), "HORSE");
    await userEvent.click(screen.getByRole("button", { name: /add unit/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/fleet number/i);
  });

  it("shows a validation refusal's own message", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(200, CONFIGS))
      .mockResolvedValueOnce(
        respond(422, { code: "invalid_submission", message: "fleetNumber is too long" }),
      );

    renderScreen();
    await screen.findByRole("option", { name: /Horse 6x4/ });
    await userEvent.type(screen.getByLabelText(/fleet number/i), "H1");
    await userEvent.selectOptions(screen.getByLabelText(/unit kind/i), "HORSE");
    await userEvent.click(screen.getByRole("button", { name: /add unit/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/too long/i);
  });

  it("names the permission problem when the create itself is refused as forbidden", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(200, CONFIGS))
      .mockResolvedValueOnce(respond(403, { code: "forbidden", message: "no" }));

    renderScreen();
    await screen.findByRole("option", { name: /Horse 6x4/ });
    await userEvent.type(screen.getByLabelText(/fleet number/i), "H1");
    await userEvent.selectOptions(screen.getByLabelText(/unit kind/i), "HORSE");
    await userEvent.click(screen.getByRole("button", { name: /add unit/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/permission to add a unit/i);
  });

  it("falls back to a generic message for a create refusal with an unrecognised code", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(200, CONFIGS))
      .mockResolvedValueOnce(respond(500, { code: "boom", message: "unrecognised" }));

    renderScreen();
    await screen.findByRole("option", { name: /Horse 6x4/ });
    await userEvent.type(screen.getByLabelText(/fleet number/i), "H1");
    await userEvent.selectOptions(screen.getByLabelText(/unit kind/i), "HORSE");
    await userEvent.click(screen.getByRole("button", { name: /add unit/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).not.toHaveTextContent(/unrecognised/i);
    expect(alert).toHaveTextContent(/could not be added/i);
  });

  it("says that the axle layouts did not load, and draws the form on Try again", async () => {
    const server = fakeServer({ "GET /api/axle-configurations": down });
    renderScreen();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We could not load the axle layouts.",
    );
    expect(screen.queryByRole("button", { name: /add unit/i })).toBeNull();
    server.now("GET /api/axle-configurations", ok(CONFIGS));
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("option", { name: /Horse 6x4/ })).toBeInTheDocument();
  });

  it("offers no form until there is an axle layout", async () => {
    const server = fakeServer({ "GET /api/axle-configurations": ok([]) });
    const client = testQueryClient();
    renderWithActor(<AddUnit />, { client });
    expect(await screen.findByRole("heading", { name: "No axle layouts yet" })).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();

    server.now("GET /api/axle-configurations", ok(CONFIGS));
    await act(() => client.refetchQueries());
    expect(await screen.findByLabelText(/axle configuration/i)).toHaveValue("c1");
  });

  const TWO = [...CONFIGS, { ...CONFIGS[0], id: "c2", code: "HORSE_4X2", name: "Horse 4x2" }];

  it("keeps a half filled form through a refresh that fails", async () => {
    const server = fakeServer({ "GET /api/axle-configurations": ok(TWO) });
    const client = testQueryClient();
    renderWithActor(<AddUnit />, { client });
    await userEvent.selectOptions(await screen.findByLabelText(/axle configuration/i), "c2");
    await userEvent.selectOptions(screen.getByLabelText(/unit kind/i), "HORSE");
    const number = screen.getByLabelText(/fleet number/i);
    await userEvent.type(number, "H9");

    server.now("GET /api/axle-configurations", down);
    await act(() => client.refetchQueries());
    expect(await screen.findByText("We could not check the axle layouts.")).toBeInTheDocument();
    expect(number).toHaveValue("H9");
    expect(number).toHaveFocus();
    expect(screen.getByLabelText(/unit kind/i)).toHaveValue("HORSE");
    expect(screen.getByLabelText(/axle configuration/i)).toHaveValue("c2");
  });

  it.each([
    { how: "chosen", picked: "c2", left: CONFIGS, shown: "Horse 4x2 (HORSE_4X2 v1)" },
    { how: "filled in by itself", picked: null, left: [TWO[1]], shown: "Horse 6x4 (HORSE_6X4 v1)" },
    { how: "chosen, with none left", picked: "c2", left: [], shown: "Horse 4x2 (HORSE_4X2 v1)" },
  ])(
    "keeps a layout, $how, when it closes, and never adds the unit on another",
    async ({ picked, left, shown }) => {
      const refused = "Horse is not an active axle layout";
      const server = fakeServer({
        "GET /api/axle-configurations": ok(TWO),
        "POST /api/vehicles": refuse(422, "invalid_submission", refused),
      });
      const client = testQueryClient();
      renderWithActor(<AddUnit />, { client });
      const layout = await screen.findByLabelText(/axle configuration/i);
      expect(layout).toHaveValue("c1");
      if (picked !== null) await userEvent.selectOptions(layout, picked);
      await userEvent.type(screen.getByLabelText(/fleet number/i), "H99");
      await userEvent.selectOptions(screen.getByLabelText(/unit kind/i), "HORSE");
      server.now("GET /api/axle-configurations", ok(left));
      await act(() => client.refetchQueries());
      await waitFor(() => expect(layout).toHaveDisplayValue(`${shown} (no longer listed)`));
      await userEvent.click(screen.getByRole("button", { name: /add unit/i }));
      expect(await screen.findByText(refused)).toBeVisible();
      expect(server.sent("POST /api/vehicles")).toEqual([
        { fleetNumber: "H99", configurationId: picked ?? "c1", unitKind: "HORSE" },
      ]);
    },
  );

  it("reports a refused library rather than rendering an empty picker", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(403, { code: "forbidden", message: "no" }));
    renderScreen();
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
  });
});
