import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";

import type { Money } from "../../api/money";
import { renderWithActor, respond, tyreHistoryEntry, tyreHistoryRecord } from "../../test/fixtures";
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
    expect(screen.getByRole("status")).toHaveTextContent("Loading the tyre's history");
  });

  it("answers a tyre the fleet does not hold with an empty state and a way back, without retrying", async () => {
    vi.mocked(fetch).mockResolvedValue(
      respond(404, { code: "not_found", message: "no such tyre in this fleet" }),
    );
    renderPage();
    expect(
      await screen.findByRole("heading", { name: "No such tyre in this fleet." }),
    ).toBeDefined();
    expect(screen.getByRole("link", { name: "Back to tyres" })).toHaveAttribute(
      "href",
      "/fleet/tyres",
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps the page's own title for a tyre the fleet does not hold", async () => {
    vi.mocked(fetch).mockResolvedValue(
      respond(404, { code: "not_found", message: "no such tyre in this fleet" }),
    );
    renderPage();
    await screen.findByRole("heading", { name: "No such tyre in this fleet." });
    await waitFor(() => expect(document.title).toBe(`Tyre, ${TEST_TENANT}`));
  });

  it("answers a malformed id the same way, without retrying", async () => {
    vi.mocked(fetch).mockResolvedValue(
      respond(400, { code: "bad_request", message: "malformed id in path" }),
    );
    renderPage();
    expect(
      await screen.findByRole("heading", { name: "No such tyre in this fleet." }),
    ).toBeDefined();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("offers a retry when the read fails", async () => {
    vi.mocked(fetch).mockResolvedValue(respond(500, { code: "internal", message: "boom" }));
    renderPage();
    expect(await screen.findByText("The tyre's history did not load.")).toBeDefined();
    const calls = vi.mocked(fetch).mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await vi.waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(calls));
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
