import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { UnitStatusForm } from "./UnitStatusForm";
import { ActorContext } from "../../auth/actorContext";
import type { Unit } from "../../api/units";
import { fakeServer, held, noContent, refuse } from "../../test/fakeServer";
import { signedInAs, testQueryClient, unit } from "../../test/fixtures";
import { keptWhole } from "../../test/keptWhole";
import { readTheFirstPage } from "../../test/readTheFirstPage";
import { said } from "../../test/said";

const SET = "POST /api/vehicles/u9/status";
const TY016_MESSAGE = "Unit HORSE-1 still carries 6 fitted tyres and cannot be disposed of.";

let readsLanded = 0;

function tree(u: Unit, client = testQueryClient()) {
  return (
    <ActorContext.Provider value={signedInAs({ capabilities: ["ManageAssets"] })}>
      <QueryClientProvider client={client}>
        <UnitStatusForm unit={u} readAt={++readsLanded} />
      </QueryClientProvider>
    </ActorContext.Provider>
  );
}

function renderForm(overrides: Partial<Unit> = {}) {
  return render(tree(unit({ id: "u9", ...overrides })));
}

describe("setting a unit's status", () => {
  it("names both fields on screen, not only to a screen reader", async () => {
    const user = userEvent.setup();
    renderForm();

    const status = screen.getByRole("combobox", { name: "Status" });
    expect(document.querySelector(`label[for="${status.id}"]`)?.textContent).toBe("Status");

    await user.selectOptions(status, "DISPOSED");
    const reason = screen.getByRole("textbox", { name: "Reason" });
    expect(document.querySelector(`label[for="${reason.id}"]`)?.textContent).toBe("Reason");
  });

  it("offers the six statuses a unit can hold", () => {
    renderForm();
    const picker = screen.getByRole("combobox", { name: "Status" });
    for (const label of [
      "Active",
      "Workshop",
      "Inactive",
      "Disposed",
      "Parked",
      "Out of service",
    ]) {
      expect(within(picker).getByRole("option", { name: label })).toBeTruthy();
    }
  });

  it("asks for a reason on a disposal and on nothing else", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.selectOptions(screen.getByRole("combobox", { name: "Status" }), "WORKSHOP");
    expect(screen.queryByRole("textbox", { name: "Reason" })).toBeNull();

    await user.selectOptions(screen.getByRole("combobox", { name: "Status" }), "DISPOSED");
    expect(screen.getByRole("textbox", { name: "Reason" })).toBeTruthy();
  });

  it("a unit that leaves service is counted again on the first page", async () => {
    fakeServer({ [SET]: noContent });
    const client = testQueryClient();
    const { stillFresh } = readTheFirstPage(client);
    render(tree(unit({ id: "u9" }), client));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Status" }), "WORKSHOP");
    await userEvent.click(screen.getByRole("button", { name: "Set status" }));
    await screen.findByText("The status was changed.");
    expect(stillFresh()).toEqual([]);
  });

  async function askToDispose(reason = "Sold at auction"): Promise<HTMLElement> {
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Status" }), "DISPOSED");
    await userEvent.type(screen.getByRole("textbox", { name: "Reason" }), reason);
    await userEvent.click(screen.getByRole("button", { name: "Set status" }));
    return screen.getByRole("dialog", { name: "Set HORSE-1 to Disposed?" });
  }

  it.each([
    ["HORSE", "If it comes back, it is added as a new truck with another number."],
    ["TRAILER", "If it comes back, it is added as a new trailer with another number."],
  ] as const)(
    "IR-UI-009 the first press on Set status sends no disposal of a %s and asks about it by number",
    async (unitKind, comesBack) => {
      const server = fakeServer({ [SET]: noContent });
      renderForm({ unitKind, fleetNumber: "HORSE-1" });

      const question = await askToDispose();
      expect(keptWhole(question)).toEqual(["HORSE-1"]);
      expect(said(question)).toEqual([
        "It leaves the fleet. Its history stays.",
        comesBack,
        "This cannot be undone.",
      ]);
      expect(within(question).getByText("This cannot be undone.")).toHaveProperty(
        "tagName",
        "STRONG",
      );
      expect(server.sent(SET)).toEqual([]);

      await userEvent.click(within(question).getByRole("button", { name: "Set to Disposed" }));
      expect(await screen.findByText("The status was changed.")).toBeInTheDocument();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(server.sent(SET)).toEqual([{ status: "DISPOSED", reason: "Sold at auction" }]);
    },
  );

  it("refuses a reason of only spaces at its field, and asks nothing", async () => {
    renderForm();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Status" }), "DISPOSED");
    const reason = screen.getByRole("textbox", { name: "Reason" });
    await userEvent.type(reason, "   ");
    await userEvent.click(screen.getByRole("button", { name: "Set status" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(reason).toBeInvalid();
    expect(reason).toHaveAccessibleDescription("Give a reason for the disposal.");
    expect(reason).toHaveFocus();

    await userEvent.type(reason, "sold");
    expect(reason).toBeValid();
    expect(screen.queryByText("Give a reason for the disposal.")).toBeNull();
  });

  it("keeps the unit, the choice and the reason on Keep it", async () => {
    const server = fakeServer({ [SET]: noContent });
    renderForm();
    const question = await askToDispose();
    await userEvent.click(within(question).getByRole("button", { name: "Keep it" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("DISPOSED");
    expect(screen.getByRole("textbox", { name: "Reason" })).toHaveValue("Sold at auction");
    expect(screen.getByRole("button", { name: "Set status" })).toHaveFocus();
    expect(server.sent(SET)).toEqual([]);
  });

  it("sends one disposal for a double press, and stays open while it saves", async () => {
    const server = fakeServer({ [SET]: held().answer });
    renderForm();
    const question = await askToDispose();
    await userEvent.dblClick(within(question).getByRole("button", { name: "Set to Disposed" }));
    await userEvent.keyboard("{Escape}");
    expect(question).toBeInTheDocument();
    expect(server.sent(SET)).toHaveLength(1);
  });

  it("sends no reason at all for a transition that is not a disposal", async () => {
    const server = fakeServer({ [SET]: noContent });
    const user = userEvent.setup();
    renderForm();

    await user.selectOptions(screen.getByRole("combobox", { name: "Status" }), "WORKSHOP");
    await user.click(screen.getByRole("button", { name: "Set status" }));

    expect(await screen.findByText("The status was changed.")).toBeTruthy();
    expect(server.sent(SET)).toEqual([{ status: "WORKSHOP" }]);
  });

  it("shows the open-fitment refusal in the server's own words, in the question and then beside the form", async () => {
    fakeServer({ [SET]: refuse(422, "TY016", TY016_MESSAGE) });
    renderForm();

    const question = await askToDispose();
    await userEvent.click(within(question).getByRole("button", { name: "Set to Disposed" }));
    expect(await within(question).findByRole("alert")).toHaveTextContent(TY016_MESSAGE);
    expect(screen.getAllByRole("alert")).toHaveLength(1);

    await userEvent.click(within(question).getByRole("button", { name: "Keep it" }));
    expect(screen.getByRole("alert")).toHaveTextContent(TY016_MESSAGE);

    await userEvent.click(screen.getByRole("button", { name: "Set status" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the refusal of a status that asks nothing beside the form", async () => {
    fakeServer({ [SET]: refuse(403, "forbidden", "no") });
    renderForm();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Status" }), "PARKED");
    await userEvent.click(screen.getByRole("button", { name: "Set status" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You do not have permission to change this unit's status.",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("follows the unit's status when it changes and sets nothing unchanged", async () => {
    const user = userEvent.setup();
    const client = testQueryClient();
    const { rerender } = render(tree(unit({ id: "u9", status: "ACTIVE" }), client));
    const button = () => screen.getByRole("button", { name: "Set status" });
    const picker = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Status" });

    expect(button()).toBeDisabled();
    await user.selectOptions(picker(), "PARKED");
    expect(button()).toBeEnabled();

    rerender(tree(unit({ id: "u9", status: "PARKED" }), client));
    expect(picker().value).toBe("PARKED");
    expect(button()).toBeDisabled();

    await user.selectOptions(picker(), "DISPOSED");
    rerender(tree(unit({ id: "u9", status: "PARKED" }), client));
    expect(picker().value).toBe("DISPOSED");
  });

  describe("a choice made after a save, before the unit is read again", () => {
    const picker = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Status" });
    const button = () => screen.getByRole("button", { name: "Set status" });

    it("is kept with its reason when the read lands", async () => {
      fakeServer({ [SET]: noContent });
      const user = userEvent.setup();
      const client = testQueryClient();
      const { rerender } = render(tree(unit({ id: "u9", status: "ACTIVE" }), client));

      await user.selectOptions(picker(), "PARKED");
      await user.click(button());
      await screen.findByText("The status was changed.");
      expect(picker().value).toBe("PARKED");
      expect(button()).toBeDisabled();

      await user.selectOptions(picker(), "DISPOSED");
      await user.type(screen.getByRole("textbox", { name: "Reason" }), "Sold at auction");
      rerender(tree(unit({ id: "u9", status: "PARKED" }), client));

      expect(picker().value).toBe("DISPOSED");
      expect(screen.getByRole("textbox", { name: "Reason" })).toHaveValue("Sold at auction");
      expect(button()).toBeEnabled();
    });

    it("may be the status the unit had before", async () => {
      const server = fakeServer({ [SET]: noContent });
      const user = userEvent.setup();
      const client = testQueryClient();
      const { rerender } = render(tree(unit({ id: "u9", status: "ACTIVE" }), client));

      await user.selectOptions(picker(), "PARKED");
      await user.click(button());
      await screen.findByText("The status was changed.");
      await user.selectOptions(picker(), "ACTIVE");
      rerender(tree(unit({ id: "u9", status: "PARKED" }), client));

      expect(picker().value).toBe("ACTIVE");
      await user.click(button());
      await waitFor(() =>
        expect(server.sent(SET)).toEqual([{ status: "PARKED" }, { status: "ACTIVE" }]),
      );
    });
  });

  it("clears the reason of a disposal that was given up, once another status is saved", async () => {
    const server = fakeServer({ [SET]: noContent });
    const user = userEvent.setup();
    renderForm({ status: "ACTIVE" });
    const picker = screen.getByRole("combobox", { name: "Status" });

    await user.selectOptions(picker, "DISPOSED");
    await user.type(screen.getByRole("textbox", { name: "Reason" }), "Sold at auction");
    await user.selectOptions(picker, "PARKED");
    await user.click(screen.getByRole("button", { name: "Set status" }));
    await screen.findByText("The status was changed.");
    expect(server.sent(SET)).toEqual([{ status: "PARKED" }]);
    await user.selectOptions(picker, "DISPOSED");

    expect(screen.getByRole("textbox", { name: "Reason" })).toHaveValue("");
  });

  it("keeps a reason typed before the save, when Disposed is chosen again while it runs", async () => {
    const reply = held();
    const server = fakeServer({ [SET]: reply.answer });
    const user = userEvent.setup();
    renderForm({ status: "ACTIVE" });
    const picker = screen.getByRole("combobox", { name: "Status" });

    await user.selectOptions(picker, "DISPOSED");
    await user.type(screen.getByRole("textbox", { name: "Reason" }), "Sold at auction");
    await user.selectOptions(picker, "PARKED");
    await user.click(screen.getByRole("button", { name: "Set status" }));
    await user.selectOptions(picker, "DISPOSED");
    reply.settle(noContent);

    await screen.findByText("The status was changed.");
    expect(server.sent(SET)).toEqual([{ status: "PARKED" }]);
    expect(picker).toHaveValue("DISPOSED");
    expect(screen.getByRole("textbox", { name: "Reason" })).toHaveValue("Sold at auction");
  });

  it("keeps a choice and a reason entered while the save before them runs", async () => {
    const reply = held();
    fakeServer({ [SET]: reply.answer });
    const user = userEvent.setup();
    renderForm({ status: "ACTIVE" });
    const picker = screen.getByRole("combobox", { name: "Status" });

    await user.selectOptions(picker, "PARKED");
    await user.click(screen.getByRole("button", { name: "Set status" }));
    await user.selectOptions(picker, "DISPOSED");
    await user.type(screen.getByRole("textbox", { name: "Reason" }), "Sold at auction");
    reply.settle(noContent);

    await screen.findByText("The status was changed.");
    expect(picker).toHaveValue("DISPOSED");
    expect(screen.getByRole("textbox", { name: "Reason" })).toHaveValue("Sold at auction");
  });
});
