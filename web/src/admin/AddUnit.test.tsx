import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { ReactElement } from "react";

import { AddUnit } from "./AddUnit";
import type { Depot } from "../api/units";
import type { Me } from "../auth/me";
import { Load } from "../office/Load";
import { theUnits } from "../office/reads";
import { type Answer, dropped, fakeServer, held, ok, refuse } from "../test/fakeServer";
import { renderWithActor, testQueryClient } from "../test/fixtures";
import { readTheFirstPage } from "../test/readTheFirstPage";
import { withoutSignal } from "../test/withoutSignal";

const LAYOUTS = "GET /api/axle-configurations";
const DEPOTS = "GET /api/depots";
const UNITS = "GET /api/vehicles";
const ADD = "POST /api/vehicles";

const CONFIGS = [{ id: "c1", code: "HORSE_6X4", name: "Horse 6x4", version: 1, axleCount: 3 }];
const YARDS: Depot[] = [
  { id: "d1", name: "East yard", type: "DEPOT" },
  { id: "d2", name: "North store", type: "STORE" },
  { id: "d3", name: "Retreader", type: "RETREADER" },
  { id: "d4", name: "West yard", type: "DEPOT" },
];

const down = refuse(500, "internal", "down");
const added = ok({ id: "v1", fleetNumber: "H99", registration: null });
const wasAdded = (fleetNumber: string) => screen.findByText(`${fleetNumber} was added.`);

function open(plan: Record<string, Answer | Answer[]> = {}, actor: Partial<Me> = {}) {
  const server = fakeServer({ [LAYOUTS]: ok(CONFIGS), [DEPOTS]: ok(YARDS), [ADD]: added, ...plan });
  const client = testQueryClient();
  renderWithActor(<AddUnit />, { client, actor });
  return { server, client };
}

const tiedTo = (...depots: string[]): Partial<Me> => ({
  role: "DEPOT_MANAGER",
  scope: "DEPOT",
  depots,
});

const homeDepot = () => screen.findByRole("combobox", { name: "Home depot" });
const offered = (box: HTMLElement) =>
  within(box)
    .getAllByRole("option")
    .map((option) => option.textContent);
const addButton = () => screen.getByRole("button", { name: /add unit/i });

async function fillIn(fleetNumber = "H99") {
  await userEvent.type(await screen.findByLabelText(/fleet number/i), fleetNumber);
  await userEvent.selectOptions(screen.getByLabelText(/unit kind/i), "HORSE");
}

async function fillInAndAdd(fleetNumber?: string) {
  await homeDepot();
  await fillIn(fleetNumber);
  await userEvent.click(addButton());
}

