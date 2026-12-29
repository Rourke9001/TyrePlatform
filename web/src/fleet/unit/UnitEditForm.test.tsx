import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { UnitEditForm } from "./UnitEditForm";
import { ActorContext } from "../../auth/actorContext";
import { depotsKey, operatingGroupsKey, unitKey } from "./queryKeys";
import { getDevTenantId } from "../../api/devTenant";
import type { OperatingGroup, Unit } from "../../api/units";
import { PageReads } from "../../office/PageReads";
import { theRigs } from "../../office/reads";
import {
  type Answer,
  dropped,
  type FakeServer,
  fakeServer,
  held,
  ok,
  refuse,
} from "../../test/fakeServer";
import { renderWithActor, signedInAs, testQueryClient, unit } from "../../test/fixtures";
import { readTheFirstPage } from "../../test/readTheFirstPage";
import { keptWhole } from "../../test/keptWhole";
import { RigList } from "../rigs/RigList";

const DEPOTS = [
  { id: "d1", name: "Alrode", type: "DEPOT" },
  { id: "d2", name: "Isando", type: "STORE" },
];

const READ_DEPOTS = "GET /api/depots";
const READ_GROUPS = "GET /api/operating-groups";
const SAVE = "PATCH /api/vehicles/u9";

function serve(groups: OperatingGroup[] = []): FakeServer {
  return fakeServer({
    [READ_DEPOTS]: ok(DEPOTS),
    [READ_GROUPS]: ok(groups),
    [SAVE]: ok(unit()),
  });
}

function formOf(overrides: Partial<Unit>, client: QueryClient, readAt = 1) {
  const u = unit({
    id: "u9",
    fleetNumber: "HORSE-1",
    registration: "SBX001GP",
    description: "Long haul",
    homeDepotId: "d1",
    ...overrides,
  });
  return (
    <ActorContext.Provider value={signedInAs({ capabilities: ["ManageAssets"] })}>
      <QueryClientProvider client={client}>
        <PageReads>
          <UnitEditForm unit={u} readAt={readAt} />
        </PageReads>
      </QueryClientProvider>
    </ActorContext.Provider>
  );
}

function renderForm(overrides: Partial<Unit> = {}, client: QueryClient = testQueryClient()) {
  return render(formOf(overrides, client));
}

