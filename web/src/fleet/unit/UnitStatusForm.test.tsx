import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import { UnitStatusForm } from "./UnitStatusForm";
import { ActorContext } from "../../auth/actorContext";
import type { Unit } from "../../api/units";
import { deferred } from "../../test/deferred";
import {
  requestedUrl,
  respond,
  respondNoContent,
  sentBody,
  signedInAs,
  testQueryClient,
  unit,
} from "../../test/fixtures";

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
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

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

  it("sends the status and its reason", async () => {
    vi.mocked(fetch).mockResolvedValue(respondNoContent());
    const user = userEvent.setup();
    renderForm();

    await user.selectOptions(screen.getByRole("combobox", { name: "Status" }), "DISPOSED");
    await user.type(screen.getByRole("textbox", { name: "Reason" }), "Sold at auction");
    await user.click(screen.getByRole("button", { name: "Set status" }));

    await waitFor(() => {
      expect(vi.mocked(fetch).mock.calls.length).toBe(1);
    });
    expect(requestedUrl(vi.mocked(fetch).mock.calls[0][0])).toBe("/api/vehicles/u9/status");
    expect(sentBody(0)).toEqual({ status: "DISPOSED", reason: "Sold at auction" });
    expect(await screen.findByText("The status was changed.")).toBeTruthy();
  });

  it("sends no reason at all for a transition that is not a disposal", async () => {
    vi.mocked(fetch).mockResolvedValue(respondNoContent());
    const user = userEvent.setup();
    renderForm();

    await user.selectOptions(screen.getByRole("combobox", { name: "Status" }), "WORKSHOP");
    await user.click(screen.getByRole("button", { name: "Set status" }));

    await waitFor(() => {
      expect(vi.mocked(fetch).mock.calls.length).toBe(1);
    });
    expect(sentBody(0)).toEqual({ status: "WORKSHOP" });
    expect(await screen.findByText("The status was changed.")).toBeTruthy();
  });

  it("shows the open-fitment refusal in the server's own words", async () => {
    vi.mocked(fetch).mockResolvedValue(respond(422, { code: "TY016", message: TY016_MESSAGE }));
    const user = userEvent.setup();
    renderForm();

    await user.selectOptions(screen.getByRole("combobox", { name: "Status" }), "DISPOSED");
    await user.type(screen.getByRole("textbox", { name: "Reason" }), "Sold at auction");
    await user.click(screen.getByRole("button", { name: "Set status" }));

    expect((await screen.findByRole("alert")).textContent).toBe(TY016_MESSAGE);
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
      vi.mocked(fetch).mockResolvedValue(respondNoContent());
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
      vi.mocked(fetch).mockImplementation(() => Promise.resolve(respondNoContent()));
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
      await waitFor(() => expect(vi.mocked(fetch).mock.calls).toHaveLength(2));
      expect(sentBody(1)).toEqual({ status: "ACTIVE" });
    });
  });

  it("clears the reason of a disposal that was given up, once another status is saved", async () => {
    vi.mocked(fetch).mockResolvedValue(respondNoContent());
    const user = userEvent.setup();
    renderForm({ status: "ACTIVE" });
    const picker = screen.getByRole("combobox", { name: "Status" });

    await user.selectOptions(picker, "DISPOSED");
    await user.type(screen.getByRole("textbox", { name: "Reason" }), "Sold at auction");
    await user.selectOptions(picker, "PARKED");
    await user.click(screen.getByRole("button", { name: "Set status" }));
    await screen.findByText("The status was changed.");
    expect(sentBody(0)).toEqual({ status: "PARKED" });
    await user.selectOptions(picker, "DISPOSED");

    expect(screen.getByRole("textbox", { name: "Reason" })).toHaveValue("");
  });

  it("keeps a reason typed before the save, when Disposed is chosen again while it runs", async () => {
    const answer = deferred<Response>();
    vi.mocked(fetch).mockReturnValue(answer.promise);
    const user = userEvent.setup();
    renderForm({ status: "ACTIVE" });
    const picker = screen.getByRole("combobox", { name: "Status" });

    await user.selectOptions(picker, "DISPOSED");
    await user.type(screen.getByRole("textbox", { name: "Reason" }), "Sold at auction");
    await user.selectOptions(picker, "PARKED");
    await user.click(screen.getByRole("button", { name: "Set status" }));
    await user.selectOptions(picker, "DISPOSED");
    answer.resolve(respondNoContent());

    await screen.findByText("The status was changed.");
    expect(sentBody(0)).toEqual({ status: "PARKED" });
    expect(picker).toHaveValue("DISPOSED");
    expect(screen.getByRole("textbox", { name: "Reason" })).toHaveValue("Sold at auction");
  });

  it("keeps a choice and a reason entered while the save before them runs", async () => {
    const answer = deferred<Response>();
    vi.mocked(fetch).mockReturnValue(answer.promise);
    const user = userEvent.setup();
    renderForm({ status: "ACTIVE" });
    const picker = screen.getByRole("combobox", { name: "Status" });

    await user.selectOptions(picker, "PARKED");
    await user.click(screen.getByRole("button", { name: "Set status" }));
    await user.selectOptions(picker, "DISPOSED");
    await user.type(screen.getByRole("textbox", { name: "Reason" }), "Sold at auction");
    answer.resolve(respondNoContent());

    await screen.findByText("The status was changed.");
    expect(picker).toHaveValue("DISPOSED");
    expect(screen.getByRole("textbox", { name: "Reason" })).toHaveValue("Sold at auction");
  });
});
