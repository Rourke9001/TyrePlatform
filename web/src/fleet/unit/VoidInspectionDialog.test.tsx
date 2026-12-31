import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { useVoidInspection } from "./inspections.data";
import { VoidInspectionDialog } from "./VoidInspectionDialog";
import { getDevTenantId } from "../../api/devTenant";
import type { InspectionUnit } from "../../api/inspections";
import { fakeServer, held, noContent, refuse } from "../../test/fakeServer";
import { renderWithActor, testQueryClient, unitInspection } from "../../test/fixtures";
import { keptWhole } from "../../test/keptWhole";
import { said } from "../../test/said";

const TENANT = getDevTenantId() ?? "default";

const UNITS: InspectionUnit[] = [
  { fleetNumber: "HORSE", vehicleId: "h1", inScope: true, addressed: true },
  { fleetNumber: "LINK6", vehicleId: "l6", inScope: true, addressed: false },
  { fleetNumber: "LINK12", vehicleId: null, inScope: false, addressed: false },
];

const VOID = "POST /api/inspections/i1/void";
const ALREADY = refuse(422, "TY019", "this inspection is already voided");

const INSPECTION = unitInspection({
  inspectionId: "i1",
  fleetNumber: "HORSE",
  driver: { id: "d1", displayName: "Melusi" },
});

function OnItsPage({ onClose, onVoided }: { onClose: () => void; onVoided: () => void }) {
  return (
    <VoidInspectionDialog
      onClose={onClose}
      inspection={INSPECTION}
      units={UNITS}
      inspectedAtText="20 Nov 2026 10:03"
      write={useVoidInspection("i1", onVoided)}
      returnTo={{ current: null }}
    />
  );
}

function renderDialog(client = testQueryClient()) {
  const onClose = vi.fn();
  const onVoided = vi.fn();
  const view = renderWithActor(<OnItsPage onClose={onClose} onVoided={onVoided} />, {
    capabilities: ["ViewFleet", "VoidInspection"],
    client,
  });
  return { ...view, onClose, onVoided, client };
}