describe("adding a unit", () => {
  it("creates the unit and confirms it by fleet number", async () => {
    open();
    await fillInAndAdd();
    expect(await wasAdded("H99")).toBeVisible();
  });

  it("is on Units at once, although Units was read just before, and is counted on the first page", async () => {
    const units = [{ id: "v1", fleetNumber: "H98", registration: null, unitKind: "HORSE" }];
    const server = fakeServer({
      [LAYOUTS]: ok(CONFIGS),
      [DEPOTS]: ok(YARDS),
      [UNITS]: ok(units),
      [ADD]: added,
    });
    const client = testQueryClient();
    const show = (screenOf: ReactElement) =>
      renderWithActor(screenOf, { capabilities: ["ViewFleet"], withRouter: true, client });
    const list = <Load of={theUnits()}>{(read) => read.map((u) => u.fleetNumber).join(", ")}</Load>;

    const before = show(list);
    await screen.findByText("H98");
    before.unmount();

    const form = show(<AddUnit />);
    await homeDepot();
    await fillIn();
    server.now(UNITS, ok([...units, { ...units[0], id: "v2", fleetNumber: "H99" }]));
    const { stillFresh } = readTheFirstPage(client);
    await userEvent.click(addButton());
    await wasAdded("H99");
    expect(stillFresh()).toEqual([]);
    form.unmount();

    show(list);
    expect(await screen.findByText("H98, H99")).toBeInTheDocument();
  });

  it("says so at once without signal, and adds nothing when the signal returns", async () => {
    const { server } = open({ [ADD]: dropped });
    await homeDepot();
    await fillIn();
    await withoutSignal(async () => {
      await userEvent.click(addButton());
      expect(await screen.findByRole("alert")).toHaveTextContent(/the unit could not be added/i);
    });

    await userEvent.type(screen.getByLabelText(/fleet number/i), "9");
    expect(addButton()).toBeEnabled();
    expect(server.sent(ADD)).toHaveLength(1);
  });

  it.each([
    {
      name: "says which conflict happened when the fleet number is taken",
      answer: refuse(409, "fleet_number_taken", "a unit with that fleet number already exists"),
      says: "a unit with that fleet number already exists",
    },
    {
      name: "shows a validation refusal's own message",
      answer: refuse(422, "invalid_submission", "fleetNumber is too long"),
      says: "fleetNumber is too long",
    },
    {
      name: "names the permission problem when the create itself is refused as forbidden",
      answer: refuse(403, "forbidden", "no"),
      says: "You do not have permission to add a unit.",
    },
    {
      name: "falls back to a generic message for a create refusal with an unrecognised code",
      answer: refuse(500, "boom", "unrecognised"),
      says: "The unit could not be added. Try again, or call support if it keeps happening.",
    },
  ])("$name", async ({ answer, says }) => {
    open({ [ADD]: answer });
    await fillInAndAdd();
    expect(await screen.findByRole("alert")).toHaveTextContent(says);
  });

  it("says that the axle layouts did not load, and draws the form on Try again", async () => {
    const { server } = open({ [LAYOUTS]: down });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We could not load the axle layouts.",
    );
    expect(screen.queryByRole("button", { name: /add unit/i })).toBeNull();
    server.now(LAYOUTS, ok(CONFIGS));
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("option", { name: /Horse 6x4/ })).toBeInTheDocument();
    await homeDepot();
  });

  it("offers no form until there is an axle layout", async () => {
    const { server, client } = open({ [LAYOUTS]: ok([]) });
    expect(await screen.findByRole("heading", { name: "No axle layouts yet" })).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();

    server.now(LAYOUTS, ok(CONFIGS));
    await act(() => client.refetchQueries());
    expect(await screen.findByLabelText(/axle configuration/i)).toHaveValue("c1");
  });

  const TWO = [...CONFIGS, { ...CONFIGS[0], id: "c2", code: "HORSE_4X2", name: "Horse 4x2" }];

  it("keeps a half filled form through a refresh that fails", async () => {
    const { server, client } = open({ [LAYOUTS]: ok(TWO) });
    await userEvent.selectOptions(await homeDepot(), "d4");
    await userEvent.selectOptions(screen.getByLabelText(/axle configuration/i), "c2");
    await userEvent.selectOptions(screen.getByLabelText(/unit kind/i), "HORSE");
    const number = screen.getByLabelText(/fleet number/i);
    await userEvent.type(number, "H9");

    server.now(LAYOUTS, down);
    server.now(DEPOTS, down);
    await act(() => client.refetchQueries());
    expect(
      await screen.findByText("We could not check the axle layouts and the depots."),
    ).toBeInTheDocument();
    expect(number).toHaveValue("H9");
    expect(number).toHaveFocus();
    expect(screen.getByLabelText(/unit kind/i)).toHaveValue("HORSE");
    expect(screen.getByLabelText(/axle configuration/i)).toHaveValue("c2");
    expect(await homeDepot()).toHaveValue("d4");
  });

  it.each([
    { how: "chosen", picked: "c2", left: CONFIGS, shown: "Horse 4x2 (HORSE_4X2 v1)" },
    { how: "filled in by itself", picked: null, left: [TWO[1]], shown: "Horse 6x4 (HORSE_6X4 v1)" },
    { how: "chosen, with none left", picked: "c2", left: [], shown: "Horse 4x2 (HORSE_4X2 v1)" },
  ])(
    "keeps a layout, $how, when it closes, and never adds the unit on another",
    async ({ picked, left, shown }) => {
      const refused = "Horse is not an active axle layout";
      const { server, client } = open({
        [LAYOUTS]: ok(TWO),
        [ADD]: refuse(422, "invalid_submission", refused),
      });
      const layout = await screen.findByLabelText(/axle configuration/i);
      expect(layout).toHaveValue("c1");
      if (picked !== null) await userEvent.selectOptions(layout, picked);
      await homeDepot();
      await fillIn();
      server.now(LAYOUTS, ok(left));
      await act(() => client.refetchQueries());
      await waitFor(() => expect(layout).toHaveDisplayValue(`${shown} (no longer listed)`));
      await userEvent.click(addButton());
      expect(await screen.findByText(refused)).toBeVisible();
      expect(server.sent(ADD)).toEqual([
        { fleetNumber: "H99", configurationId: picked ?? "c1", unitKind: "HORSE" },
      ]);
    },
  );

  it("reports a refused library rather than rendering an empty picker", async () => {
    open({ [LAYOUTS]: refuse(403, "forbidden", "no") });
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
  });
});