describe("editing a unit's description", () => {
  let server: FakeServer;
  beforeEach(() => {
    server = serve();
  });

  it("shows the axle layout as text and never as a field", async () => {
    renderForm({ configurationName: "6x4 horse" });
    await screen.findByRole("textbox", { name: "Fleet number" });

    expect(screen.getByText("6x4 horse")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: /axle layout/i })).toBeNull();
    expect(screen.queryByRole("combobox", { name: /axle layout/i })).toBeNull();
  });

  it("names what is locked once the unit has history, and why, and not before", async () => {
    const note =
      "The axle layout and the unit kind are locked: this unit has fitments or inspections. Every field below can still change.";
    const { unmount } = renderForm({ hasHistory: true });
    expect(await screen.findByText(note)).toBeTruthy();
    unmount();

    renderForm({ hasHistory: false });
    await screen.findByRole("textbox", { name: "Fleet number" });
    expect(screen.queryByText(note)).toBeNull();
  });

  it("sends only the field that changed", async () => {
    const user = userEvent.setup();
    renderForm();
    const registration = await screen.findByRole("textbox", { name: "Registration" });

    await user.clear(registration);
    await user.type(registration, "SBX999GP");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await screen.findByText("The unit was saved.");
    expect(server.sent(SAVE)).toEqual([
      { registration: "SBX999GP", seen: { registration: "SBX001GP" } },
    ]);
  });

  it.each([
    { what: "nothing", typed: "" },
    { what: "only spaces", typed: "   " },
  ])("refuses a fleet number of $what at its field, and sends nothing", async ({ typed }) => {
    const user = userEvent.setup();
    renderForm();
    const fleetNumber = await screen.findByRole("textbox", { name: "Fleet number" });
    const registration = screen.getByRole("textbox", { name: "Registration" });

    await user.clear(fleetNumber);
    if (typed !== "") await user.type(fleetNumber, typed);
    await user.clear(registration);
    await user.type(registration, "SBX999GP");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(fleetNumber).toHaveFocus());
    expect(fleetNumber).toHaveAccessibleDescription("Enter the fleet number.");
    expect(fleetNumber).toBeInvalid();
    expect(screen.getByRole("alert")).toHaveTextContent("Enter the fleet number.");
    expect(server.sent(SAVE)).toEqual([]);

    await user.clear(fleetNumber);
    await user.type(fleetNumber, "HORSE-2");
    expect(fleetNumber).toBeValid();
    expect(screen.queryByText("Enter the fleet number.")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("The unit was saved.")).toBeInTheDocument();
    expect(server.sent(SAVE)).toEqual([
      {
        fleetNumber: "HORSE-2",
        registration: "SBX999GP",
        seen: { fleetNumber: "HORSE-1", registration: "SBX001GP" },
      },
    ]);
  });

  it("a new fleet number stands on Rigs too, also when Rigs was read a moment ago", async () => {
    const READ_RIGS = "GET /api/combinations";
    const rigOf = (fleetNumber: string) => [
      {
        id: "r1",
        motiveVehicleId: "u9",
        motiveFleetNumber: fleetNumber,
        effectiveFrom: "2026-08-01T06:00:00Z",
        effectiveTo: null,
        members: [
          { vehicleId: "u9", fleetNumber, sequence: 1, descriptor: null, unitKind: "HORSE" },
        ],
      },
    ];
    server.now(READ_RIGS, ok(rigOf("HORSE-1")));
    const client = testQueryClient();
    await client.query(theRigs());
    const user = userEvent.setup();
    const { unmount } = renderForm({}, client);
    const fleetNumber = await screen.findByRole("textbox", { name: "Fleet number" });
    await user.clear(fleetNumber);
    await user.type(fleetNumber, "HORSE-2");
    server.now(READ_RIGS, ok(rigOf("HORSE-2")));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("The unit was saved.");
    unmount();

    renderWithActor(<RigList />, { client, withRouter: true });
    expect(await screen.findByRole("link", { name: "HORSE-2" })).toBeInTheDocument();
  });

  it("a save marks what the first page reads as out of date, so that it asks for the new number", async () => {
    const client = testQueryClient();
    const { stillFresh } = readTheFirstPage(client);
    const user = userEvent.setup();
    renderForm({}, client);
    const fleetNumber = await screen.findByRole("textbox", { name: "Fleet number" });
    await user.clear(fleetNumber);
    await user.type(fleetNumber, "HORSE-2");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("The unit was saved.");
    expect(stillFresh()).toEqual([]);
  });

  it("drops the standing confirmation when the next save sends nothing", async () => {
    const user = userEvent.setup();
    renderForm();
    const registration = await screen.findByRole("textbox", { name: "Registration" });

    await user.clear(registration);
    await user.type(registration, "SBX999GP");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("The unit was saved.");

    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(screen.getByRole("alert").textContent).toContain("Nothing has changed");
    expect(screen.queryByText("The unit was saved.")).toBeNull();
  });

  it("sends a field edited back to what it held before the last save", async () => {
    const user = userEvent.setup();
    server.now(SAVE, ok(unit({ description: "Short haul" })));
    renderForm();
    const description = await screen.findByRole("textbox", { name: "Description" });

    await user.clear(description);
    await user.type(description, "Short haul");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("The unit was saved.");

    await user.clear(description);
    await user.type(description, "Long haul");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(server.sent(SAVE)).toEqual([
        { description: "Short haul", seen: { description: "Long haul" } },
        { description: "Long haul", seen: { description: "Short haul" } },
      ]),
    );
  });

  it("sends an empty string to clear the home depot, which is how the API clears an id", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.selectOptions(await screen.findByRole("combobox", { name: "Home depot" }), "");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await screen.findByText("The unit was saved.");
    expect(server.sent(SAVE)).toEqual([{ homeDepotId: "", seen: { homeDepotId: "d1" } }]);
  });

  it("splits tags on commas, and sends the list with the one it was typed over", async () => {
    const user = userEvent.setup();
    renderForm({ tags: ["Reefer"] });
    const tags = await screen.findByRole("textbox", { name: "Tags" });

    await user.clear(tags);
    await user.type(tags, "Reefer, Long haul ");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await screen.findByText("The unit was saved.");
    expect(server.sent(SAVE)).toEqual([
      { tags: ["Reefer", "Long haul"], seen: { tags: ["Reefer"] } },
    ]);
  });

  it("never sends a field it was not edited in, even after the read moved on", async () => {
    const user = userEvent.setup();
    const client = testQueryClient();
    const tree = (u: Unit, readAt: number) => (
      <ActorContext.Provider value={signedInAs({ capabilities: ["ManageAssets"] })}>
        <QueryClientProvider client={client}>
          <PageReads>
            <UnitEditForm unit={u} readAt={readAt} />
          </PageReads>
        </QueryClientProvider>
      </ActorContext.Provider>
    );
    const loaded = unit({ id: "u9", registration: "SBX001GP", description: "Long haul" });
    const { rerender } = render(tree(loaded, 1));
    await screen.findByRole("textbox", { name: "Fleet number" });

    rerender(tree({ ...loaded, registration: "SBX999GP" }, 2));

    const description = screen.getByRole("textbox", { name: "Description" });
    await user.clear(description);
    await user.type(description, "Short haul");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await screen.findByText("The unit was saved.");
    expect(server.sent(SAVE)).toEqual([
      { description: "Short haul", seen: { description: "Long haul" } },
    ]);
  });

  it("says that the depots are loading, and offers Try again when they failed", async () => {
    server.now(READ_DEPOTS, held().answer);
    const { unmount } = renderForm();
    expect(await screen.findByText("Loading the depots…")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Home depot" })).toBeNull();
    unmount();

    server.now(READ_DEPOTS, refuse(500, "internal", "boom"));
    renderForm();
    expect(await screen.findByText("We could not load the depots.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Home depot" })).toBeNull();
  });

  it("says so rather than sending an empty edit when nothing changed", async () => {
    const user = userEvent.setup();
    renderForm();
    await screen.findByRole("textbox", { name: "Fleet number" });
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(server.sent(SAVE)).toEqual([]);
    expect(screen.getByRole("alert").textContent).toContain("Nothing has changed");
  });
});

