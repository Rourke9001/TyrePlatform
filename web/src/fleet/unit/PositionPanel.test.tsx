import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi, beforeEach, afterEach } from "vitest";

import type { PositionState } from "./condition.view";
import { PositionPanel } from "./PositionPanel";
import {
  exceptionsKey,
  onboardingProgressKey,
  openFitmentsKey,
  unitConditionKey,
  vehiclesKey,
} from "./queryKeys";
import { ActorContext } from "../../auth/actorContext";
import { getDevTenantId } from "../../api/devTenant";
import type { UnitInspection } from "../../api/inspections";
import type { LastReading, Unit, UnitPosition } from "../../api/units";
import { PageReads } from "../../office/PageReads";
import {
  inspectionReading,
  lastReading,
  openFitment,
  registerTyre,
  renderWithActor,
  requestedUrl,
  respond,
  respondNoContent,
  sentBody,
  signedInAs,
  testQueryClient,
  unit,
  unitInspection,
  unitPosition,
} from "../../test/fixtures";

const STOCK = [
  registerTyre({ id: "t7", displayCode: "TY007" }),
  registerTyre({ id: "t8", displayCode: "TY008", state: "FITTED" }),
];

function renderPanel(
  position: UnitPosition,
  overrides: Partial<Unit> = {},
  capabilities: string[] = ["ManageAssets", "ViewFleet"],
) {
  const u = unit({ ...overrides, positions: [position] });
  return renderWithActor(<PositionPanel unit={u} position={position} />, { capabilities });
}

function stubFetch(fitResponse: unknown = { fitmentId: "f9", warnings: [] }) {
  vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => {
    const url = requestedUrl(input);
    if (url.startsWith("/api/tyres")) return Promise.resolve(respond(200, { tyres: STOCK }));
    if (url.endsWith("/remove")) return Promise.resolve(respondNoContent());
    if (url.endsWith("/fitments")) return Promise.resolve(respond(201, fitResponse));
    throw new Error(`unstubbed ${url}`);
  });
}

