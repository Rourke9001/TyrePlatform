import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import { UnitEditForm } from "./UnitEditForm";
import { ActorContext } from "../../auth/actorContext";
import { operatingGroupsKey } from "./queryKeys";
import { getDevTenantId } from "../../api/devTenant";
import type { OperatingGroup, Unit } from "../../api/units";
import {
  requestedUrl,
  respond,
  sentBody,
  signedInAs,
  testQueryClient,
  unit,
} from "../../test/fixtures";

const DEPOTS = [
  { id: "d1", name: "Alrode", type: "WORKSHOP" },
  { id: "d2", name: "Isando", type: "WORKSHOP" },
];

function stubFetch(groups: OperatingGroup[] = []) {
  vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => {
    const url = requestedUrl(input);
    if (url.startsWith("/api/depots")) return Promise.resolve(respond(200, DEPOTS));
    if (url === "/api/operating-groups") return Promise.resolve(respond(200, groups));
    return Promise.resolve(respond(200, unit()));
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
        <UnitEditForm unit={u} />
      </QueryClientProvider>
    </ActorContext.Provider>,
  );
}

describe("editing a unit's description", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    stubFetch();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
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

    await waitFor(() => {
      expect(vi.mocked(fetch).mock.calls.length).toBe(3);
    });
    expect(sentBody(2)).toEqual({ registration: "SBX999GP" });
    expect(await screen.findByText("The unit was saved.")).toBeTruthy();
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
    expect(vi.mocked(fetch).mock.calls.every(([, init]) => init?.method !== "PATCH")).toBe(true);

    await user.clear(fleetNumber);
    await user.type(fleetNumber, "HORSE-2");
    expect(fleetNumber).toBeValid();
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("The unit was saved.")).toBeInTheDocument();
    expect(sentBody(2)).toEqual({ fleetNumber: "HORSE-2", registration: "SBX999GP" });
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

    await waitFor(() => {
      expect(vi.mocked(fetch).mock.calls.length).toBe(4);
    });
    expect(sentBody(3)).toEqual({ description: "Long haul" });
  });

  it("sends an empty string to clear the home depot, which is how the API clears an id", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.selectOptions(await screen.findByRole("combobox", { name: "Home depot" }), "");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      expect(vi.mocked(fetch).mock.calls.length).toBe(3);
    });
    expect(sentBody(2)).toEqual({ homeDepotId: "" });
  });

  it("splits tags on commas and sends the whole replacement list", async () => {
    const user = userEvent.setup();
    renderForm({ tags: ["Reefer"] });
    const tags = await screen.findByRole("textbox", { name: "Tags" });

    await user.clear(tags);
    await user.type(tags, "Reefer, Long haul ");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      expect(vi.mocked(fetch).mock.calls.length).toBe(3);
    });
    expect(sentBody(2)).toEqual({ tags: ["Reefer", "Long haul"] });
  });

  it("never sends a field it was not edited in, even after the read moved on", async () => {
    const user = userEvent.setup();
    const client = testQueryClient();
    const tree = (u: Unit) => (
      <ActorContext.Provider value={signedInAs({ capabilities: ["ManageAssets"] })}>
        <QueryClientProvider client={client}>
          <UnitEditForm unit={u} />
        </QueryClientProvider>
      </ActorContext.Provider>
    );
    const loaded = unit({ id: "u9", registration: "SBX001GP", description: "Long haul" });
    const { rerender } = render(tree(loaded));
    await screen.findByRole("textbox", { name: "Fleet number" });

    rerender(tree({ ...loaded, registration: "SBX999GP" }));

    const description = screen.getByRole("textbox", { name: "Description" });
    await user.clear(description);
    await user.type(description, "Short haul");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      expect(vi.mocked(fetch).mock.calls.length).toBe(3);
    });
    expect(sentBody(2)).toEqual({ description: "Short haul" });
  });

  it("says the depot list is loading, and offers a retry when it failed", async () => {
    vi.mocked(fetch).mockImplementation(() => new Promise(() => undefined));
    const { unmount } = renderForm();
    const picker = await screen.findByRole("combobox", { name: "Home depot" });
    expect(within(picker).getByRole("option", { name: "None" }).hasAttribute("disabled")).toBe(
      false,
    );
    expect(within(picker).getByRole("option", { name: "Loading…" }).hasAttribute("disabled")).toBe(
      true,
    );
    unmount();

    vi.mocked(fetch).mockResolvedValue(respond(500, { code: "internal", message: "boom" }));
    renderForm();
    expect(await screen.findByRole("heading", { name: "Depots didn't load" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("says so rather than sending an empty edit when nothing changed", async () => {
    const user = userEvent.setup();
    renderForm();
    await screen.findByRole("textbox", { name: "Fleet number" });
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(vi.mocked(fetch).mock.calls.length).toBe(2);
    expect(screen.getByRole("alert").textContent).toContain("Nothing has changed");
  });
});

describe("a save that empties a box", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    stubFetch();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const box = (name: string) => screen.getByRole("textbox", { name });
  const saves = () =>
    vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "PATCH").length;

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
    expect(sentBody(2)).toEqual({ registration: "SBX999GP", description: "" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Save changes" }));

    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(screen.getByRole("alert").textContent).toContain("Nothing has changed");
    expect(saves()).toBe(1);
  });

  it.each(["Cancel", "Close", "Escape"])(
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
    expect(sentBody(2)).toEqual({ registration: "SBX999GP" });
  });

  it("stays open while it saves, and says in the dialog that the save failed", async () => {
    let answer: (response: Response) => void = () => undefined;
    vi.mocked(fetch).mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        return new Promise((resolve) => {
          answer = resolve;
        });
      }
      const depots = requestedUrl(input).startsWith("/api/depots");
      return Promise.resolve(respond(200, depots ? DEPOTS : []));
    });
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

    answer(respond(500, { code: "internal", message: "boom" }));
    const said = await screen.findByRole("alert");
    expect(dialog.contains(said)).toBe(true);
    expect(said.textContent).toContain("The unit could not be saved");

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(box("Description")).toHaveProperty("value", "");
    expect(screen.getByRole("alert").textContent).toContain("The unit could not be saved");
  });
});