describe("a truck that is read again under the form", () => {
  const LOADED = unit({
    id: "u9",
    registration: "SBX001GP",
    description: "Long haul",
    tags: ["night"],
  });
  const NEWER = { ...LOADED, registration: "SBX777GP", tags: ["night", "hazchem"] };

  function renderOver(server: Record<string, Answer | Answer[]> = {}) {
    const client = testQueryClient();
    const sent = fakeServer({
      [READ_DEPOTS]: ok(DEPOTS),
      [READ_GROUPS]: ok([]),
      [SAVE]: ok(NEWER),
      ...server,
    });
    const tree = (u: Unit, readAt: number) => (
      <ActorContext.Provider value={signedInAs({ capabilities: ["ManageAssets"] })}>
        <QueryClientProvider client={client}>
          <PageReads>
            <UnitEditForm unit={u} readAt={readAt} />
          </PageReads>
        </QueryClientProvider>
      </ActorContext.Provider>
    );
    const { rerender } = render(tree(LOADED, 1));
    return {
      server: sent,
      user: userEvent.setup(),
      box: (name: string) => screen.getByRole("textbox", { name }),
      save: () => userEvent.click(screen.getByRole("button", { name: "Save changes" })),
      readAgain: (u: Unit, readAt = 2) => rerender(tree(u, readAt)),
    };
  }

  it.each([
    { when: "before", tags: ["night", "long haul"], seen: { tags: ["night"] } },
    {
      when: "after",
      tags: ["night", "hazchem", "long haul"],
      seen: { tags: ["night", "hazchem"] },
    },
  ])(
    "says which tags the box held when one was typed $when that read, and sends no other field",
    async ({ when, tags, seen }) => {
      const { server, user, box, save, readAgain } = renderOver();
      const typed = () => user.type(box("Tags"), ", long haul");
      if (when === "before") await typed();
      readAgain(NEWER);
      expect(box("Registration")).toHaveValue("SBX777GP");
      if (when === "after") await typed();

      await save();
      await screen.findByText("The unit was saved.");
      expect(server.sent(SAVE)).toEqual([{ tags, seen }]);
    },
  );

  it("leaves a tag that it never showed for the server to keep", async () => {
    const { server, user, box, save, readAgain } = renderOver();
    await user.clear(box("Tags"));
    await user.type(box("Tags"), "reefer");
    readAgain(NEWER);
    await save();
    await screen.findByText("The unit was saved.");
    expect(server.sent(SAVE)).toEqual([{ tags: ["reefer"], seen: { tags: ["night"] } }]);
  });

  it("a box typed in and put back follows the newest read, and is not sent", async () => {
    const { server, user, box, save, readAgain } = renderOver();
    await user.type(box("Registration"), "X{Backspace}");
    readAgain(NEWER);
    expect(box("Registration")).toHaveValue("SBX777GP");
    await user.type(box("Registration"), "X{Backspace}");
    await user.type(box("Description"), " east");
    await save();
    await screen.findByText("The unit was saved.");
    expect(server.sent(SAVE)).toEqual([
      { description: "Long haul east", seen: { description: "Long haul" } },
    ]);
  });

  it("words typed while a save runs stay, in another box and in the same one", async () => {
    const reply = held();
    const { server, user, box, save, readAgain } = renderOver({
      [SAVE]: [reply.answer, ok(NEWER)],
    });
    await user.type(box("Description"), " east");
    await user.type(box("Body type"), "Flat deck");
    await save();
    await user.type(box("Description"), " coast");
    await user.type(box("Unit descriptor"), "Long");
    const answer = { ...LOADED, description: "Long haul east", bodyType: "Flat deck" };
    reply.settle(ok(answer));
    await screen.findByText("The unit was saved.");
    expect(box("Description")).toHaveValue("Long haul east coast");
    expect(box("Unit descriptor")).toHaveValue("Long");
    expect(box("Body type")).toHaveValue("Flat deck");

    readAgain({ ...answer, bodyType: "Curtain side" });
    expect(box("Body type")).toHaveValue("Curtain side");
    await save();
    await waitFor(() =>
      expect(server.sent(SAVE)[1]).toEqual({
        description: "Long haul east coast",
        unitDescriptor: "Long",
        seen: { description: "Long haul east", unitDescriptor: "" },
      }),
    );
  });

  it("a box put back while its save runs is sent back by the next save", async () => {
    const reply = held();
    const { server, user, box, save } = renderOver({ [SAVE]: [reply.answer, ok(LOADED)] });
    await user.type(box("Description"), "s");
    await save();
    await user.type(box("Description"), "{Backspace}");
    reply.settle(ok({ ...LOADED, description: "Long hauls" }));
    await screen.findByText("The unit was saved.");
    expect(box("Description")).toHaveValue("Long haul");
    await save();
    await waitFor(() =>
      expect(server.sent(SAVE)[1]).toEqual({
        description: "Long haul",
        seen: { description: "Long hauls" },
      }),
    );
  });

  it("a tag typed while a save runs is sent over the tags of that save", async () => {
    const reply = held();
    const { server, user, box, save } = renderOver({ [SAVE]: [reply.answer, ok(LOADED)] });
    await user.type(box("Tags"), ", long haul");
    await save();
    await user.type(box("Tags"), ", reefer");
    reply.settle(ok({ ...LOADED, tags: ["night", "hazchem", "long haul"] }));
    await screen.findByText("The unit was saved.");
    await save();
    await waitFor(() =>
      expect(server.sent(SAVE)[1]).toEqual({
        tags: ["night", "long haul", "reefer"],
        seen: { tags: ["night", "long haul"] },
      }),
    );
  });

  it("a save whose answer was lost is sent again, and never called nothing", async () => {
    const { server, user, box, save, readAgain } = renderOver({ [SAVE]: [dropped, ok(NEWER)] });
    await user.type(box("Description"), " east");
    await save();
    expect(await screen.findByRole("alert")).toHaveTextContent("The unit could not be saved.");
    readAgain({ ...LOADED, description: "Long haul east" });
    expect(box("Description")).toHaveValue("Long haul east");
    await save();
    await screen.findByText("The unit was saved.");
    const sent = { description: "Long haul east", seen: { description: "Long haul" } };
    expect(server.sent(SAVE)).toEqual([sent, sent]);
  });

  it("asks nothing about a box that a colleague emptied too", async () => {
    const { server, user, box, save, readAgain } = renderOver();
    await user.clear(box("Registration"));
    readAgain({ ...LOADED, registration: null });
    await save();
    await screen.findByText("The unit was saved.");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(server.sent(SAVE)).toEqual([{ registration: "", seen: { registration: "SBX001GP" } }]);
  });

  it("a yes sends what the question showed at the press, also when a read came after it", async () => {
    const { server, user, box, save, readAgain } = renderOver();
    await user.clear(box("Registration"));
    readAgain(NEWER);
    await save();
    const question = screen.getByRole("dialog");
    expect(question).toHaveTextContent("RegistrationSBX777GP");
    const before = question.outerHTML;
    readAgain({ ...NEWER, fleetNumber: "HORSE-9", registration: "SBX888GP" }, 3);
    expect(question.outerHTML).toBe(before);

    await user.click(within(question).getByRole("button", { name: "Go back" }));
    await save();
    const again = screen.getByRole("dialog", { name: "Remove details from HORSE-9?" });
    expect(again).toHaveTextContent("RegistrationSBX888GP");
    readAgain({ ...NEWER, registration: "SBX999GP" }, 4);
    await user.click(within(again).getByRole("button", { name: "Remove and save" }));
    await screen.findByText("The unit was saved.");
    expect(server.sent(SAVE)).toEqual([{ registration: "", seen: { registration: "SBX888GP" } }]);
  });
});

