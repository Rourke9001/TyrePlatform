import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import { UnitEditForm } from "./UnitEditForm";
import { ActorContext } from "../../auth/actorContext";
import { operatingGroupsKey } from "./queryKeys";
import { getDevTenantId } from "../../api/devTenant";
import type { OperatingGroup, Unit } from "../../api/units";
import { PageReads } from "../../office/PageReads";
import { firstPageReads, theRigs } from "../../office/reads";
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
import { keptWhole } from "../../test/keptWhole";
import { RigList } from "../rigs/RigList";

const DEPOTS = [
  { id: "d1", name: "Alrode", type: "WORKSHOP" },
  { id: "d2", name: "Isando", type: "WORKSHOP" },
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

function renderForm(overrides: Partial<Unit> = {}, client: QueryClient = testQueryClient()) {
  const u = unit({
    id: "u9",
    fleetNumber: "HORSE-1",
    registration: "SBX001GP",
    description: "Long haul",
    homeDepotId: "d1",
    ...overrides,
  });
  return render(
    <ActorContext.Provider value={signedInAs({ capabilities: ["ManageAssets"] })}>
      <QueryClientProvider client={client}>
        <PageReads>
          <UnitEditForm unit={u} readAt={1} />
        </PageReads>
      </QueryClientProvider>
    </ActorContext.Provider>,
  );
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
    expect(server.sent(SAVE)).toEqual([{ registration: "SBX999GP" }]);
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
    expect(server.sent(SAVE)).toEqual([]);

    await user.clear(fleetNumber);
    await user.type(fleetNumber, "HORSE-2");
    expect(fleetNumber).toBeValid();
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("The unit was saved.")).toBeInTheDocument();
    expect(server.sent(SAVE)).toEqual([{ fleetNumber: "HORSE-2", registration: "SBX999GP" }]);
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
    const reads = firstPageReads();
    for (const key of reads) client.setQueryData([...key, "read"], "HORSE-1");
    const user = userEvent.setup();
    renderForm({}, client);
    const fleetNumber = await screen.findByRole("textbox", { name: "Fleet number" });
    await user.clear(fleetNumber);
    await user.type(fleetNumber, "HORSE-2");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("The unit was saved.");
    for (const key of reads) {
      expect(client.getQueryState([...key, "read"])?.isInvalidated, String(key[0])).toBe(true);
    }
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
        { description: "Short haul" },
        { description: "Long haul" },
      ]),
    );
  });

  it("sends an empty string to clear the home depot, which is how the API clears an id", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.selectOptions(await screen.findByRole("combobox", { name: "Home depot" }), "");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await screen.findByText("The unit was saved.");
    expect(server.sent(SAVE)).toEqual([{ homeDepotId: "" }]);
  });

  it("splits tags on commas and sends the whole replacement list", async () => {
    const user = userEvent.setup();
    renderForm({ tags: ["Reefer"] });
    const tags = await screen.findByRole("textbox", { name: "Tags" });

    await user.clear(tags);
    await user.type(tags, "Reefer, Long haul ");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await screen.findByText("The unit was saved.");
    expect(server.sent(SAVE)).toEqual([{ tags: ["Reefer", "Long haul"] }]);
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
    expect(server.sent(SAVE)).toEqual([{ description: "Short haul" }]);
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

  it.each(["before", "after"])(
    "keeps a colleague's tag beside one typed %s that read, and sends nothing that nobody typed",
    async (when) => {
      const { server, user, box, save, readAgain } = renderOver();
      const typed = () => user.type(box("Tags"), ", long haul");
      if (when === "before") await typed();
      readAgain(NEWER);
      expect(box("Registration")).toHaveValue("SBX777GP");
      if (when === "after") await typed();

      await save();
      await screen.findByText("The unit was saved.");
      expect(server.sent(SAVE)).toEqual([{ tags: ["night", "hazchem", "long haul"] }]);
    },
  );

  it("takes off the tag that was taken out of the box, and no other", async () => {
    const { server, user, box, save, readAgain } = renderOver();
    await user.clear(box("Tags"));
    await user.type(box("Tags"), "reefer");
    readAgain(NEWER);
    await save();
    await screen.findByText("The unit was saved.");
    expect(server.sent(SAVE)).toEqual([{ tags: ["hazchem", "reefer"] }]);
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
    expect(server.sent(SAVE)).toEqual([{ description: "Long haul east" }]);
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
    await waitFor(() => expect(server.sent(SAVE)[1]).toEqual({ description: "Long haul" }));
  });

  it("keeps a colleague's tag that came while the save ran and more was typed", async () => {
    const reply = held();
    const { server, user, box, save } = renderOver({ [SAVE]: [reply.answer, ok(LOADED)] });
    await user.type(box("Tags"), ", long haul");
    await save();
    await user.type(box("Tags"), ", reefer");
    reply.settle(ok({ ...LOADED, tags: ["night", "hazchem", "long haul"] }));
    await screen.findByText("The unit was saved.");
    await save();
    await waitFor(() =>
      expect(server.sent(SAVE)[1]).toEqual({ tags: ["night", "hazchem", "long haul", "reefer"] }),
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
    expect(server.sent(SAVE)).toEqual([
      { description: "Long haul east" },
      { description: "Long haul east" },
    ]);
  });

  it("asks nothing about a box that a colleague emptied too", async () => {
    const { server, user, box, save, readAgain } = renderOver();
    await user.clear(box("Registration"));
    readAgain({ ...LOADED, registration: null });
    await save();
    await screen.findByText("The unit was saved.");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(server.sent(SAVE)).toEqual([{ registration: "" }]);
  });

  it("the question names what the newest read held at the press, and stays as it is", async () => {
    const { user, box, save, readAgain } = renderOver();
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
    expect(screen.getByRole("dialog", { name: "Remove details from HORSE-9?" })).toHaveTextContent(
      "RegistrationSBX888GP",
    );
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
    expect(server.sent(SAVE)).toEqual([{ registration: "SBX999GP", description: "" }]);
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
    expect(server.sent(SAVE)).toEqual([{ registration: "SBX999GP" }]);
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
    const said = await screen.findByRole("alert");
    expect(dialog.contains(said)).toBe(true);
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
    expect(server.sent(SAVE)).toEqual([{ operatingGroupId: "g1" }]);
  });

  it("sends an empty string to clear the group", async () => {
    const user = userEvent.setup();
    const server = serve(GROUPS);
    renderForm({ operatingGroupId: "g2", operatingGroupName: "Northern" });
    await user.selectOptions(await screen.findByRole("combobox", { name: "Operating group" }), "");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await screen.findByText("The unit was saved.");
    expect(server.sent(SAVE)).toEqual([{ operatingGroupId: "" }]);
  });

  it("keeps a retired group selected and sends nothing for it when another field changes", async () => {
    const user = userEvent.setup();
    const server = serve([GROUPS[0]]);
    renderForm({ operatingGroupId: "g0", operatingGroupName: "Old routes" });
    const picker = await screen.findByRole("combobox", { name: "Operating group" });
    expect((picker as HTMLSelectElement).value).toBe("g0");
    expect(within(picker).getByRole("option", { name: "Old routes (inactive)" })).toBeTruthy();

    const description = screen.getByRole("textbox", { name: "Description" });
    await user.clear(description);
    await user.type(description, "Short haul");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await screen.findByText("The unit was saved.");
    expect(server.sent(SAVE)).toEqual([{ description: "Short haul" }]);
  });

  it("shows the field for a retired group when the tenant has no active one", async () => {
    serve([]);
    renderForm({ operatingGroupId: "g0", operatingGroupName: "Old routes" });
    const picker = await screen.findByRole("combobox", { name: "Operating group" });
    expect(
      within(picker)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["None", "Old routes (inactive)"]);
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
      expect(server.sent(SAVE)).toEqual([{ operatingGroupId: "g1" }, { registration: "SBX999GP" }]),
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