describe("where the answer to an add is said", () => {
  const taken = refuse(409, "fleet_number_taken", "a unit with that fleet number already exists");
  const number = () => screen.getByLabelText(/fleet number/i);

  function watchScrolls() {
    const shown = vi.spyOn(Element.prototype, "scrollIntoView");
    onTestFinished(() => shown.mockRestore());
    const last = () => (shown.mock.contexts.at(-1) as Element | undefined)?.textContent;
    return { shown, last };
  }

  it("comes into the window for somebody who waits, after a click and after Enter, each time", async () => {
    const { shown, last } = watchScrolls();
    open({ [ADD]: [taken, taken, added, added] });
    await fillInAndAdd();
    await waitFor(() => expect(last()).toContain("already exists"));
    await userEvent.type(number(), "{Enter}");
    await waitFor(() => expect(shown).toHaveBeenCalledTimes(2));
    await userEvent.click(addButton());
    await waitFor(() => expect(last()).toContain("H99 was added."));
    await userEvent.type(number(), "H99{Enter}");
    await waitFor(() => expect(shown).toHaveBeenCalledTimes(4));
    expect(last()).toContain("H99 was added.");
  });

  it.each([
    { where: "in the box of the Enter", next: () => number() },
    { where: "in another box", next: () => screen.getByLabelText(/registration/i) },
  ])("moves nothing under somebody who types on $where", async ({ next }) => {
    const { shown } = watchScrolls();
    const reply = held();
    open({ [ADD]: reply.answer });
    await homeDepot();
    await fillIn();
    await userEvent.type(number(), "{Enter}");
    await userEvent.type(next(), "7");
    reply.settle(taken);
    expect(await screen.findByRole("alert")).toHaveTextContent("already exists");
    expect(shown).not.toHaveBeenCalled();
  });

  it("is written into a line that stood there before", async () => {
    open();
    await homeDepot();
    const lines = screen.getAllByRole("status");
    await fillInAndAdd();
    expect(lines).toContain(await wasAdded("H99"));
  });

  it("keeps the focus on the button while it adds, and a second press adds nothing", async () => {
    const reply = held();
    const { server } = open({ [ADD]: reply.answer });
    await homeDepot();
    const button = addButton();
    await fillInAndAdd();
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute("aria-busy", "true");
    await userEvent.click(button);
    await userEvent.type(number(), "{Enter}{Enter}");
    reply.settle(added);
    await wasAdded("H99");
    expect(server.sent(ADD)).toHaveLength(1);
  });
});