describe("the operating group", () => {
  const GROUPS = [
    { id: "g1", name: "Eastern" },
    { id: "g2", name: "Northern" },
  ];

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows no group field when the tenant has no group and the unit holds none", async () => {
    stubFetch([]);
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
    stubFetch(GROUPS);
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
    stubFetch(GROUPS);
    renderForm({ operatingGroupId: "g2", operatingGroupName: "Northern" });
    await user.selectOptions(
      await screen.findByRole("combobox", { name: "Operating group" }),
      "g1",
    );
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      expect(vi.mocked(fetch).mock.calls.length).toBe(3);
    });
    expect(sentBody(2)).toEqual({ operatingGroupId: "g1" });
  });

  it("sends an empty string to clear the group", async () => {
    const user = userEvent.setup();
    stubFetch(GROUPS);
    renderForm({ operatingGroupId: "g2", operatingGroupName: "Northern" });
    await user.selectOptions(await screen.findByRole("combobox", { name: "Operating group" }), "");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      expect(vi.mocked(fetch).mock.calls.length).toBe(3);
    });
    expect(sentBody(2)).toEqual({ operatingGroupId: "" });
  });

  it("keeps a retired group selected and sends nothing for it when another field changes", async () => {
    const user = userEvent.setup();
    stubFetch([GROUPS[0]]);
    renderForm({ operatingGroupId: "g0", operatingGroupName: "Old routes" });
    const picker = await screen.findByRole("combobox", { name: "Operating group" });
    expect((picker as HTMLSelectElement).value).toBe("g0");
    expect(within(picker).getByRole("option", { name: "Old routes (inactive)" })).toBeTruthy();

    const description = screen.getByRole("textbox", { name: "Description" });
    await user.clear(description);
    await user.type(description, "Short haul");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      expect(vi.mocked(fetch).mock.calls.length).toBe(3);
    });
    expect(sentBody(2)).toEqual({ description: "Short haul" });
  });

  it("shows the field for a retired group when the tenant has no active one", async () => {
    stubFetch([]);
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
    stubFetch(GROUPS);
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

    await waitFor(() => {
      expect(vi.mocked(fetch).mock.calls.length).toBe(4);
    });
    expect(sentBody(3)).toEqual({ registration: "SBX999GP" });
  });

  it("shows no group field while the groups load", async () => {
    vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => {
      const url = requestedUrl(input);
      if (url.startsWith("/api/depots")) return Promise.resolve(respond(200, DEPOTS));
      return new Promise(() => undefined);
    });
    renderForm({ operatingGroupId: "g2", operatingGroupName: "Northern" });
    const depot = await screen.findByRole("combobox", { name: "Home depot" });
    await within(depot).findByRole("option", { name: "Alrode" });
    expect(screen.queryByRole("combobox", { name: "Operating group" })).toBeNull();
  });

  it("offers its own retry when the groups fail to load, and keeps the depot field", async () => {
    vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => {
      const url = requestedUrl(input);
      if (url.startsWith("/api/depots")) return Promise.resolve(respond(200, DEPOTS));
      return Promise.resolve(respond(500, { code: "internal", message: "boom" }));
    });
    renderForm();
    expect(
      await screen.findByRole("heading", { name: "Operating groups didn't load" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry the operating groups" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Home depot" })).toBeTruthy();
  });
});
