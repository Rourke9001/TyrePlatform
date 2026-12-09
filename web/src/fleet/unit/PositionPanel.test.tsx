import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import type { PositionState } from "./condition.view";
import { PositionPanel } from "./PositionPanel";
import { onboardingProgressKey, openFitmentsKey, vehiclesKey } from "./queryKeys";
import { ActorContext } from "../../auth/actorContext";
import { getDevTenantId } from "../../api/devTenant";
import type { Tyre } from "../../api/tyres";
import type { Unit, UnitPosition } from "../../api/units";
import {
  exceptionRow,
  inspectionReading,
  me,
  openFitment,
  renderWithActor,
  requestedUrl,
  respond,
  sentBody,
  testQueryClient,
  unit,
  unitInspection,
  unitPosition,
} from "../../test/fixtures";

const STOCK: Tyre[] = [
  {
    id: "t7",
    displayCode: "TY007",
    state: "IN_STOCK",
    status: "OK",
    retreadCount: 0,
    sizeName: "295/80R22.5",
    brandName: "Bridgestone",
    patternName: "R150",
    receivedDate: "2026-01-05",
    awaitingCost: false,
    receiptId: null,
    codePending: false,
    depotId: null,
    depotName: null,
  },
  {
    id: "t8",
    displayCode: "TY008",
    state: "FITTED",
    status: "OK",
    retreadCount: 0,
    sizeName: "295/80R22.5",
    brandName: "Bridgestone",
    patternName: "R150",
    receivedDate: "2026-01-05",
    awaitingCost: false,
    receiptId: null,
    codePending: false,
    depotId: null,
    depotName: null,
  },
];

function renderPanel(
  position: UnitPosition,
  overrides: Partial<Unit> = {},
  capabilities: string[] = ["ManageAssets", "ViewFleet"],
) {
  const u = unit({ ...overrides, positions: [position] });
  return renderWithActor(<PositionPanel unit={u} position={position} />, { capabilities });
}

