import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";

import type { Money } from "../../api/money";
import {
  renderWithActor,
  respond,
  tyreHistoryEntry,
  tyreHistoryRecord,
  type HistoryEntryOverrides,
} from "../../test/fixtures";
import { TEST_TENANT, withTitle } from "../../test/routeTitle";
import { TyreHistoryPage } from "./TyreHistoryPage";

function renderPage() {
  return renderWithActor(withTitle("Tyre", <TyreHistoryPage tyreId="t1" />), {
    capabilities: ["ManageAssets", "ViewValuation"],
    withRouter: true,
  });
}

const threeEntries = [
  tyreHistoryEntry({
    entryId: "event:3",
    kind: "RETREAD_RETURNED",
    occurredAt: "2026-11-12T08:00:00Z",
    depotName: "Retreader X",
    retreadCost: "2450.00" as Money,
    recordedBy: "Nomsa",
  }),
  tyreHistoryEntry({
    entryId: "reading:2",
    kind: "READING",
    occurredAt: "2026-10-14T08:00:00Z",
    fleetNumber: "HZN 123",
    positionCode: "1",
    treadMm: 3.4,
    treadsMm: [3.4, 3.9, 4.1],
    treadAnatomy: ["OUTER", "CENTRE", "INNER"],
    orientationKnown: true,
    inspectionState: "VOIDED",
    voidReason: "wrong unit",
    voidedBy: "Nomsa",
    voidedAt: "2026-10-15T08:00:00Z",
  }),
  tyreHistoryEntry({
    entryId: "event:1",
    kind: "RECEIVED",
    occurredAt: "2026-06-01T00:00:00Z",
    depotName: "Johannesburg",
  }),
];

describe("one tyre's history", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("says what is loading while it waits", () => {
    vi.mocked(fetch).mockReturnValue(new Promise(() => undefined));
    renderPage();
    expect(screen.getByText("Loading this tyre…")).toBeInTheDocument();
  });

  it.each([
    ["a tyre the fleet does not hold", 404, "not_found", "no such tyre in this fleet"],
    ["an address that cannot be a tyre", 400, "bad_request", "malformed id in path"],
  ])("says that it could not find %s, after one request", async (_, status, code, message) => {
    vi.mocked(fetch).mockResolvedValue(respond(status, { code, message }));
    renderPage();
    expect(
      await screen.findByRole("heading", { level: 1, name: "We could not find this tyre." }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to Tyres" })).toHaveAttribute(
      "href",
      "/fleet/tyres",
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(document.title).toBe(`Tyre, ${TEST_TENANT}`));
  });

  it("asks again on Try again when the read fails", async () => {
    vi.mocked(fetch).mockResolvedValue(respond(500, { code: "internal", message: "boom" }));
    renderPage();
    expect(await screen.findByText("We could not load this tyre.")).toBeInTheDocument();
    const calls = vi.mocked(fetch).mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await vi.waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(calls));
  });

  it("puts the tyre's code in the title", async () => {
    vi.mocked(fetch).mockResolvedValue(respond(200, tyreHistoryRecord()));
    renderPage();
    const code = (await screen.findByRole("heading", { level: 1 })).textContent;
    await waitFor(() => expect(document.title).toBe(`Tyre ${code}, ${TEST_TENANT}`));
  });

  it("says when nothing is recorded for the tyre", async () => {
    vi.mocked(fetch).mockResolvedValue(respond(200, tyreHistoryRecord()));
    renderPage();
    expect(await screen.findByRole("heading", { level: 1, name: "T-0412" })).toBeDefined();
    expect(screen.getByText("Nothing is recorded for this tyre yet.")).toBeDefined();
  });

  it("lists the entries in the served order under the tyre's code and summary", async () => {
    vi.mocked(fetch).mockResolvedValue(respond(200, tyreHistoryRecord({ entries: threeEntries })));
    renderPage();
    expect(await screen.findByRole("heading", { level: 1, name: "T-0412" })).toBeDefined();
    expect(screen.getByText("315/80R22.5 · Brand Pattern · In stock · New")).toBeDefined();
    expect(screen.getByRole("link", { name: "Tyres" })).toHaveAttribute("href", "/fleet/tyres");
    const items = within(screen.getByRole("list", { name: "Tyre history" })).getAllByRole(
      "listitem",
    );
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent("Returned from retread");
    expect(items[0]).toHaveTextContent("Recorded by Nomsa");
    expect(items[1]).toHaveTextContent("Voided");
    expect(items[1]).toHaveTextContent(/Voided by Nomsa on .+\. Reason: wrong unit\./);
    expect(items[2]).toHaveTextContent("Received");
  });

  it.each<[string, HistoryEntryOverrides<"READING" | "FITTED">, string]>([
    [
      "a left wheel",
      {
        kind: "READING",
        treadMm: 10.5,
        treadsMm: [13, 11, 10.5],
        treadAnatomy: ["OUTER", "CENTRE", "INNER"],
        orientationKnown: true,
      },
      "Outer 13.0, centre 11.0, inner 10.5 mm lowest",
    ],
    [
      "a right wheel",
      {
        kind: "READING",
        treadMm: 10.5,
        treadsMm: [10.5, 11, 13],
        treadAnatomy: ["INNER", "CENTRE", "OUTER"],
        orientationKnown: true,
      },
      "Outer 13.0, centre 11.0, inner 10.5 mm lowest",
    ],
    [
      "a side that was not recorded",
      {
        kind: "READING",
        treadMm: 5,
        treadsMm: [5, 6, 7],
        treadAnatomy: ["OUTER", "CENTRE", "INNER"],
        orientationKnown: false,
      },
      "Tread Reading 1: 5.0 lowest, Reading 2: 6.0, Reading 3: 7.0 mm",
    ],
    [
      "a tyre read in one place",
      {
        kind: "READING",
        treadMm: 5,
        treadsMm: [5],
        treadAnatomy: ["CENTRE"],
        orientationKnown: true,
      },
      "5.0 mm",
    ],
    ["a reading with its lowest alone", { kind: "READING", treadMm: 5 }, "5.0 mm"],
    ["a reading with no tread", { kind: "READING" }, "No tread entered"],
    ["the tread at a fitting", { kind: "FITTED", treadMm: 16, odometerKm: 1200 }, "16.0 mm"],
  ])("says the tread of a reading in one line: %s", async (_, entry, tread) => {
    const entries = [
      tyreHistoryEntry({ entryId: "e1", fleetNumber: "HZN 123", positionCode: "1", ...entry }),
    ];
    vi.mocked(fetch).mockResolvedValue(respond(200, tyreHistoryRecord({ entries })));
    renderPage();
    const next = entry.kind === "FITTED" ? "Odometer 1,200 km" : "Pressure not entered";
    expect(
      within(await screen.findByRole("list", { name: "Tyre history" })).getByRole("listitem"),
    ).toHaveTextContent(`HZN 123 position 1 · ${tread} · ${next}`);
  });

  it("says Hidden for money the actor may not see", async () => {
    vi.mocked(fetch).mockResolvedValue(
      respond(
        200,
        tyreHistoryRecord({
          moneyVisible: false,
          entries: [
            tyreHistoryEntry({ entryId: "event:3", kind: "RETREAD_RETURNED", retreadCost: null }),
          ],
        }),
      ),
    );
    renderPage();
    const items = within(await screen.findByRole("list", { name: "Tyre history" })).getAllByRole(
      "listitem",
    );
    expect(items[0]).toHaveTextContent("Retread cost: Hidden");
  });
});