describe("the void dialog", () => {
  it("IR-UI-009 names the inspection and every unit it read, and says what a void does and does not do", () => {
    renderDialog();
    const dialog = screen.getByRole("dialog", { name: "Void the inspection of HORSE?" });

    expect(keptWhole(dialog)).toEqual(["HORSE", "20 Nov 2026 10:03", "HORSE", "LINK6", "LINK12"]);
    expect(said(dialog)).toEqual([
      "Read on 20 Nov 2026 10:03 by Melusi: HORSE, LINK6 and LINK12.",
      "It stays on record as voided, its readings stop counting, and no new inspection is asked for.",
      "This cannot be undone.",
    ]);
    expect(within(dialog).getByText("This cannot be undone.")).toHaveProperty("tagName", "STRONG");
  });

  it("asks for a reason and sends nothing without one", async () => {
    const server = fakeServer({ [VOID]: noContent });
    const user = userEvent.setup();
    renderDialog();

    await user.type(screen.getByRole("textbox", { name: "Reason" }), "   ");
    await user.click(screen.getByRole("button", { name: "Void inspection" }));

    expect(screen.getByText("Give a reason for the void.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Reason" })).toHaveFocus();
    expect(server.sent(VOID)).toEqual([]);

    await user.keyboard("wrong rig");
    expect(screen.queryByText("Give a reason for the void.")).toBeNull();
  });

  it("names the reason field and keeps the browser's autofill off it", () => {
    renderDialog();
    const reason = screen.getByRole("textbox", { name: "Reason" });
    expect(reason).toHaveAttribute("name", "reason");
    expect(reason).toHaveAttribute("autocomplete", "off");
  });

  it("stops the reason at 200 characters", () => {
    renderDialog();
    expect(screen.getByRole("textbox", { name: "Reason" })).toHaveAttribute("maxLength", "200");
  });

  it("posts the reason, reports the void and marks every read it changes stale", async () => {
    const server = fakeServer({ [VOID]: noContent });
    const client = testQueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const user = userEvent.setup();
    const { onVoided } = renderDialog(client);

    await user.type(screen.getByRole("textbox", { name: "Reason" }), "wrong rig");
    await user.click(screen.getByRole("button", { name: "Void inspection" }));

    await waitFor(() => {
      expect(onVoided).toHaveBeenCalledOnce();
    });
    expect(server.sent(VOID)).toEqual([{ reason: "wrong rig" }]);
    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toEqual(
      expect.arrayContaining([
        ["unit-inspections"],
        ["unit-inspection"],
        ["unit"],
        ["unit-condition"],
        ["dashboard", TENANT],
        ["spares", TENANT],
        ["exceptions", TENANT],
        ["at-risk", TENANT],
      ]),
    );
    expect(keys).toHaveLength(8);
  });

  it("shows a refusal in the dialog and stays open", async () => {
    fakeServer({ [VOID]: ALREADY });
    const user = userEvent.setup();
    const { onClose, onVoided } = renderDialog();

    await user.type(screen.getByRole("textbox", { name: "Reason" }), "wrong rig");
    await user.click(screen.getByRole("button", { name: "Void inspection" }));

    expect(
      await within(screen.getByRole("dialog")).findByText("this inspection is already voided"),
    ).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(onVoided).not.toHaveBeenCalled();
  });

  it("marks every read a void changes stale on a TY019 refusal, and none on another", async () => {
    fakeServer({ [VOID]: [ALREADY, refuse(404, "not_found", "no such inspection")] });
    const client = testQueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const user = userEvent.setup();
    const { onVoided } = renderDialog(client);

    await user.type(screen.getByRole("textbox", { name: "Reason" }), "wrong rig");
    await user.click(screen.getByRole("button", { name: "Void inspection" }));
    await screen.findByText("this inspection is already voided");

    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toEqual(
      expect.arrayContaining([
        ["unit-inspections"],
        ["unit-inspection"],
        ["unit"],
        ["unit-condition"],
        ["dashboard", TENANT],
        ["spares", TENANT],
        ["exceptions", TENANT],
        ["at-risk", TENANT],
      ]),
    );
    expect(keys).toHaveLength(8);
    expect(onVoided).not.toHaveBeenCalled();

    invalidate.mockClear();
    await user.click(screen.getByRole("button", { name: "Void inspection" }));
    await screen.findByText("no such inspection");
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("sends the whole of the longest accented reason the form allows, and shows a refusal", async () => {
    const server = fakeServer({ [VOID]: ALREADY });
    const user = userEvent.setup();
    renderDialog();

    const reason = "é".repeat(200);
    await user.click(screen.getByRole("textbox", { name: "Reason" }));
    await user.paste(reason);
    await user.click(screen.getByRole("button", { name: "Void inspection" }));

    expect(await screen.findByText("this inspection is already voided")).toBeInTheDocument();
    expect(server.sent(VOID)).toEqual([{ reason }]);
  });

  it("takes no more words while it saves, and takes them again after a refusal", async () => {
    const reply = held();
    const server = fakeServer({ [VOID]: reply.answer });
    const user = userEvent.setup();
    renderDialog();
    const reason = screen.getByRole("textbox", { name: "Reason" });
    await user.type(reason, "wrong");
    await user.click(screen.getByRole("button", { name: "Void inspection" }));
    await waitFor(() => expect(server.sent(VOID)).toHaveLength(1));
    await user.type(reason, " rig");
    expect(reason).toHaveValue("wrong");

    reply.settle(refuse(404, "not_found", "no such inspection"));
    await screen.findByRole("alert");
    await user.type(reason, " rig");
    expect(reason).toHaveValue("wrong rig");
    expect(server.sent(VOID)).toEqual([{ reason: "wrong" }]);
  });

  it("holds the dialog open while the void is pending, and sends one", async () => {
    const server = fakeServer({ [VOID]: held().answer });
    const user = userEvent.setup();
    const { onClose } = renderDialog();

    await user.type(screen.getByRole("textbox", { name: "Reason" }), "wrong rig");
    const confirm = screen.getByRole("button", { name: "Void inspection" });
    await user.click(confirm);

    await waitFor(() => {
      expect(confirm).toHaveAttribute("aria-busy", "true");
    });
    expect(screen.getByRole("button", { name: "Keep it" })).toBeDisabled();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(confirm);

    expect(onClose).not.toHaveBeenCalled();
    expect(server.sent(VOID)).toHaveLength(1);
  });
});