// Every request the panel makes, answered by path: the tyre read and the
// write race, and mockResolvedValueOnce would hand whichever landed first
// the other's body.
function stubFetch(fitResponse: unknown = { fitmentId: "f9", warnings: [] }) {
  vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => {
    const url = requestedUrl(input);
    if (url.startsWith("/api/tyres")) return Promise.resolve(respond(200, { tyres: STOCK }));
    if (url.endsWith("/remove")) return Promise.resolve(new Response(null, { status: 204 }));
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
    // The register read is in flight when the select first renders, so the
    // option has to be awaited rather than the control that will hold it.
    expect(await within(picker).findByRole("option", { name: "TY007" })).toBeTruthy();
    expect(within(picker).queryByRole("option", { name: "TY008" })).toBeNull();
  });

  // A trailer has no odometer field on either form; and where required,
  // the write is refused as TY009 without it (FR-FIT-002).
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

  // The remove form carries its own hasOdometer guard, which the fit form's
  // pair above never renders. Both halves again, on an occupied position.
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

  // CLAUDE.md rule 3: the reading lands on an event nothing can edit, and
  // CR-012 turns it into a distance. Number.parseInt would have read each of
  // these as 125 and sent it.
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
      // One call, the register read: no fit was sent.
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

  // The removal's own half of the blank-reading guard (TYRE-128): without
  // it a blank reading round-trips to the TY009 000025's trigger raises.
  it("refuses a removal with a blank odometer on a unit that has one, without sending it", async () => {
    stubFetch();
    const user = userEvent.setup();
    renderPanel(
      unitPosition({ id: "p2", code: "POS2", fitment: openFitment({ fitmentId: "f4" }) }),
      { hasOdometer: true, removalReasons: ["Worn out"] },
    );

    await user.selectOptions(await screen.findByRole("combobox", { name: "Reason" }), "Worn out");
    await user.type(screen.getByRole("textbox", { name: "Tread (mm)" }), "4.5");
    // Whitespace-only for the reason the fit's pair gives: the field is
    // `required`, which jsdom fails before the submit handler runs at all.
    await user.type(screen.getByRole("textbox", { name: "Odometer" }), "   ");
    await user.click(screen.getByRole("button", { name: "Remove tyre" }));

    expect((await screen.findByRole("alert")).textContent).toContain("Enter the odometer");
    // The stock read is disabled on an occupied position, so any call at all
    // would be the removal this guard must have stopped.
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

  // D13: nobody touching the radios is a fit nobody asserted an orientation
  // for, and the fitment row is immutable. MARK_OUTBOARD must never be the
  // default the write carries.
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

  // Odometer is not guarded like tread is: without this check a blank
  // field round-trips to a TY009 the server has to speak instead.
  it("refuses a fit with a blank odometer on a unit that has one, without sending it", async () => {
    stubFetch();
    const user = userEvent.setup();
    renderPanel(unitPosition({ id: "p1", code: "POS1" }), { hasOdometer: true });

    await screen.findByRole("option", { name: "TY007" });
    await user.selectOptions(screen.getByRole("combobox", { name: "Tyre" }), "t7");
    await user.type(screen.getByRole("textbox", { name: "Tread (mm)" }), "15.5");
    // Whitespace-only: the field is `required`, which a blank value fails in
    // jsdom before the submit handler runs at all, so this is the only way to
    // reach the guard itself rather than the browser's own validation.
    await user.type(screen.getByRole("textbox", { name: "Odometer" }), "   ");
    await user.click(screen.getByRole("button", { name: "Fit tyre" }));

    expect((await screen.findByRole("alert")).textContent).toContain("Enter the odometer");
    // One call, the register read: no fit was sent.
    expect(vi.mocked(fetch).mock.calls.length).toBe(1);
  });

  // A background refetch (window focus, another write's invalidation) can
  // swap the occupant of a position out from under a half-typed removal.
  // Readings typed for the old fitment must never survive to close a
  // different one.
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
      <ActorContext.Provider
        value={{ actor: me({ capabilities: ["ManageAssets"] }), settled: true }}
      >
        <QueryClientProvider client={client}>
          <PositionPanel unit={u} position={position} />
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

  // FR-FIT-008: the words are the tenant's, the value the code; a code
  // with no words shows as itself.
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

  // The panel holds both mutations so a fit's warnings survive the swap to
  // the remove form; the confirmation names whichever write was actually
  // last, since two sentences about one tyre (one false) is worse than
  // none (NFR-USE-010).
  it("replaces the fit's confirmation with the removal's rather than showing both", async () => {
    stubFetch({
      fitmentId: "f4",
      warnings: [{ code: "dual_mate_tread_gap", message: "Its dual mate is 4.0 mm shallower." }],
    });
    const user = userEvent.setup();
    const empty = unitPosition({ id: "p1", code: "POS1" });
    const u = unit({ hasOdometer: false, removalReasons: ["Worn out"], positions: [empty] });
    const tree = (position: UnitPosition) => (
      <ActorContext.Provider
        value={{ actor: me({ capabilities: ["ManageAssets"] }), settled: true }}
      >
        <QueryClientProvider client={client}>
          <PositionPanel unit={u} position={position} />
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

    // The invalidated read comes back with the position occupied, which is
    // what swaps the form under the same panel.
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

  // Nothing on this screen reads the fleet-wide fitments list, so only
  // this write's own invalidation can mark it stale, or a stale entry
  // shows the position as empty for as long as gcTime holds it.
  it("invalidates the fleet-wide fitments list its fit makes stale", async () => {
    stubFetch();
    const user = userEvent.setup();
    const client = testQueryClient();
    const key = openFitmentsKey(getDevTenantId() ?? "default");
    // Seeded first: invalidateQueries on a key with no cache entry is
    // silently a no-op, and the assertion below would then hold whatever the
    // invalidation list said.
    client.setQueryData(key, []);
    const position = unitPosition({ id: "p1", code: "POS1" });

    render(
      <ActorContext.Provider
        value={{ actor: me({ capabilities: ["ManageAssets"] }), settled: true }}
      >
        <QueryClientProvider client={client}>
          <PositionPanel
            unit={unit({ hasOdometer: false, positions: [position] })}
            position={position}
          />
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

  // A fit or a removal moves the list's tyres-fitted figures (TYRE-286),
  // which no screen here reads, so they are stale only if the write says so.
  it("marks the unit list and its fleet figure stale on a fit and on a removal", async () => {
    stubFetch();
    const user = userEvent.setup();
    const tenantKey = getDevTenantId() ?? "default";
    const keys = [vehiclesKey(tenantKey), onboardingProgressKey(tenantKey)];
    const seeded = () => {
      const client = testQueryClient();
      // Seeded first, as above: invalidating an absent key is a no-op.
      for (const key of keys) client.setQueryData(key, []);
      return client;
    };
    const tree = (client: QueryClient, position: UnitPosition) => (
      <ActorContext.Provider
        value={{ actor: me({ capabilities: ["ManageAssets"] }), settled: true }}
      >
        <QueryClientProvider client={client}>
          <PositionPanel
            unit={unit({ hasOdometer: false, removalReasons: ["Worn out"], positions: [position] })}
            position={position}
          />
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

  // The removal's closing UPDATE answers to 000025's trigger as the fit's
  // INSERT does, so a unit read saying "no odometer" while the server
  // disagrees must refuse here too (TY009 in REMOVE_WORDING, ADR-0012).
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

  // CR-012 reads the distance out of the two odometers, and app.fitment's
  // odometer_does_not_decrease refuses the pair as a 23514 the API can only
  // report generically.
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

  // The refusal above shows the reading grouped (U55), but the field takes
  // digits only, so a manager who copies the grouped form is told why.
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

  // NFR-USE-012: a controller looks for TY2 where TY2 belongs, and the read
  // arrives in received-date order.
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

  it("says the stock read is loading, and offers a retry when it failed", async () => {
    vi.mocked(fetch).mockImplementation(() => new Promise(() => undefined));
    const { unmount } = renderPanel(unitPosition({ id: "p1" }));
    const picker = await screen.findByRole("combobox", { name: "Tyre" });
    expect(within(picker).getByRole("option", { name: "Loading…" }).hasAttribute("disabled")).toBe(
      true,
    );
    unmount();

    vi.mocked(fetch).mockResolvedValue(respond(500, { code: "internal", message: "boom" }));
    renderPanel(unitPosition({ id: "p1" }));
    expect(await screen.findByRole("heading", { name: "Tyres didn't load" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  // A rotation elsewhere on the unit puts a different tyre here. The panel
  // reads the same position it always did, so only the fitment id says the
  // confirmation is about a vehicle that has since changed (NFR-USE-010).
  it("drops the fit's confirmation once another fitment holds the position", async () => {
    stubFetch({ fitmentId: "f9", warnings: [] });
    const user = userEvent.setup();
    const client = testQueryClient();
    const empty = unitPosition({ id: "p1", code: "POS1" });
    const u = unit({ hasOdometer: false, positions: [empty] });
    const tree = (position: UnitPosition) => (
      <ActorContext.Provider
        value={{ actor: me({ capabilities: ["ManageAssets"] }), settled: true }}
      >
        <QueryClientProvider client={client}>
          <PositionPanel unit={u} position={position} />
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

  // NFR-USE-009 and the gloves: a field named only by an aria-label is a box
  // with nothing beside it for anyone who can see the screen.
  it("names every field on screen, not only to a screen reader", async () => {
    stubFetch();
    // Both forms: they are separate JSX, and an empty position renders none of
    // the removal's three fields, so a fit-only sweep passes while the remove
    // form names nothing on screen.
    const { unmount } = renderPanel(unitPosition({ id: "p1" }), { hasOdometer: true });
    await screen.findByRole("combobox", { name: "Tyre" });
    // Reached through each control's own id: a label that names nothing is
    // not a label, and the accessible name has to survive the change.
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

  // TYRE-324: pins the depth and the source's words in one cell, as
  // lastTreadCell (unit.view.ts) renders them.
  it("shows the last tread with the source it came from", () => {
    const lastTread = () =>
      screen.getByText("Last tread", { selector: "dt" }).nextElementSibling?.textContent;
    const panel = (lastTreadMm: string | null, lastTreadSource: string | null) =>
      renderPanel(
        unitPosition({
          id: "p2",
          code: "POS2",
          // The age is null exactly when the tread is, as the wire sends it.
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

// FR-TYR-017: the last tread names its age with its source, in one cell.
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
// TYRE-325: the panel shows the latest inspection's reading of the position,
// or says why there is none.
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

  function renderLatest(position: UnitPosition, state: PositionState) {
    const u = unit({ id: "u9", positions: [position] });
    return renderWithActor(
      <PositionPanel unit={u} position={position} state={state} latest={LATEST} />,
      { capabilities: ["ViewFleet"], withRouter: true },
    );
  }

  it("draws the readings with the lowest marked, the pressure against its target, the age, the rules and a link", async () => {
    const pressureRow = exceptionRow({
      subjectId: "t1",
      vehicleId: "u9",
      ruleCode: "FR-EXC-022",
      ruleName: "Dangerously under-inflated",
      severity: "CRITICAL",
      positionCode: "POS2",
      inspectionId: "i1",
    });
    const { container } = renderLatest(FITTED, {
      condition: "limit",
      why: "read",
      reading: inspectionReading({ positionId: "p2", positionCode: "POS2" }),
      exceptions: [pressureRow],
    });

    expect(await screen.findByText("Lowest")).toBeInTheDocument();
    // A pressure row judges the position, not the tread, so the
    // tread mark takes no condition tone (NFR-USE-009).
    expect(container.querySelector(".tr-tread__low--critical")).toBeNull();
    expect(screen.getByText("780 of 800 kPa, cold")).toBeInTheDocument();
    expect(screen.getByText("Read 3 days ago")).toBeInTheDocument();
    expect(screen.getByText("Dangerously under-inflated: Critical")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the inspection" }).getAttribute("href")).toBe(
      "/fleet/units/u9/inspections/i1",
    );
  });

  // FR-RPT-015, CR-011: the last tread's width-wise set is on the panel,
  // drawn once when the latest inspection is the reading it came from.
  const LAST = {
    inspectionId: "i0",
    readingId: "r-p2",
    treadsMm: [6, 5.5, 5],
    treadAnatomy: ["OUTER", "CENTRE", "INNER"],
    orientationKnown: true,
    governingIndex: 2,
  };

  function lastRead(lastReading: typeof LAST | null) {
    return unitPosition({
      id: "p2",
      code: "POS2",
      fitment: openFitment({ tyreId: "t1", lastReading }),
    });
  }

  it("draws the last tread's set once when the latest inspection read it", async () => {
    renderLatest(lastRead(LAST), {
      condition: "ok",
      why: "read",
      reading: inspectionReading({ positionId: "p2", positionCode: "POS2" }),
      exceptions: [],
    });
    expect(await screen.findAllByText("Lowest")).toHaveLength(1);
  });

  it("draws the last tread's set when the latest inspection did not read the position", async () => {
    renderLatest(lastRead(LAST), {
      condition: "unread",
      why: "not-read",
      reading: null,
      exceptions: [],
    });
    expect(await screen.findAllByText("Lowest")).toHaveLength(1);
    expect(screen.getByText("Not read at the latest inspection.")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Last tread readings" })).toBeInTheDocument();
  });

  it("draws no set for a last tread that is not a reading", async () => {
    renderLatest(lastRead(null), {
      condition: "unread",
      why: "not-read",
      reading: null,
      exceptions: [],
    });
    expect(await screen.findByText("Not read at the latest inspection.")).toBeInTheDocument();
    expect(screen.queryAllByText("Lowest")).toHaveLength(0);
  });

  // Cells are named Outer, Centre and Inner only where orientation is known
  // (CHG-010), as readingCells decides for an inspection's reading.
  it("names the last tread's cells only where orientation is known", async () => {
    const notRead = {
      condition: "unread",
      why: "not-read",
      reading: null,
      exceptions: [],
    } as const;
    const known = renderLatest(lastRead(LAST), { ...notRead, exceptions: [] });
    expect(await screen.findByText("Outer")).toBeInTheDocument();
    known.unmount();

    renderLatest(lastRead({ ...LAST, orientationKnown: false }), { ...notRead, exceptions: [] });
    expect(await screen.findAllByText("Lowest")).toHaveLength(1);
    expect(screen.queryByText("Outer")).toBeNull();
  });

  it("says a tyre fitted since the latest inspection has not been read, and draws no reading", async () => {
    renderLatest(FITTED, {
      condition: "unread",
      why: "other-tyre",
      reading: null,
      exceptions: [],
    });

    expect(
      await screen.findByText("This tyre has not been read since it was fitted."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Lowest")).toBeNull();
  });

  it("says why there is no reading: never read, not read last time, or a spare reported absent", async () => {
    const never = renderLatest(FITTED, {
      condition: "unread",
      why: "never",
      reading: null,
      exceptions: [],
    });
    expect(await screen.findByText("No inspection has read this unit yet.")).toBeInTheDocument();
    never.unmount();

    const notRead = renderLatest(FITTED, {
      condition: "unread",
      why: "not-read",
      reading: null,
      exceptions: [],
    });
    expect(await screen.findByText("Not read at the latest inspection.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the inspection" })).toBeInTheDocument();
    notRead.unmount();

    renderLatest(unitPosition({ id: "s1", code: "S", isSpare: true }), {
      condition: "nospare",
      why: "absent",
      reading: null,
      exceptions: [],
    });
    expect(
      await screen.findByText("Reported absent at the latest inspection."),
    ).toBeInTheDocument();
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
        exceptions: [],
      },
    );

    expect(await screen.findByText("780 kPa, cold, no target for a spare")).toBeInTheDocument();
    expect(screen.getByText("No open exceptions on this position.")).toBeInTheDocument();
  });
});

// FR-FIT-016 as amended (U253): the fit and removal forms take the day it
// happened, and an earlier day says why. The form only shows the reason
// field early; the database decides.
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

  // A browser clock behind the server's reads the server's yesterday as
  // today and hides the field; the database's TY014 then opens it, so the
  // refusal leaves the user something to fill (TYRE-240 spec, section 1).
  it("opens the reason field after the database asks why", async () => {
    let call = 0;
    vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => {
      const url = requestedUrl(input);
      if (url.endsWith("/remove")) {
        call += 1;
        return Promise.resolve(
          call === 1
            ? respond(422, {
                code: "TY014",
                message: "a movement recorded for an earlier day records why",
              })
            : new Response(null, { status: 204 }),
        );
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

  // Rule 6: 23:30 UTC is already the 25th in Johannesburg, so the
  // 25th is today and the 24th is earlier, whatever UTC says.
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