describe("the home depot of a new unit", () => {
  const sentDepot = { fleetNumber: "H99", configurationId: "c1", unitKind: "HORSE" };

  it("may be left out by somebody who sees the whole fleet", async () => {
    const { server } = open();
    const box = await homeDepot();
    expect(offered(box)).toEqual(["None", "East yard", "North store", "West yard"]);
    expect(box).toHaveDisplayValue("None");
    await fillInAndAdd();
    await wasAdded("H99");
    expect(server.sent(ADD)).toEqual([sentDepot]);
  });

  it("FR-AUT-008 is one of the depot manager's own, and is asked for", async () => {
    const { server } = open({}, tiedTo("d1", "d3", "d4"));
    const box = await homeDepot();
    expect(offered(box)).toEqual(["Choose…", "East yard", "West yard"]);
    await fillInAndAdd();
    expect(box).toBeInvalid();
    expect(server.sent(ADD)).toEqual([]);

    await userEvent.selectOptions(box, "West yard");
    await userEvent.click(addButton());
    await wasAdded("H99");
    expect(server.sent(ADD)).toEqual([{ ...sentDepot, homeDepotId: "d4" }]);
  });

  it("is filled in for a depot manager who has only one", async () => {
    const { server } = open({}, tiedTo("d4"));
    expect(await homeDepot()).toHaveDisplayValue("West yard");
    await fillInAndAdd();
    await wasAdded("H99");
    expect(server.sent(ADD)).toEqual([{ ...sentDepot, homeDepotId: "d4" }]);
  });

  it("stays for the next unit", async () => {
    const { server } = open({
      [ADD]: [added, ok({ id: "v2", fleetNumber: "H100", registration: null })],
    });
    await userEvent.selectOptions(await homeDepot(), "North store");
    await fillInAndAdd();
    await wasAdded("H99");
    expect(screen.getByLabelText(/fleet number/i)).toHaveValue("");
    expect(await homeDepot()).toHaveDisplayValue("North store");
    await fillInAndAdd("H100");
    await wasAdded("H100");
    expect(server.sent(ADD)).toEqual([
      { ...sentDepot, homeDepotId: "d2" },
      { ...sentDepot, fleetNumber: "H100", homeDepotId: "d2" },
    ]);
  });

  it("stays when that depot closes, and the unit never goes to another", async () => {
    const refused = "West yard is not an active depot or store";
    const { server, client } = open(
      { [ADD]: refuse(422, "invalid_submission", refused) },
      tiedTo("d1", "d4"),
    );
    const box = await homeDepot();
    await userEvent.selectOptions(box, "East yard");
    server.now(DEPOTS, ok([YARDS[3]]));
    await act(() => client.refetchQueries());
    await waitFor(() => expect(box).toHaveDisplayValue("East yard (no longer listed)"));
    await fillInAndAdd();
    expect(await screen.findByText(refused)).toBeVisible();
    expect(server.sent(ADD)).toEqual([{ ...sentDepot, homeDepotId: "d1" }]);
  });

  it.each([
    { who: "a controller", actor: {}, shown: "None" },
    { who: "a depot manager", actor: tiedTo("d1", "d4"), shown: "Choose…" },
  ])("holds the press of $who until the depots are there", async ({ actor, shown }) => {
    const slow = held();
    const { server } = open({ [DEPOTS]: slow.answer }, actor);
    await fillIn();
    expect(screen.getByText("Loading the depots…")).toBeVisible();
    expect(addButton()).toBeDisabled();

    slow.settle(down);
    expect(await screen.findByText("We could not load the depots.")).toBeVisible();
    expect(screen.queryByRole("combobox", { name: "Home depot" })).toBeNull();
    expect(addButton()).toBeDisabled();

    server.now(DEPOTS, ok(YARDS));
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await homeDepot()).toHaveDisplayValue(shown);
    expect(addButton()).toBeEnabled();
    expect(screen.getByLabelText(/fleet number/i)).toHaveValue("H99");
  });

  it.each([
    { why: "none is given to them", depots: [] },
    { why: "theirs are closed or only retread", depots: ["d3", "d9"] },
  ])("says so to a depot manager when $why, in place of the form", async ({ depots }) => {
    open({}, tiedTo(...depots));
    expect(await screen.findByRole("heading", { name: "You have no depot yet" })).toBeVisible();
    expect(
      screen.getByText("Ask an organisation administrator for one. Units are added to a depot."),
    ).toBeVisible();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