describe("a field that somebody else changed after typing began", () => {
  const LOADED = unit({
    id: "u9",
    registration: "SBX001GP",
    description: "Long haul",
    bodyType: "Tautliner",
    unitDescriptor: "Horse A",
    homeDepotId: "d1",
    homeDepotName: "Alrode",
    operatingGroupId: "g1",
    operatingGroupName: "Eastern",
  });
  const GROUPS = [
    { id: "g1", name: "Eastern" },
    { id: "g2", name: "Northern" },
  ];
  const overtaken = (changed: string[], now: Partial<Unit>) =>
    refuse(409, "unit_changed", "This unit was changed after you began, so nothing was saved.", {
      changed,
      unit: { ...LOADED, ...now },
    });
  const changedTo = (words: string) =>
    `This was changed to "${words}" after you began, so nothing was saved. Save again to replace it with yours.`;
  const EMPTIED =
    "This was emptied after you began, so nothing was saved. Save again to put yours in.";

  function open(answers: Answer | Answer[]) {
    const server = fakeServer({
      [READ_DEPOTS]: ok(DEPOTS),
      [READ_GROUPS]: ok(GROUPS),
      [SAVE]: answers,
    });
    const client = testQueryClient();
    renderForm(LOADED, client);
    return { server, client, user: userEvent.setup() };
  }
  const box = (name: string) => screen.getByRole("textbox", { name });
  const save = () => userEvent.click(screen.getByRole("button", { name: "Save changes" }));
  async function type(name: string, text: string) {
    await userEvent.clear(box(name));
    if (text !== "") await userEvent.type(box(name), text);
  }

  it("says what stands there now at the field, keeps the typed words, and replaces it on the next press", async () => {
    const { server, client } = open([
      overtaken(["description"], { description: "Brakes fail", registration: "SBX777GP" }),
      ok({ ...LOADED, description: "Long haul east", bodyType: "Flat deck" }),
    ]);
    client.setQueryData(unitKey("u9"), LOADED);
    await type("Description", "Long haul east");
    await type("Body type", "Flat deck");
    await save();

    await waitFor(() => expect(box("Description")).toHaveFocus());
    expect(box("Description")).toHaveAccessibleDescription(changedTo("Brakes fail"));
    expect(box("Description")).toHaveValue("Long haul east");
    expect(box("Body type")).toHaveValue("Flat deck");
    expect(box("Body type")).toBeValid();
    expect(box("Registration")).toHaveValue("SBX777GP");
    expect(screen.getByRole("alert")).toHaveTextContent(
      changedTo("Brakes fail").replace("This", "Description"),
    );
    expect(screen.queryByText("The unit was saved.")).toBeNull();
    expect(client.getQueryState(unitKey("u9"))?.isInvalidated).toBe(true);

    await save();
    await screen.findByText("The unit was saved.");
    expect(box("Description")).toBeValid();
    const typed = { description: "Long haul east", bodyType: "Flat deck" };
    expect(server.sent(SAVE)).toEqual([
      { ...typed, seen: { description: "Long haul", bodyType: "Tautliner" } },
      { ...typed, seen: { description: "Brakes fail", bodyType: "Tautliner" } },
    ]);
  });

  it.each([
    {
      name: "Registration",
      field: "registration",
      now: { registration: "SBX777GP" },
      said: changedTo("SBX777GP"),
    },
    { name: "Body type", field: "bodyType", now: { bodyType: null }, said: EMPTIED },
    {
      name: "Unit descriptor",
      field: "unitDescriptor",
      now: { unitDescriptor: "Horse B" },
      said: changedTo("Horse B"),
    },
    {
      name: "Fleet number",
      field: "fleetNumber",
      now: { fleetNumber: "HORSE-9" },
      said: changedTo("HORSE-9"),
    },
  ])("$name says what somebody made of it", async ({ name, field, now, said }) => {
    open(overtaken([field], now));
    await type(name, "Mine");
    await save();
    await waitFor(() => expect(box(name)).toHaveAccessibleDescription(said));
    expect(box(name)).toHaveValue("Mine");
  });

  it.each([
    {
      name: "Home depot",
      field: "homeDepotId",
      pick: "d2",
      now: { homeDepotId: "d3", homeDepotName: "Durban" },
      said: changedTo("Durban"),
    },
    {
      name: "Operating group",
      field: "operatingGroupId",
      pick: "g2",
      now: { operatingGroupId: null, operatingGroupName: null },
      said: changedTo("None"),
    },
  ])("$name says it by name, and keeps the choice", async ({ name, field, pick, now, said }) => {
    open(overtaken([field], now));
    const picker = await screen.findByRole("combobox", { name });
    await userEvent.selectOptions(picker, pick);
    await save();
    await waitFor(() => expect(picker).toHaveFocus());
    expect(picker).toHaveAccessibleDescription(said);
    expect(picker).toHaveValue(pick);
  });

  it("closes the question of Remove details, and asks again with what stands there now", async () => {
    const { server, user } = open([
      overtaken(["description"], { description: "Brakes fail" }),
      ok({ ...LOADED, description: null }),
    ]);
    await type("Description", "");
    await save();
    const yes = () => user.click(screen.getByRole("button", { name: "Remove and save" }));
    await yes();
    await waitFor(() => expect(box("Description")).toHaveFocus());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(box("Description")).toHaveAccessibleDescription(changedTo("Brakes fail"));

    await save();
    expect(screen.getByRole("dialog")).toHaveTextContent("DescriptionBrakes fail");
    await yes();
    await screen.findByText("The unit was saved.");
    expect(server.sent(SAVE)).toEqual([
      { description: "", seen: { description: "Long haul" } },
      { description: "", seen: { description: "Brakes fail" } },
    ]);
  });

  it("leaves the focus with somebody who types on, and keeps every word", async () => {
    const reply = held();
    const { user } = open(reply.answer);
    await type("Description", "Long haul east");
    await save();
    await user.click(box("Unit descriptor"));
    await user.keyboard("B");
    reply.settle(overtaken(["description"], { description: "Brakes fail" }));
    await waitFor(() => expect(box("Description")).toBeInvalid());
    expect(screen.getByRole("alert")).toHaveTextContent('Description was changed to "Brakes fail"');
    await user.keyboard("C");
    expect(box("Unit descriptor")).toHaveValue("Horse ABC");
    expect(box("Description")).toHaveValue("Long haul east");
  });

  it("a box that was put back while the save ran shows the newer words, and the page says why", async () => {
    const reply = held();
    const { user } = open(reply.answer);
    await user.type(box("Description"), "s");
    await save();
    await user.type(box("Description"), "{Backspace}");
    reply.settle(overtaken(["description"], { description: "Brakes fail" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This unit was changed after you began, so nothing was saved.",
    );
    expect(box("Description")).toHaveValue("Brakes fail");
    expect(box("Description")).toBeValid();
  });

  it("a save that then fails for another reason says that too", async () => {
    open([
      overtaken(["description"], { description: "Brakes fail" }),
      refuse(500, "internal", "boom"),
    ]);
    await type("Description", "Long haul east");
    await save();
    await waitFor(() => expect(box("Description")).toBeInvalid());
    await save();
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("The unit could not be saved."),
    );
    expect(screen.getByRole("button", { name: "Save changes" })).toHaveFocus();
  });
});

describe("a save that empties a box", () => {
  let server: FakeServer;
  beforeEach(() => {
    server = serve();
  });

  const box = (name: string) => screen.getByRole("textbox", { name });
  const saves = () => server.sent(SAVE).length;

  async function emptied(user: ReturnType<typeof userEvent.setup>, ...names: string[]) {
    await screen.findByRole("option", { name: "Alrode" });
    for (const name of names) await user.clear(box(name));
  }
  async function askedToRemove() {
    return screen.findByRole("dialog", { name: "Remove details from HORSE-1?" });
  }

  it("asks first, and names each box and the value that would go", async () => {
    const user = userEvent.setup();
    renderForm({ bodyType: "Tautliner", unitDescriptor: "Horse A" });
    await emptied(user, "Registration", "Description", "Body type", "Unit descriptor");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    const dialog = await askedToRemove();
    expect(keptWhole(dialog)).toEqual(["HORSE-1"]);
    expect(
      within(dialog)
        .getAllByRole("term")
        .map((t) => t.textContent),
    ).toEqual(["Registration", "Description", "Body type", "Unit descriptor"]);
    expect(
      within(dialog)
        .getAllByRole("definition")
        .map((d) => d.textContent),
    ).toEqual(["SBX001GP", "Long haul", "Tautliner", "Horse A"]);
    expect(saves()).toBe(0);
  });

  it("sends the blank with the other changes after a yes, and does not ask again", async () => {
    const user = userEvent.setup();
    renderForm();
    await emptied(user, "Registration", "Description");
    await user.type(box("Registration"), "SBX999GP");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await user.click(
      within(await askedToRemove()).getByRole("button", { name: "Remove and save" }),
    );

    expect(await screen.findByText("The unit was saved.")).toBeTruthy();
    expect(saves()).toBe(1);
    expect(server.sent(SAVE)).toEqual([
      {
        registration: "SBX999GP",
        description: "",
        seen: { registration: "SBX001GP", description: "Long haul" },
      },
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Save changes" }));

    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(screen.getByRole("alert").textContent).toContain("Nothing has changed");
    expect(saves()).toBe(1);
  });

  it.each(["Go back", "Close", "Escape"])(
    "sends nothing and keeps what was typed on %s",
    async (way) => {
      const user = userEvent.setup();
      renderForm();
      await emptied(user, "Registration", "Description");
      await user.type(box("Registration"), "SBX999GP");
      await user.click(screen.getByRole("button", { name: "Save changes" }));
      const dialog = await askedToRemove();
      if (way === "Escape") await user.keyboard("{Escape}");
      else await user.click(within(dialog).getByRole("button", { name: way }));

      expect(screen.queryByRole("dialog")).toBeNull();
      expect(box("Registration")).toHaveProperty("value", "SBX999GP");
      expect(box("Description")).toHaveProperty("value", "");
      expect(saves()).toBe(0);
    },
  );

  it("meets Enter in a box with the same question, which a second Enter does not answer", async () => {
    const user = userEvent.setup();
    renderForm();
    await emptied(user, "Description");
    await user.keyboard("{Enter}");
    await askedToRemove();
    await user.keyboard("{Enter}");

    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(saves()).toBe(0);
  });

  it("asks nothing when an empty box was empty before, or holds a new value", async () => {
    const user = userEvent.setup();
    renderForm({ bodyType: null });
    await emptied(user, "Registration");
    await user.type(box("Registration"), "SBX999GP");
    await user.type(box("Body type"), " ");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByText("The unit was saved.")).toBeTruthy();
    expect(server.sent(SAVE)).toEqual([
      { registration: "SBX999GP", seen: { registration: "SBX001GP" } },
    ]);
  });

  it("stays open while it saves, and says in the dialog that the save failed", async () => {
    const reply = held();
    server.now(SAVE, reply.answer);
    const user = userEvent.setup();
    renderForm();
    await emptied(user, "Description");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    const dialog = await askedToRemove();
    const yes = within(dialog).getByRole("button", { name: "Remove and save" });
    await user.dblClick(yes);
    expect(yes).toHaveAttribute("aria-busy", "true");
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(saves()).toBe(1);

    reply.settle(refuse(500, "internal", "boom"));
    const said = await within(dialog).findByRole("alert");
    expect(said.textContent).toContain("The unit could not be saved");

    await user.click(within(dialog).getByRole("button", { name: "Go back" }));
    expect(box("Description")).toHaveProperty("value", "");
    expect(screen.getByRole("alert").textContent).toContain("The unit could not be saved");
  });
});

describe("the operating group", () => {
  const GROUPS = [
    { id: "g1", name: "Eastern" },
    { id: "g2", name: "Northern" },
  ];

  it("shows no group field when the tenant has no group and the unit holds none", async () => {
    serve([]);
    const client = testQueryClient();
    renderForm({ operatingGroupId: null, operatingGroupName: null }, client);
    await waitFor(() => {
      expect(client.getQueryState(operatingGroupsKey(getDevTenantId() ?? "default"))?.status).toBe(
        "success",
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole("combobox", { name: "Home depot" })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Operating group" })).toBeNull();
  });

  it("shows the unit's group selected among None and the tenant's groups", async () => {
    serve(GROUPS);
    renderForm({ operatingGroupId: "g2", operatingGroupName: "Northern" });
    const picker = await screen.findByRole("combobox", { name: "Operating group" });
    expect((picker as HTMLSelectElement).value).toBe("g2");
    expect(
      within(picker)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["None", "Eastern", "Northern"]);
  });

  it("sends the group picked", async () => {
    const user = userEvent.setup();
    const server = serve(GROUPS);
    renderForm({ operatingGroupId: "g2", operatingGroupName: "Northern" });
    await user.selectOptions(
      await screen.findByRole("combobox", { name: "Operating group" }),
      "g1",
    );
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await screen.findByText("The unit was saved.");
    expect(server.sent(SAVE)).toEqual([
      { operatingGroupId: "g1", seen: { operatingGroupId: "g2" } },
    ]);
  });

  it("sends an empty string to clear the group", async () => {
    const user = userEvent.setup();
    const server = serve(GROUPS);
    renderForm({ operatingGroupId: "g2", operatingGroupName: "Northern" });
    await user.selectOptions(await screen.findByRole("combobox", { name: "Operating group" }), "");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await screen.findByText("The unit was saved.");
    expect(server.sent(SAVE)).toEqual([{ operatingGroupId: "", seen: { operatingGroupId: "g2" } }]);
  });

  it("keeps a retired group selected and sends nothing for it when another field changes", async () => {
    const user = userEvent.setup();
    const server = serve([GROUPS[0]]);
    renderForm({ operatingGroupId: "g0", operatingGroupName: "Old routes" });
    const picker = await screen.findByRole("combobox", { name: "Operating group" });
    expect((picker as HTMLSelectElement).value).toBe("g0");
    expect(within(picker).getByRole("option", { name: "Old routes (closed)" })).toBeTruthy();

    const description = screen.getByRole("textbox", { name: "Description" });
    await user.clear(description);
    await user.type(description, "Short haul");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await screen.findByText("The unit was saved.");
    expect(server.sent(SAVE)).toEqual([
      { description: "Short haul", seen: { description: "Long haul" } },
    ]);
  });

  it("shows the field for a retired group when the tenant has no active one", async () => {
    serve([]);
    renderForm({ operatingGroupId: "g0", operatingGroupName: "Old routes" });
    const picker = await screen.findByRole("combobox", { name: "Operating group" });
    expect(
      within(picker)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["None", "Old routes (closed)"]);
  });

  it("sends only the next change after a group was saved", async () => {
    const user = userEvent.setup();
    const server = serve(GROUPS);
    renderForm({ operatingGroupId: "g2", operatingGroupName: "Northern" });
    await user.selectOptions(
      await screen.findByRole("combobox", { name: "Operating group" }),
      "g1",
    );
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("The unit was saved.");

    const registration = screen.getByRole("textbox", { name: "Registration" });
    await user.clear(registration);
    await user.type(registration, "SBX999GP");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(server.sent(SAVE)).toEqual([
        { operatingGroupId: "g1", seen: { operatingGroupId: "g2" } },
        { registration: "SBX999GP", seen: { registration: "SBX001GP" } },
      ]),
    );
  });

  it("shows no group field while the groups load", async () => {
    serve().now(READ_GROUPS, held().answer);
    renderForm({ operatingGroupId: "g2", operatingGroupName: "Northern" });
    const depot = await screen.findByRole("combobox", { name: "Home depot" });
    await within(depot).findByRole("option", { name: "Alrode" });
    expect(screen.queryByRole("combobox", { name: "Operating group" })).toBeNull();
  });

  it("offers its own Try again when the groups fail to load, and keeps the depot field", async () => {
    serve().now(READ_GROUPS, refuse(500, "internal", "boom"));
    renderForm();
    expect(await screen.findByText("We could not load the operating groups.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Home depot" })).toBeTruthy();
  });
});

describe("a depot or an operating group that has closed", () => {
  const GROUPS = [{ id: "g1", name: "Eastern" }];
  const HOME = { homeDepotId: "d1", homeDepotName: "Alrode" };
  const PLACES = [
    {
      name: "Home depot",
      field: "homeDepotId",
      held: { homeDepotId: "d9", homeDepotName: "Durban" },
      own: "d9",
      other: "d2",
      words: "Durban (closed)",
    },
    {
      name: "Operating group",
      field: "operatingGroupId",
      held: { operatingGroupId: "g9", operatingGroupName: "Coastal" },
      own: "g9",
      other: "g1",
      words: "Coastal (closed)",
    },
  ];
  const tenant = getDevTenantId() ?? "default";
  const box = (name: string) => screen.getByRole("textbox", { name });
  const save = () => userEvent.click(screen.getByRole("button", { name: "Save changes" }));

  it.each(PLACES)(
    "$name shows the unit's own one by name, and another field saves without it",
    async ({ name, held: own, words }) => {
      const server = serve(GROUPS);
      renderForm(own);
      const picker = await screen.findByRole("combobox", { name });
      expect(picker).toHaveDisplayValue(words);
      await userEvent.type(box("Body type"), "Flat deck");
      await save();
      await screen.findByText("The unit was saved.");
      expect(server.sent(SAVE)).toEqual([{ bodyType: "Flat deck", seen: { bodyType: "" } }]);
    },
  );

  it.each(PLACES)(
    "$name lets the person go back to it, which changes nothing",
    async ({ name, held: own, own: ownId, other }) => {
      const server = serve(GROUPS);
      renderForm(own);
      const picker = await screen.findByRole("combobox", { name });
      await userEvent.selectOptions(picker, other);
      await userEvent.selectOptions(picker, ownId);
      await save();
      expect(screen.getByRole("alert")).toHaveTextContent("Nothing has changed");
      expect(server.sent(SAVE)).toEqual([]);
    },
  );

  it("a depot that closes after it was chosen stays in the box by name, and is sent for the server to refuse", async () => {
    const server = serve();
    const client = testQueryClient();
    const refused = "Isando is not an active depot or store";
    server.now(SAVE, [refuse(422, "invalid_submission", refused), ok(unit())]);
    renderForm(HOME, client);
    const picker = await screen.findByRole("combobox", { name: "Home depot" });
    await userEvent.selectOptions(picker, "d2");
    await userEvent.type(box("Description"), " east");
    server.now(READ_DEPOTS, ok([DEPOTS[0]]));
    await act(() => client.refetchQueries({ queryKey: depotsKey(tenant) }));
    await waitFor(() => expect(picker).toHaveDisplayValue("Isando (no longer listed)"));
    await save();
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(refused));
    expect(picker).toHaveDisplayValue("Isando (no longer listed)");
    expect(box("Description")).toHaveValue("Long haul east");

    await userEvent.selectOptions(picker, "d1");
    expect(within(picker).queryByRole("option", { name: /Isando/ })).toBeNull();
    await save();
    await screen.findByText("The unit was saved.");
    const description = { description: "Long haul east", seen: { description: "Long haul" } };
    expect(server.sent(SAVE)).toEqual([
      {
        description: "Long haul east",
        homeDepotId: "d2",
        seen: { description: "Long haul", homeDepotId: "d1" },
      },
      description,
    ]);
  });

  it("the only group, closed after it was chosen, stays with its box, and is sent", async () => {
    const server = serve(GROUPS);
    const client = testQueryClient();
    renderForm({}, client);
    const picker = await screen.findByRole("combobox", { name: "Operating group" });
    await userEvent.selectOptions(picker, "g1");
    server.now(READ_GROUPS, ok([]));
    await act(() => client.refetchQueries({ queryKey: operatingGroupsKey(tenant) }));
    await waitFor(() => expect(picker).toHaveDisplayValue("Eastern (no longer listed)"));
    await save();
    await screen.findByText("The unit was saved.");
    expect(server.sent(SAVE)).toEqual([{ operatingGroupId: "g1", seen: { operatingGroupId: "" } }]);
    await userEvent.selectOptions(picker, "");
    expect(picker).toHaveFocus();
    expect(picker).toHaveDisplayValue("None");
  });
});

describe("the depots that a unit may be given", () => {
  const RETREADER = { id: "d7", name: "Retread Co", type: "RETREADER" };
  const ROADSIDE = { id: "d8", name: "Roadside", type: "BREAKDOWN_SUPPLIER" };
  const names = (picker: HTMLElement) =>
    within(picker)
      .getAllByRole("option")
      .map((o) => o.textContent);

  it("are depots and stores only", async () => {
    serve().now(READ_DEPOTS, ok([...DEPOTS, RETREADER, ROADSIDE]));
    renderForm();
    const picker = await screen.findByRole("combobox", { name: "Home depot" });
    expect(names(picker)).toEqual(["None", "Alrode", "Isando"]);
  });

  it("a unit that already stands at another kind shows it by name, and keeps it", async () => {
    const server = serve();
    server.now(READ_DEPOTS, ok([...DEPOTS, RETREADER, ROADSIDE]));
    renderForm({ homeDepotId: "d8", homeDepotName: "Roadside" });
    const picker = await screen.findByRole("combobox", { name: "Home depot" });
    expect(picker).toHaveDisplayValue("Roadside");
    expect(names(picker)).toEqual(["None", "Alrode", "Isando", "Roadside"]);
    await userEvent.type(screen.getByRole("textbox", { name: "Body type" }), "Flat deck");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("The unit was saved.");
    expect(server.sent(SAVE)).toEqual([{ bodyType: "Flat deck", seen: { bodyType: "" } }]);
  });
});

describe("where the answer to a press is said", () => {
  const button = () => screen.getByRole("button", { name: "Save changes" });
  const box = (name: string) => screen.getByRole("textbox", { name });
  const theirs = unit({ id: "u9", registration: "SBX001GP", description: "Brakes fail" });
  const ENDINGS = [
    { ending: "saved", answer: ok(unit()), role: "status", words: "The unit was saved." },
    {
      ending: "overtaken by a colleague",
      answer: refuse(409, "unit_changed", "This unit was changed.", {
        changed: ["description"],
        unit: theirs,
      }),
      role: "alert",
      words: 'Description was changed to "Brakes fail" after you began, so nothing was saved.',
    },
    {
      ending: "refused",
      answer: refuse(409, "fleet_number_taken", "a unit with that fleet number already exists"),
      role: "alert",
      words: "a unit with that fleet number already exists",
    },
    {
      ending: "failed",
      answer: refuse(500, "internal", "boom"),
      role: "alert",
      words: "The unit could not be saved.",
    },
    { ending: "unanswered", answer: dropped, role: "alert", words: "The unit could not be saved." },
  ];

  it.each(ENDINGS)(
    "$ending: in a line that was there before it, also for somebody who types on",
    async ({ answer, role, words }) => {
      const server = serve();
      const reply = held();
      server.now(SAVE, reply.answer);
      renderForm();
      const line = await screen.findByRole(role);
      expect(line).toBeEmptyDOMElement();
      await userEvent.type(box("Description"), " east");
      await userEvent.click(button());
      await userEvent.type(box("Tags"), "night");
      reply.settle(answer);
      await waitFor(() => expect(line).toHaveTextContent(words));
      expect(line).toBeInTheDocument();
      expect(box("Tags")).toHaveFocus();
    },
  );

  it.each(ENDINGS)(
    "$ending: the focus never drops from a person who waits",
    async ({ ending, answer, role, words }) => {
      const server = serve();
      const reply = held();
      server.now(SAVE, reply.answer);
      renderForm();
      await userEvent.type(await screen.findByRole("textbox", { name: "Description" }), " east");
      await userEvent.click(button());
      expect(button()).toHaveFocus();
      expect(button()).toBeEnabled();
      expect(button()).toHaveAttribute("aria-busy", "true");
      reply.settle(answer);
      await waitFor(() => expect(screen.getByRole(role)).toHaveTextContent(words));
      const at = ending === "overtaken by a colleague" ? box("Description") : button();
      await waitFor(() => expect(at).toHaveFocus());
    },
  );

  it.each(
    ENDINGS.slice(0, 2).flatMap((ending) => [
      { ...ending, order: "before" },
      { ...ending, order: "after" },
    ]),
  )(
    "$ending: a letter typed just $order the answer, with nothing drawn between them, is kept",
    async ({ answer, role, words, order }) => {
      const reply = held();
      serve().now(SAVE, reply.answer);
      const client = testQueryClient();
      client.setQueryData(unitKey("u9"), theirs);
      renderForm({}, client);
      await userEvent.type(await screen.findByRole("textbox", { name: "Description" }), " east");
      await userEvent.click(button());

      const typeALetter = () =>
        fireEvent.change(box("Description"), { target: { value: "Long haul east!" } });
      const takeTheAnswer = async () => {
        const taken = () => client.getQueryState(unitKey("u9"))?.isInvalidated === true;
        reply.settle(answer);
        for (let turn = 0; turn < 100 && !taken(); turn++) await Promise.resolve();
        expect(taken()).toBe(true);
        expect(button()).toHaveAttribute("aria-busy", "true");
      };
      await act(async () => {
        if (order === "before") typeALetter();
        await takeTheAnswer();
        if (order === "after") typeALetter();
      });

      await waitFor(() => expect(screen.getByRole(role)).toHaveTextContent(words));
      expect(box("Description")).toHaveValue("Long haul east!");
      expect(button()).not.toHaveAttribute("aria-busy");
    },
  );

  it("Enter in a box leads to the button, where the answer stands", async () => {
    serve().now(SAVE, refuse(500, "internal", "boom"));
    renderForm();
    await userEvent.type(await screen.findByRole("textbox", { name: "Fleet number" }), "2{Enter}");
    await waitFor(() => expect(button()).toHaveFocus());
    expect(screen.getByRole("alert")).toHaveTextContent("The unit could not be saved.");
  });

  it("brings the button and its line into view for a person who waits, and moves nothing for one who went on", async () => {
    const shown = vi.spyOn(Element.prototype, "scrollIntoView");
    const server = serve();
    const reply = held();
    server.now(SAVE, [refuse(500, "internal", "boom"), reply.answer]);
    renderForm();
    await userEvent.type(await screen.findByRole("textbox", { name: "Description" }), " east");
    await userEvent.click(button());
    await waitFor(() => expect(shown.mock.contexts).toEqual([button()]));

    await userEvent.click(button());
    await userEvent.type(box("Tags"), "night");
    reply.settle(refuse(500, "internal", "boom"));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("The unit could not be saved."),
    );
    expect(shown).toHaveBeenCalledTimes(1);
    shown.mockRestore();
  });

  it("stands below the button, so that a second press lands on the button again", async () => {
    serve();
    renderForm();
    await screen.findByRole("option", { name: "Alrode" });
    for (const line of [screen.getByRole("status"), screen.getByRole("alert")]) {
      expect(button().compareDocumentPosition(line)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
  });
});