describe("a position panel", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("offers a fit for an empty position and a removal for an occupied one", async () => {
    stubFetch();
    const { unmount } = renderPanel(unitPosition({ id: "p1", code: "POS1" }));
    expect(await screen.findByRole("combobox", { name: "Tyre" })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Reason" })).toBeNull();
    unmount();

    renderPanel(unitPosition({ id: "p2", code: "POS2", fitment: openFitment() }));
    expect(await screen.findByRole("combobox", { name: "Reason" })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Tyre" })).toBeNull();
  });

  it("offers only tyres the register holds in stock", async () => {
    stubFetch();
    renderPanel(unitPosition({ id: "p1" }));
    const picker = await screen.findByRole("combobox", { name: "Tyre" });
    expect(await within(picker).findByRole("option", { name: "TY007" })).toBeTruthy();
    expect(within(picker).queryByRole("option", { name: "TY008" })).toBeNull();
  });

  describe("what was typed for a tyre", () => {
    const NEXT = registerTyre({ id: "t9", displayCode: "TY009" });
    const picker = () => screen.getByRole("combobox", { name: "Tyre" });
    const tread = () => screen.getByLabelText("Tread (mm)");
    const press = () => userEvent.click(screen.getByRole("button", { name: "Fit tyre" }));
    const fits = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST");

    async function openFit(inStock: typeof STOCK) {
      stubFetch();
      const client = testQueryClient();
      const stockIs = (tyres: typeof STOCK) => {
        const answer = vi.mocked(fetch).getMockImplementation()!;
        vi.mocked(fetch).mockImplementation((input, init) =>
          requestedUrl(input).startsWith("/api/tyres")
            ? Promise.resolve(respond(200, { tyres }))
            : answer(input, init),
        );
        return act(() => client.invalidateQueries());
      };
      await stockIs(inStock);
      const u = unit({ positions: [unitPosition({ id: "p1" })], hasOdometer: true });
      const capabilities = ["ManageAssets", "ViewFleet"];
      renderWithActor(<PositionPanel unit={u} position={u.positions[0]} />, {
        capabilities,
        client,
      });
      await screen.findByRole("option", { name: "TY007" });
      return { stockIs, client };
    }

    async function typeFor(tyreId: string, mm: string) {
      await userEvent.selectOptions(picker(), tyreId);
      await userEvent.type(tread(), mm);
      await userEvent.click(screen.getByRole("radio", { name: "Mark outboard" }));
      await userEvent.type(screen.getByLabelText("Odometer"), "125000");
    }

    it("stays with a tyre that left stock, which is named and refused, and never goes to the next", async () => {
      const { stockIs } = await openFit([STOCK[0], NEXT]);
      await typeFor("t7", "13.5");
      await stockIs([{ ...STOCK[0], state: "FITTED" }, NEXT]);
      await waitFor(() => expect(picker()).toHaveDisplayValue("TY007 (no longer listed)"));
      await press();
      expect(screen.getByRole("alert").textContent).toBe(
        "TY007 is no longer listed in stock. Choose another tyre, enter its tread and say where its mark is.",
      );
      expect(fits()).toEqual([]);
      expect(tread()).toHaveValue("13.5");

      await userEvent.selectOptions(picker(), "t9");
      expect(tread()).toHaveValue("");
      expect(screen.getByLabelText("Odometer")).toHaveValue("125000");
      await userEvent.type(tread(), "18");
      await userEvent.click(screen.getByRole("radio", { name: "Mark inboard" }));
      await press();
      await waitFor(() => expect(fits()).toHaveLength(1));
      expect(JSON.parse(fits()[0][1]?.body as string)).toMatchObject({
        tyreId: "t9",
        treadMm: "18",
        mountOrientation: "MARK_INBOARD",
        odometer: 125000,
      });
      await waitFor(() => expect(picker()).toHaveValue(""));
      expect(tread()).toHaveValue("");
    });

    it("is refused in the window, at each press", async () => {
      const shown = vi.spyOn(Element.prototype, "scrollIntoView");
      onTestFinished(() => shown.mockRestore());
      const { stockIs } = await openFit([STOCK[0], NEXT]);
      await typeFor("t7", "13.5");
      await stockIs([NEXT]);
      await waitFor(() => expect(picker()).toHaveDisplayValue("TY007 (no longer listed)"));
      shown.mockClear();
      await press();
      await press();
      const alert = screen.getByRole("alert");
      expect(shown.mock.contexts).toEqual([alert, alert]);
    });

    it("is not called out of stock when the stock may no longer be read", async () => {
      const { client } = await openFit([STOCK[0], NEXT]);
      await typeFor("t7", "13.5");
      vi.mocked(fetch).mockResolvedValue(respond(403, { code: "forbidden", message: "no" }));
      await act(() => client.invalidateQueries());
      await waitFor(() => expect(screen.getByRole("button", { name: "Fit tyre" })).toBeDisabled());
      fireEvent.submit(tread().closest("form")!);
      expect(screen.queryByText(/no longer listed/)).toBeNull();
      expect(tread()).toHaveValue("13.5");
    });

    it("goes when another tyre in stock is chosen", async () => {
      await openFit([STOCK[0], NEXT]);
      await typeFor("t7", "13.5");
      await userEvent.selectOptions(picker(), "t9");
      expect(tread()).toHaveValue("");
    });

    it.each([
      ["at once", ["t9"]],
      ["after no tyre was chosen", ["", "t9"]],
    ])(
      "asks where the mark of the next tyre is, chosen %s, and stores nothing before",
      async (_, picks) => {
        await openFit([STOCK[0], NEXT]);
        await typeFor("t7", "13.5");
        for (const tyreId of picks) await userEvent.selectOptions(picker(), tyreId);
        await userEvent.type(tread(), "18");
        await press();
        expect(fits()).toEqual([]);
        expect(screen.queryByRole("radio", { checked: true })).toBeNull();
        expect(screen.getByRole("alert").textContent).toBe(
          "Say where the mark of TY009 is: outboard, inboard or unknown.",
        );
        expect(screen.getByRole("radio", { name: "Mark outboard" })).toHaveFocus();
        await userEvent.click(screen.getByRole("radio", { name: "Unknown" }));
        await press();
        await waitFor(() => expect(fits()).toHaveLength(1));
        expect(JSON.parse(fits()[0][1]?.body as string)).toMatchObject({
          tyreId: "t9",
          treadMm: "18",
          mountOrientation: "UNKNOWN",
        });
      },
    );

    it("asks about the next tyre alone, once the server has refused the first", async () => {
      await openFit([STOCK[0], NEXT]);
      await typeFor("t7", "13.5");
      const reads = vi.mocked(fetch).getMockImplementation()!;
      const said = "this tyre is FITTED on SBX-H03 position 6; remove it before fitting it again";
      vi.mocked(fetch).mockImplementation((input, init) =>
        init?.method === "POST"
          ? Promise.resolve(respond(409, { code: "tyre_already_fitted", message: said }))
          : reads(input, init),
      );
      await press();
      expect(await screen.findByText(said)).toBeInTheDocument();
      await userEvent.selectOptions(picker(), "t9");
      await userEvent.type(tread(), "18");
      await press();
      expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([
        "Say where the mark of TY009 is: outboard, inboard or unknown.",
      ]);
    });

    it("leaves the way round unknown for the next tyre when nobody had said it", async () => {
      await openFit([STOCK[0], NEXT]);
      await userEvent.selectOptions(picker(), "t7");
      await userEvent.selectOptions(picker(), "t9");
      expect(screen.getByRole("radio", { name: "Unknown" })).toBeChecked();
    });

    it("stays when it was typed before a tyre was chosen", async () => {
      await openFit([STOCK[0], NEXT]);
      await userEvent.type(tread(), "13.5");
      await userEvent.click(screen.getByRole("radio", { name: "Mark inboard" }));
      await userEvent.selectOptions(picker(), "t9");
      expect(tread()).toHaveValue("13.5");
      expect(screen.getByRole("radio", { name: "Mark inboard" })).toBeChecked();
    });
  });

  it("asks for an odometer on a unit that has one and never on a unit that does not", async () => {
    stubFetch();
    const { unmount } = renderPanel(unitPosition({ id: "p1" }), { hasOdometer: true });
    const field = await screen.findByRole("textbox", { name: "Odometer" });
    expect(field.hasAttribute("required")).toBe(true);
    unmount();

    renderPanel(unitPosition({ id: "p1" }), { hasOdometer: false, unitKind: "TRAILER" });
    await screen.findByRole("combobox", { name: "Tyre" });
    expect(screen.queryByRole("textbox", { name: "Odometer" })).toBeNull();
  });

  it("asks a removal for an odometer on a unit that has one and never otherwise", async () => {
    stubFetch();
    const occupied = unitPosition({ id: "p2", code: "POS2", fitment: openFitment() });
    const { unmount } = renderPanel(occupied, { hasOdometer: true });
    await screen.findByRole("combobox", { name: "Reason" });
    expect(screen.getByRole("textbox", { name: "Odometer" }).hasAttribute("required")).toBe(true);
    unmount();

    renderPanel(occupied, { hasOdometer: false, unitKind: "TRAILER" });
    await screen.findByRole("combobox", { name: "Reason" });
    expect(screen.queryByRole("textbox", { name: "Odometer" })).toBeNull();
  });

  it.each(["125 000", "125.7", "12a"])(
    "refuses the odometer %s rather than sending a truncated reading",
    async (typed) => {
      stubFetch();
      const user = userEvent.setup();
      renderPanel(unitPosition({ id: "p1", code: "POS1" }), { hasOdometer: true });

      await screen.findByRole("option", { name: "TY007" });
      await user.selectOptions(screen.getByRole("combobox", { name: "Tyre" }), "t7");
      await user.type(screen.getByRole("textbox", { name: "Tread (mm)" }), "15.5");
      await user.type(screen.getByRole("textbox", { name: "Odometer" }), typed);
      await user.click(screen.getByRole("button", { name: "Fit tyre" }));

      expect((await screen.findByRole("alert")).textContent).toContain("digits only");
      expect(vi.mocked(fetch).mock.calls.length).toBe(1);
    },
  );

  it("refuses a malformed odometer on a removal too", async () => {
    stubFetch();
    const user = userEvent.setup();
    renderPanel(
      unitPosition({ id: "p2", code: "POS2", fitment: openFitment({ fitmentId: "f4" }) }),
      {
        hasOdometer: true,
        removalReasons: ["Worn out"],
      },
    );

    await user.selectOptions(await screen.findByRole("combobox", { name: "Reason" }), "Worn out");
    await user.type(screen.getByRole("textbox", { name: "Tread (mm)" }), "4.5");
    await user.type(screen.getByRole("textbox", { name: "Odometer" }), "125 000");
    await user.click(screen.getByRole("button", { name: "Remove tyre" }));

    expect((await screen.findByRole("alert")).textContent).toContain("digits only");
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("refuses a removal with a blank odometer on a unit that has one, without sending it", async () => {
    stubFetch();
    const user = userEvent.setup();
    renderPanel(
      unitPosition({ id: "p2", code: "POS2", fitment: openFitment({ fitmentId: "f4" }) }),
      { hasOdometer: true, removalReasons: ["Worn out"] },
    );

    await user.selectOptions(await screen.findByRole("combobox", { name: "Reason" }), "Worn out");
    await user.type(screen.getByRole("textbox", { name: "Tread (mm)" }), "4.5");
    await user.type(screen.getByRole("textbox", { name: "Odometer" }), "   ");
    await user.click(screen.getByRole("button", { name: "Remove tyre" }));

    expect((await screen.findByRole("alert")).textContent).toContain("Enter the odometer");
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it.each(["15.55", "abc"])("refuses the fit tread %s at its field", async (typed) => {
    stubFetch();
    const user = userEvent.setup();
    renderPanel(unitPosition({ id: "p1", code: "POS1" }), { hasOdometer: false });

    await screen.findByRole("option", { name: "TY007" });
    await user.selectOptions(screen.getByRole("combobox", { name: "Tyre" }), "t7");
    const tread = screen.getByRole("textbox", { name: "Tread (mm)" });
    await user.type(tread, typed);
    await user.click(screen.getByRole("button", { name: "Fit tyre" }));

    expect(tread).toBeInvalid();
    expect(tread).toHaveAccessibleDescription(/depth in millimetres/);
    expect(tread).toHaveFocus();
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });

  it("refuses a removal tread the server would round, at its field", async () => {
    stubFetch();
    const user = userEvent.setup();
    renderPanel(unitPosition({ id: "p2", code: "POS2", fitment: openFitment() }), {
      hasOdometer: false,
      removalReasons: ["Worn out"],
    });

    await user.selectOptions(await screen.findByRole("combobox", { name: "Reason" }), "Worn out");
    const tread = screen.getByRole("textbox", { name: "Tread (mm)" });
    await user.type(tread, "4.55");
    await user.click(screen.getByRole("button", { name: "Remove tyre" }));

    expect(tread).toBeInvalid();
    expect(tread).toHaveAccessibleDescription(/depth in millimetres/);
    expect(tread).toHaveFocus();
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("sends the fit under the server's own field names", async () => {
    stubFetch();
    const user = userEvent.setup();
    renderPanel(unitPosition({ id: "p1", code: "POS1" }), { id: "u9", hasOdometer: true });

    await screen.findByRole("option", { name: "TY007" });
    await user.selectOptions(screen.getByRole("combobox", { name: "Tyre" }), "t7");
    await user.type(screen.getByRole("textbox", { name: "Tread (mm)" }), "15.5");
    await user.click(screen.getByRole("radio", { name: "Mark inboard" }));
    await user.type(screen.getByRole("textbox", { name: "Odometer" }), "123456");
    await user.click(screen.getByRole("button", { name: "Fit tyre" }));

    await waitFor(() => {
      expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(1);
    });
    expect(sentBody(1)).toEqual({
      tyreId: "t7",
      positionId: "p1",
      treadMm: "15.5",
      mountOrientation: "MARK_INBOARD",
      odometer: 123456,
    });
  });

  it("sends UNKNOWN orientation when the radios are never touched", async () => {
    stubFetch();
    const user = userEvent.setup();
    renderPanel(unitPosition({ id: "p1", code: "POS1" }), { id: "u9", hasOdometer: false });

    await screen.findByRole("option", { name: "TY007" });
    await user.selectOptions(screen.getByRole("combobox", { name: "Tyre" }), "t7");
    await user.type(screen.getByRole("textbox", { name: "Tread (mm)" }), "15.5");
    await user.click(screen.getByRole("button", { name: "Fit tyre" }));

    await waitFor(() => {
      expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(1);
    });
    expect(sentBody(1)).toMatchObject({ mountOrientation: "UNKNOWN" });
  });

  it("refuses a fit with a blank odometer on a unit that has one, without sending it", async () => {
    stubFetch();
    const user = userEvent.setup();
    renderPanel(unitPosition({ id: "p1", code: "POS1" }), { hasOdometer: true });

    await screen.findByRole("option", { name: "TY007" });
    await user.selectOptions(screen.getByRole("combobox", { name: "Tyre" }), "t7");
    await user.type(screen.getByRole("textbox", { name: "Tread (mm)" }), "15.5");
    await user.type(screen.getByRole("textbox", { name: "Odometer" }), "   ");
    await user.click(screen.getByRole("button", { name: "Fit tyre" }));

    expect((await screen.findByRole("alert")).textContent).toContain("Enter the odometer");
    expect(vi.mocked(fetch).mock.calls.length).toBe(1);
  });

  it("clears the removal form's fields when the occupied fitment changes under it", async () => {
    stubFetch();
    const user = userEvent.setup();
    const client = testQueryClient();
    const f1 = unitPosition({
      id: "p2",
      code: "POS2",
      fitment: openFitment({ fitmentId: "f1", displayCode: "TY001" }),
    });
    const u = unit({ hasOdometer: true, removalReasons: ["Worn out"], positions: [f1] });
    const tree = (position: UnitPosition) => (
      <ActorContext.Provider value={signedInAs({ capabilities: ["ManageAssets"] })}>
        <QueryClientProvider client={client}>
          <PageReads>
            <PositionPanel unit={u} position={position} />
          </PageReads>
        </QueryClientProvider>
      </ActorContext.Provider>
    );
    const { rerender } = render(tree(f1));

    await user.selectOptions(await screen.findByRole("combobox", { name: "Reason" }), "Worn out");
    await user.type(screen.getByRole("textbox", { name: "Tread (mm)" }), "4.5");
    await user.type(screen.getByRole("textbox", { name: "Odometer" }), "123456");

    const f2 = unitPosition({
      id: "p2",
      code: "POS2",
      fitment: openFitment({ fitmentId: "f2", displayCode: "TY002" }),
    });
    rerender(tree(f2));

    expect(screen.getByRole("combobox", { name: "Reason" })).toHaveValue("");
    expect(screen.getByRole("textbox", { name: "Tread (mm)" })).toHaveValue("");
    expect(screen.getByRole("textbox", { name: "Odometer" })).toHaveValue("");
  });

  it("shows a fit's warnings as status text, never as a refusal", async () => {
    stubFetch({
      fitmentId: "f9",
      warnings: [{ code: "dual_mate_tread_gap", message: "Its dual mate is 4.0 mm shallower." }],
    });
    const user = userEvent.setup();
    renderPanel(unitPosition({ id: "p1" }), { hasOdometer: false });

    await screen.findByRole("option", { name: "TY007" });
    await user.selectOptions(screen.getByRole("combobox", { name: "Tyre" }), "t7");
    await user.type(screen.getByRole("textbox", { name: "Tread (mm)" }), "15.5");
    await user.click(screen.getByRole("button", { name: "Fit tyre" }));

    const warnings = await screen.findByRole("status", { name: "Warnings" });
    expect(within(warnings).getByText("Its dual mate is 4.0 mm shallower.")).toBeTruthy();
    expect(warnings.closest('[role="alert"]')).toBeNull();
  });

  it("renders no warning list at all when the fit raised none", async () => {
    stubFetch();
    const user = userEvent.setup();
    renderPanel(unitPosition({ id: "p1", code: "POS1" }), { hasOdometer: false });

    await screen.findByRole("option", { name: "TY007" });
    await user.selectOptions(screen.getByRole("combobox", { name: "Tyre" }), "t7");
    await user.type(screen.getByRole("textbox", { name: "Tread (mm)" }), "15.5");
    await user.click(screen.getByRole("button", { name: "Fit tyre" }));

    await screen.findByText("TY007 was fitted to POS1.");
    expect(screen.queryAllByRole("status", { name: "Warnings" })).toHaveLength(0);
  });

  it("offers the tenant's own removal reasons and sends the removal", async () => {
    stubFetch();
    const user = userEvent.setup();
    renderPanel(
      unitPosition({ id: "p2", code: "POS2", fitment: openFitment({ fitmentId: "f4" }) }),
      {
        hasOdometer: false,
        removalReasons: ["Worn out", "Sidewall damage"],
      },
    );

    const reason = await screen.findByRole("combobox", { name: "Reason" });
    expect(within(reason).getByRole("option", { name: "Sidewall damage" })).toBeTruthy();
    await user.selectOptions(reason, "Sidewall damage");
    await user.type(screen.getByRole("textbox", { name: "Tread (mm)" }), "4.5");
    await user.click(screen.getByRole("button", { name: "Remove tyre" }));

    await waitFor(() => {
      expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(0);
    });
    const last = vi.mocked(fetch).mock.calls.length - 1;
    expect(requestedUrl(vi.mocked(fetch).mock.calls[last][0])).toBe("/api/fitments/f4/remove");
    expect(sentBody(last)).toEqual({ reason: "Sidewall damage", treadMm: "4.5" });
  });

  it("offers each removal reason in the tenant's words", async () => {
    stubFetch();
    renderPanel(
      unitPosition({ id: "p2", code: "POS2", fitment: openFitment({ fitmentId: "f4" }) }),
      {
        hasOdometer: false,
        removalReasons: ["damage", "puncture"],
        removalReasonLabels: { damage: "Damage" },
      },
    );

    const reason = await screen.findByRole("combobox", { name: "Reason" });
    const damage = within(reason).getByRole("option", { name: "Damage" });
    expect(damage.getAttribute("value")).toBe("damage");
    const puncture = within(reason).getByRole("option", { name: "puncture" });
    expect(puncture.getAttribute("value")).toBe("puncture");
  });

  it("replaces the fit's confirmation with the removal's rather than showing both", async () => {
    stubFetch({
      fitmentId: "f4",
      warnings: [{ code: "dual_mate_tread_gap", message: "Its dual mate is 4.0 mm shallower." }],
    });
    const user = userEvent.setup();
    const empty = unitPosition({ id: "p1", code: "POS1" });
    const u = unit({ hasOdometer: false, removalReasons: ["Worn out"], positions: [empty] });
    const tree = (position: UnitPosition) => (
      <ActorContext.Provider value={signedInAs({ capabilities: ["ManageAssets"] })}>
        <QueryClientProvider client={client}>
          <PageReads>
            <PositionPanel unit={u} position={position} />
          </PageReads>
        </QueryClientProvider>
      </ActorContext.Provider>
    );
    const client = testQueryClient();
    const { rerender } = render(tree(empty));

    await screen.findByRole("option", { name: "TY007" });
    await user.selectOptions(screen.getByRole("combobox", { name: "Tyre" }), "t7");
    await user.type(screen.getByRole("textbox", { name: "Tread (mm)" }), "15.5");
    await user.click(screen.getByRole("button", { name: "Fit tyre" }));
    await screen.findByText("TY007 was fitted to POS1.");
    expect(screen.getByRole("status", { name: "Warnings" })).toBeTruthy();

    const occupied = unitPosition({
      id: "p1",
      code: "POS1",
      fitment: openFitment({ fitmentId: "f4", displayCode: "TY007" }),
    });
    rerender(tree(occupied));

    await user.selectOptions(screen.getByRole("combobox", { name: "Reason" }), "Worn out");
    await user.type(screen.getByRole("textbox", { name: "Tread (mm)" }), "4.5");
    await user.click(screen.getByRole("button", { name: "Remove tyre" }));

    await screen.findByText("TY007 was removed from POS1.");
    expect(screen.queryByText("TY007 was fitted to POS1.")).toBeNull();
    expect(screen.queryAllByRole("status", { name: "Warnings" })).toHaveLength(0);
  });

  it("invalidates the fleet-wide fitments list its fit makes stale", async () => {
    stubFetch();
    const user = userEvent.setup();
    const client = testQueryClient();
    const key = openFitmentsKey(getDevTenantId() ?? "default");
    client.setQueryData(key, []);
    const position = unitPosition({ id: "p1", code: "POS1" });

    render(
      <ActorContext.Provider value={signedInAs({ capabilities: ["ManageAssets"] })}>
        <QueryClientProvider client={client}>
          <PageReads>
            <PositionPanel
              unit={unit({ hasOdometer: false, positions: [position] })}
              position={position}
            />
          </PageReads>
        </QueryClientProvider>
      </ActorContext.Provider>,
    );

    await screen.findByRole("option", { name: "TY007" });
    await user.selectOptions(screen.getByRole("combobox", { name: "Tyre" }), "t7");
    await user.type(screen.getByRole("textbox", { name: "Tread (mm)" }), "15.5");
    await user.click(screen.getByRole("button", { name: "Fit tyre" }));

    await waitFor(() => {
      expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    });
  });

  it("marks the unit list, the wheels' condition and the exceptions stale on a fit and on a removal", async () => {
    stubFetch();
    const user = userEvent.setup();
    const tenantKey = getDevTenantId() ?? "default";
    const keys = [
      vehiclesKey(tenantKey),
      onboardingProgressKey(tenantKey),
      unitConditionKey("u9"),
      exceptionsKey(tenantKey),
    ];
    const seeded = () => {
      const client = testQueryClient();
      for (const key of keys) client.setQueryData(key, []);
      return client;
    };
    const tree = (client: QueryClient, position: UnitPosition) => (
      <ActorContext.Provider value={signedInAs({ capabilities: ["ManageAssets"] })}>
        <QueryClientProvider client={client}>
          <PageReads>
            <PositionPanel
              unit={unit({
                id: "u9",
                hasOdometer: false,
                removalReasons: ["Worn out"],
                positions: [position],
              })}
              position={position}
            />
          </PageReads>
        </QueryClientProvider>
      </ActorContext.Provider>
    );

    const fitClient = seeded();
    const { unmount } = render(tree(fitClient, unitPosition({ id: "p1", code: "POS1" })));
    await screen.findByRole("option", { name: "TY007" });
    await user.selectOptions(screen.getByRole("combobox", { name: "Tyre" }), "t7");
    await user.type(screen.getByRole("textbox", { name: "Tread (mm)" }), "15.5");
    await user.click(screen.getByRole("button", { name: "Fit tyre" }));
    await waitFor(() => {
      for (const key of keys) expect(fitClient.getQueryState(key)?.isInvalidated).toBe(true);
    });
    unmount();

    const removeClient = seeded();
    render(
      tree(
        removeClient,
        unitPosition({ id: "p2", code: "POS2", fitment: openFitment({ fitmentId: "f4" }) }),
      ),
    );
    await user.selectOptions(await screen.findByRole("combobox", { name: "Reason" }), "Worn out");
    await user.type(screen.getByRole("textbox", { name: "Tread (mm)" }), "4.5");
    await user.click(screen.getByRole("button", { name: "Remove tyre" }));
    await waitFor(() => {
      for (const key of keys) expect(removeClient.getQueryState(key)?.isInvalidated).toBe(true);
    });
  });

  it("speaks TY009 on a removal, not the general sentence", async () => {
    const message = "fitment odometer is required for a unit that has one";
    vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => {
      const url = requestedUrl(input);
      if (url.startsWith("/api/tyres")) return Promise.resolve(respond(200, { tyres: STOCK }));
      return Promise.resolve(respond(422, { code: "TY009", message }));
    });
    const user = userEvent.setup();
    renderPanel(
      unitPosition({ id: "p2", code: "POS2", fitment: openFitment({ fitmentId: "f4" }) }),
      { hasOdometer: false, removalReasons: ["Worn out"] },
    );

    await user.selectOptions(await screen.findByRole("combobox", { name: "Reason" }), "Worn out");
    await user.type(screen.getByRole("textbox", { name: "Tread (mm)" }), "4.5");
    await user.click(screen.getByRole("button", { name: "Remove tyre" }));

    expect((await screen.findByRole("alert")).textContent).toBe(message);
  });

  it("refuses a removal odometer below the fitted one, naming the reading to beat", async () => {
    stubFetch();
    const user = userEvent.setup();
    renderPanel(
      unitPosition({
        id: "p2",
        code: "POS2",
        fitment: openFitment({ fitmentId: "f4", fittedOdometer: 100000 }),
      }),
      { hasOdometer: true, removalReasons: ["Worn out"] },
    );

    await user.selectOptions(await screen.findByRole("combobox", { name: "Reason" }), "Worn out");
    await user.type(screen.getByRole("textbox", { name: "Tread (mm)" }), "4.5");
    await user.type(screen.getByRole("textbox", { name: "Odometer" }), "99999");
    await user.click(screen.getByRole("button", { name: "Remove tyre" }));

    expect((await screen.findByRole("alert")).textContent).toContain("100,000");
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("refuses a comma-grouped removal odometer and names the comma", async () => {
    stubFetch();
    const user = userEvent.setup();
    renderPanel(
      unitPosition({
        id: "p2",
        code: "POS2",
        fitment: openFitment({ fitmentId: "f4", fittedOdometer: 100000 }),
      }),
      { hasOdometer: true, removalReasons: ["Worn out"] },
    );

    await user.selectOptions(await screen.findByRole("combobox", { name: "Reason" }), "Worn out");
    await user.type(screen.getByRole("textbox", { name: "Tread (mm)" }), "4.5");
    await user.type(screen.getByRole("textbox", { name: "Odometer" }), "100,500");
    await user.click(screen.getByRole("button", { name: "Remove tyre" }));

    expect((await screen.findByRole("alert")).textContent).toContain("commas");
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("offers the stock in natural code order, not the order the register returned", async () => {
    vi.mocked(fetch).mockImplementation(() =>
      Promise.resolve(
        respond(200, {
          tyres: [
            { ...STOCK[0], id: "a", displayCode: "TY10" },
            { ...STOCK[0], id: "b", displayCode: "TY2" },
          ],
        }),
      ),
    );
    renderPanel(unitPosition({ id: "p1" }));

    const picker = await screen.findByRole("combobox", { name: "Tyre" });
    await within(picker).findByRole("option", { name: "TY2" });
    expect(
      within(picker)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Choose…", "TY2", "TY10"]);
  });

  it("says that the stock is loading, and offers Try again when it failed", async () => {
    vi.mocked(fetch).mockImplementation(() => new Promise(() => undefined));
    const { unmount } = renderPanel(unitPosition({ id: "p1" }));
    expect(await screen.findByText("Loading the tyres in stock…")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Tyre" })).toBeNull();
    unmount();

    vi.mocked(fetch).mockResolvedValue(respond(500, { code: "internal", message: "boom" }));
    renderPanel(unitPosition({ id: "p1" }));
    expect(await screen.findByText("We could not load the tyres in stock.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("drops the fit's confirmation once another fitment holds the position", async () => {
    stubFetch({ fitmentId: "f9", warnings: [] });
    const user = userEvent.setup();
    const client = testQueryClient();
    const empty = unitPosition({ id: "p1", code: "POS1" });
    const u = unit({ hasOdometer: false, positions: [empty] });
    const tree = (position: UnitPosition) => (
      <ActorContext.Provider value={signedInAs({ capabilities: ["ManageAssets"] })}>
        <QueryClientProvider client={client}>
          <PageReads>
            <PositionPanel unit={u} position={position} />
          </PageReads>
        </QueryClientProvider>
      </ActorContext.Provider>
    );
    const { rerender } = render(tree(empty));

    await screen.findByRole("option", { name: "TY007" });
    await user.selectOptions(screen.getByRole("combobox", { name: "Tyre" }), "t7");
    await user.type(screen.getByRole("textbox", { name: "Tread (mm)" }), "15.5");
    await user.click(screen.getByRole("button", { name: "Fit tyre" }));
    await screen.findByText("TY007 was fitted to POS1.");

    rerender(
      tree(
        unitPosition({
          id: "p1",
          code: "POS1",
          fitment: openFitment({ fitmentId: "f11", displayCode: "TY050" }),
        }),
      ),
    );

    expect(screen.queryByText("TY007 was fitted to POS1.")).toBeNull();
  });

  it("names every field on screen, not only to a screen reader", async () => {
    stubFetch();
    const { unmount } = renderPanel(unitPosition({ id: "p1" }), { hasOdometer: true });
    await screen.findByRole("combobox", { name: "Tyre" });
    for (const [role, name] of [
      ["combobox", "Tyre"],
      ["textbox", "Tread (mm)"],
      ["textbox", "Odometer"],
    ]) {
      const field = screen.getByRole(role, { name });
      expect(document.querySelector(`label[for="${field.id}"]`)?.textContent).toBe(name);
    }
    unmount();

    renderPanel(unitPosition({ id: "p2", code: "POS2", fitment: openFitment() }), {
      hasOdometer: true,
      removalReasons: ["Worn out"],
    });
    await screen.findByRole("combobox", { name: "Reason" });
    for (const [role, name] of [
      ["combobox", "Reason"],
      ["textbox", "Tread (mm)"],
      ["textbox", "Odometer"],
    ]) {
      const field = screen.getByRole(role, { name });
      expect(document.querySelector(`label[for="${field.id}"]`)?.textContent).toBe(name);
    }
  });

  it("shows the occupant but no write form to a reader who cannot manage assets", async () => {
    stubFetch();
    renderPanel(
      unitPosition({ id: "p2", code: "POS2", fitment: openFitment({ displayCode: "TY100" }) }),
      {},
      ["ViewFleet"],
    );

    expect(await screen.findByText("TY100")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Reason" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove tyre" })).toBeNull();
  });

  it("shows the last tread with the source it came from", () => {
    const lastTread = () =>
      screen.getByText("Last tread", { selector: "dt" }).nextElementSibling?.textContent;
    const panel = (lastTreadMm: string | null, lastTreadSource: string | null) =>
      renderPanel(
        unitPosition({
          id: "p2",
          code: "POS2",
          fitment: openFitment({
            lastTreadMm,
            lastTreadSource,
            lastTreadAgeDays: lastTreadMm === null ? null : 3,
          }),
        }),
        {},
        ["ViewFleet"],
      );

    const reading = panel("11.0", "READING");
    expect(lastTread()).toBe("11.0 mm (inspection reading, 3 days ago)");
    reading.unmount();

    const audit = panel("14.0", "AUDIT");
    expect(lastTread()).toBe("14.0 mm (measured outside an inspection, 3 days ago)");
    audit.unmount();

    panel(null, null);
    expect(lastTread()).toBe("—");
  });
});

describe("a position panel's tread age", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("the last tread shows its age", async () => {
    stubFetch();
    renderPanel(
      unitPosition({ id: "p1", code: "POS1", fitment: openFitment({ lastTreadAgeDays: 3 }) }),
    );
    expect(await screen.findByText("12.0 mm (inspection reading, 3 days ago)")).toBeInTheDocument();
  });
});
describe("a position panel's latest reading", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    stubFetch();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const LATEST = unitInspection({ inspectionId: "i1", ageDays: 3 });
  const FITTED = unitPosition({
    id: "p2",
    code: "POS2",
    fitment: openFitment({ tyreId: "t1" }),
  });

  const READING = inspectionReading({ positionId: "p2", positionCode: "POS2" });

  function renderLatest(
    position: UnitPosition,
    state: Partial<PositionState> & Pick<PositionState, "condition" | "why">,
    latest: UnitInspection | null = LATEST,
  ) {
    const u = unit({ id: "u9", positions: [position] });
    return renderWithActor(
      <PositionPanel
        unit={u}
        position={position}
        state={{
          note: null,
          reading: null,
          openProblems: [],
          lastReadingProblems: [],
          ...state,
        }}
        latest={latest}
      />,
      { capabilities: ["ViewFleet"], withRouter: true },
    );
  }

  const lastSet = () => screen.queryByRole("group", { name: "Last tread readings" });

  it("writes the readings with the lowest marked, the pressure against its target, the age, the rules and a link", async () => {
    const { container } = renderLatest(FITTED, {
      condition: "limit",
      why: "read",
      reading: READING,
      openProblems: ["Dangerously under-inflated: Critical"],
    });

    expect(await screen.findByText("780 of 800 kPa, cold")).toBeInTheDocument();
    expect(container).toHaveTextContent("Outer 5.0, centre 4.0 lowest, inner 4.0 mm lowest");
    expect(screen.getByText("Read 3 days ago")).toBeInTheDocument();
    expect(screen.getByText("Dangerously under-inflated: Critical")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the inspection" }).getAttribute("href")).toBe(
      "/fleet/units/u9/inspections/i1",
    );
  });

  const LAST = lastReading({ readingId: "r-p2" });

  function lastRead(reading: LastReading | null) {
    return unitPosition({
      id: "p2",
      code: "POS2",
      fitment: openFitment({ tyreId: "t1", lastReading: reading }),
    });
  }

  it("writes the last tread's set once when the latest inspection read it", async () => {
    const { container } = renderLatest(lastRead(LAST), {
      condition: "ok",
      why: "read",
      reading: READING,
    });
    expect(await screen.findByText("Read 3 days ago")).toBeInTheDocument();
    expect(container).toHaveTextContent("Outer 5.0, centre 4.0 lowest, inner 4.0 mm lowest");
    expect(lastSet()).toBeNull();
  });

  const SKIPPED = "Not read on 20 Nov 2026. Last read on 16 Nov 2026, 5.0 mm.";
  const TREAD_LINE = "Tread below removal threshold: Critical, 5.0 mm on 16 Nov 2026";

  it("keeps a skipped tyre's open problem, with the whole set of its last reading", async () => {
    const { container } = renderLatest(lastRead(LAST), {
      condition: "limit",
      why: "not-read",
      note: SKIPPED,
      openProblems: [TREAD_LINE],
    });
    expect(await screen.findByText(SKIPPED)).toBeInTheDocument();
    expect(screen.getByText(TREAD_LINE)).toBeInTheDocument();
    expect(lastSet()).toHaveTextContent("Outer 6.0, centre 5.5, inner 5.0 mm lowest");
    expect(container.querySelectorAll(".unit-latest")).toHaveLength(2);
    expect(screen.getByRole("link", { name: "Open the inspection" })).toBeInTheDocument();
  });

  const NOTHING_OPEN = "No open exceptions on this position.";

  it("says that nothing is open on a skipped tyre whose last reading was fine", async () => {
    renderLatest(lastRead(LAST), { condition: "ok", why: "not-read", note: SKIPPED });
    expect(await screen.findByText(NOTHING_OPEN)).toBeInTheDocument();
  });

  const LAST_READING_COLOURS =
    "No open exceptions on this position. This tyre has the colour of its last reading:";
  const ALSO_SHOWS = "The last reading also shows:";

  it.each([
    { name: "nothing open", openProblems: [], lead: LAST_READING_COLOURS },
    { name: "another problem open", openProblems: [TREAD_LINE], lead: ALSO_SHOWS },
  ])("says why the wheel has its colour: $name", async ({ openProblems, lead }) => {
    const line =
      "Pressure dangerously under: Critical, 40% of target on 16 Nov 2026, closed by hand";
    renderLatest(lastRead(LAST), {
      condition: "limit",
      why: "not-read",
      note: SKIPPED,
      openProblems,
      lastReadingProblems: [line],
    });
    expect(await screen.findByText(lead)).toBeInTheDocument();
    const listed = (name: string) =>
      screen.queryAllByRole("list", { name }).map((list) => list.textContent);
    expect(listed("From the last reading")).toEqual([line]);
    expect(listed("Open exceptions")).toEqual(openProblems);
    expect(screen.queryByText(NOTHING_OPEN)).toBeNull();
  });

  it("writes no set for a last tread that is not a reading, and does not call the tyre fine", async () => {
    renderLatest(lastRead(null), { condition: "unread", why: "not-read", note: SKIPPED });
    expect(await screen.findByText(SKIPPED)).toBeInTheDocument();
    expect(lastSet()).toBeNull();
    expect(screen.queryByText(NOTHING_OPEN)).toBeNull();
  });

  it("says that numbered figures of the latest inspection are the tread", async () => {
    const { container } = renderLatest(FITTED, {
      condition: "ok",
      why: "read",
      reading: { ...READING, orientationKnown: false },
    });
    expect(await screen.findByText("Read 3 days ago")).toBeInTheDocument();
    expect(container).toHaveTextContent(
      "Tread Reading 1: 5.0, Reading 2: 4.0 lowest, Reading 3: 4.0 mm lowest",
    );
  });

  it("numbers the last tread's set where the side was not recorded", async () => {
    renderLatest(lastRead({ ...LAST, orientationKnown: false }), {
      condition: "ok",
      why: "not-read",
    });
    expect(await screen.findByRole("group", { name: "Last tread readings" })).toHaveTextContent(
      /^Last tread readingsReading 1: 6.0, Reading 2: 5.5, Reading 3: 5.0 mm lowest$/,
    );
  });

  it("offers no inspection for a tyre that went on after it", async () => {
    const note = "This tyre has not been read since it was fitted.";
    const { container } = renderLatest(FITTED, { condition: "unread", why: "fitted-since", note });

    expect(await screen.findByText(note)).toBeInTheDocument();
    expect(container).not.toHaveTextContent("lowest");
    expect(screen.queryByRole("link", { name: "Open the inspection" })).toBeNull();
  });

  it("says that no inspection has read the unit, and still lists an open problem", async () => {
    renderLatest(
      FITTED,
      {
        condition: "limit",
        why: "never",
        openProblems: [TREAD_LINE],
      },
      null,
    );
    expect(await screen.findByText("No inspection has read this unit yet.")).toBeInTheDocument();
    expect(screen.getByText(TREAD_LINE)).toBeInTheDocument();
  });

  it("says that a spare with no tyre on record was reported absent", async () => {
    const note = "Reported absent on 20 Nov 2026.";
    renderLatest(unitPosition({ id: "s1", code: "S", isSpare: true }), {
      condition: "nospare",
      why: "absent",
      note,
    });
    expect(await screen.findByText(note)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the inspection" })).toBeInTheDocument();
  });

  it("says a spare's pressure has no target", async () => {
    renderLatest(
      unitPosition({
        id: "s1",
        code: "S",
        isSpare: true,
        side: null,
        slot: null,
        fitment: openFitment({ tyreId: "t1" }),
      }),
      {
        condition: "ok",
        why: "read",
        reading: inspectionReading({
          positionId: "s1",
          positionCode: "S",
          isSpare: true,
          side: null,
          targetKpa: null,
        }),
      },
    );

    expect(await screen.findByText("780 kPa, cold, no target for a spare")).toBeInTheDocument();
    expect(screen.getByText("No open exceptions on this position.")).toBeInTheDocument();
  });
});

describe("a fit or a removal recorded for an earlier day", () => {
  const WHY = "Why it is recorded late";
  const WHY_REQUIRED = "Say why this movement is recorded for an earlier day.";

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    vi.useFakeTimers({ now: new Date("2026-11-25T10:00:00Z"), toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function writes(suffix: string): number[] {
    return vi
      .mocked(fetch)
      .mock.calls.flatMap((call, index) => (requestedUrl(call[0]).endsWith(suffix) ? [index] : []));
  }

  it("asks a fit for an earlier day why, and sends the day and the reason", async () => {
    stubFetch();
    const user = userEvent.setup();
    renderPanel(unitPosition({ id: "p1", code: "POS1" }), { id: "u9", hasOdometer: false });

    await screen.findByRole("option", { name: "TY007" });
    expect(screen.queryByRole("textbox", { name: WHY })).toBeNull();
    fireEvent.change(screen.getByLabelText("Occurred on"), { target: { value: "2026-11-20" } });
    const why = screen.getByRole("textbox", { name: WHY });
    await user.selectOptions(screen.getByRole("combobox", { name: "Tyre" }), "t7");
    await user.type(screen.getByRole("textbox", { name: "Tread (mm)" }), "15.5");
    await user.type(why, "  ");
    await user.click(screen.getByRole("button", { name: "Fit tyre" }));

    expect((await screen.findByRole("alert")).textContent).toBe(WHY_REQUIRED);
    expect(writes("/fitments")).toHaveLength(0);

    await user.clear(why);
    await user.type(why, "fitted from the job card");
    await user.click(screen.getByRole("button", { name: "Fit tyre" }));
    await waitFor(() => expect(writes("/fitments")).toHaveLength(1));
    expect(sentBody(writes("/fitments")[0])).toEqual({
      tyreId: "t7",
      positionId: "p1",
      treadMm: "15.5",
      mountOrientation: "UNKNOWN",
      occurredOn: "2026-11-20",
      reason: "fitted from the job card",
    });
  });

  it("asks a removal for an earlier day why, and sends it as the back-date reason", async () => {
    stubFetch();
    const user = userEvent.setup();
    renderPanel(
      unitPosition({ id: "p2", code: "POS2", fitment: openFitment({ fitmentId: "f4" }) }),
      { hasOdometer: false, removalReasons: ["Worn out"] },
    );

    await user.selectOptions(await screen.findByRole("combobox", { name: "Reason" }), "Worn out");
    await user.type(screen.getByRole("textbox", { name: "Tread (mm)" }), "4.5");
    expect(screen.queryByRole("textbox", { name: WHY })).toBeNull();
    fireEvent.change(screen.getByLabelText("Occurred on"), { target: { value: "2026-11-20" } });
    const why = screen.getByRole("textbox", { name: WHY });
    await user.type(why, "  ");
    await user.click(screen.getByRole("button", { name: "Remove tyre" }));

    expect((await screen.findByRole("alert")).textContent).toBe(WHY_REQUIRED);
    expect(writes("/remove")).toHaveLength(0);

    await user.clear(why);
    await user.type(why, "job card");
    await user.click(screen.getByRole("button", { name: "Remove tyre" }));
    await waitFor(() => expect(writes("/remove")).toHaveLength(1));
    expect(sentBody(writes("/remove")[0])).toEqual({
      reason: "Worn out",
      treadMm: "4.5",
      occurredOn: "2026-11-20",
      backdateReason: "job card",
    });
  });

  it.each([
    ["TY014", "a movement recorded for an earlier day records why"],
    ["TY040", "say why"],
  ])("opens the reason field after the database asks why with %s", async (code, message) => {
    let call = 0;
    vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => {
      const url = requestedUrl(input);
      if (url.endsWith("/remove")) {
        call += 1;
        return Promise.resolve(call === 1 ? respond(422, { code, message }) : respondNoContent());
      }
      throw new Error(`unstubbed ${url}`);
    });
    const user = userEvent.setup();
    renderPanel(
      unitPosition({ id: "p2", code: "POS2", fitment: openFitment({ fitmentId: "f4" }) }),
      { hasOdometer: false, removalReasons: ["Worn out"] },
    );

    await user.selectOptions(await screen.findByRole("combobox", { name: "Reason" }), "Worn out");
    await user.type(screen.getByRole("textbox", { name: "Tread (mm)" }), "4.5");
    fireEvent.change(screen.getByLabelText("Occurred on"), { target: { value: "2026-11-25" } });
    expect(screen.queryByRole("textbox", { name: WHY })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Remove tyre" }));

    const why = await screen.findByRole("textbox", { name: WHY });
    await user.type(why, "office was shut");
    await user.click(screen.getByRole("button", { name: "Remove tyre" }));
    await waitFor(() => expect(writes("/remove")).toHaveLength(2));
    expect(sentBody(writes("/remove")[1])).toEqual({
      reason: "Worn out",
      treadMm: "4.5",
      occurredOn: "2026-11-25",
      backdateReason: "office was shut",
    });
  });

  it.each([
    ["is already closed", 422, "TY041", "this fitment is already closed"],
    ["left the person's depots", 404, "not_found", "no such fitment in this fleet"],
  ])("says that a fitment %s", async (_, status, code, message) => {
    vi.mocked(fetch).mockResolvedValue(respond(status, { code, message }));
    const user = userEvent.setup();
    renderPanel(
      unitPosition({ id: "p2", code: "POS2", fitment: openFitment({ fitmentId: "f4" }) }),
      { hasOdometer: false, removalReasons: ["Worn out"] },
    );

    await user.selectOptions(await screen.findByRole("combobox", { name: "Reason" }), "Worn out");
    await user.type(screen.getByRole("textbox", { name: "Tread (mm)" }), "4.5");
    await user.click(screen.getByRole("button", { name: "Remove tyre" }));

    expect((await screen.findByRole("alert")).textContent).toBe(message);
  });

  it("reads today in the tenant's zone, not the browser's", async () => {
    vi.setSystemTime(new Date("2026-11-24T23:30:00Z"));
    stubFetch();
    renderPanel(unitPosition({ id: "p1", code: "POS1" }), { hasOdometer: false });

    await screen.findByRole("option", { name: "TY007" });
    fireEvent.change(screen.getByLabelText("Occurred on"), { target: { value: "2026-11-25" } });
    expect(screen.queryByRole("textbox", { name: WHY })).toBeNull();
    fireEvent.change(screen.getByLabelText("Occurred on"), { target: { value: "2026-11-24" } });
    expect(screen.getByRole("textbox", { name: WHY })).toBeTruthy();
  });
});
