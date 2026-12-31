import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import { FitmentList } from "./FitmentList";
import type { FleetFitment } from "../api/units";
import {
  LATE_EVENING_UTC_NEXT_DAY_IN_JOHANNESBURG,
  renderWithActor,
  respond,
} from "../test/fixtures";

function fitment(overrides: Partial<FleetFitment> & { fitmentId: string }): FleetFitment {
  return {
    vehicleId: "u1",
    fleetNumber: "HORSE-1",
    positionCode: "POS1",
    tyreId: "t1",
    displayCode: "TY001",
    fittedAt: "2026-08-01T06:00:00Z",
    daysFitted: 10,
    sequence: 1,
    ...overrides,
  };
}

function renderScreen(capabilities = ["ViewFleet"]) {
  return renderWithActor(<FitmentList />, { capabilities, withRouter: true });
}

describe("the fitments list", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("links each row to the unit that carries the fitment", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, [fitment({ fitmentId: "f1", vehicleId: "u9", fleetNumber: "HORSE-9" })]),
    );
    renderScreen();

    const link = await screen.findByRole("link", { name: "HORSE-9" });
    expect(link).toHaveAttribute("href", "/fleet/units/u9");
  });

  it("renders days fitted from the server", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, [fitment({ fitmentId: "f1", daysFitted: 42 })]),
    );
    renderScreen();

    const row = (await screen.findByRole("link", { name: "HORSE-1" })).closest("tr");
    if (!row) throw new Error("row not found");
    expect(within(row).getByText("42")).toBeInTheDocument();
  });

  it("groups a four-digit days fitted with a comma", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, [fitment({ fitmentId: "f1", daysFitted: 1234 })]),
    );
    renderScreen();

    const row = (await screen.findByRole("link", { name: "HORSE-1" })).closest("tr");
    if (!row) throw new Error("row not found");
    expect(within(row).getByText("1,234")).toBeInTheDocument();
  });

  it("shows fitted on as the tenant's day, not the UTC day", async () => {
    const { instant, tenantDay } = LATE_EVENING_UTC_NEXT_DAY_IN_JOHANNESBURG;
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, [fitment({ fitmentId: "f1", fittedAt: instant })]),
    );
    renderScreen();

    const row = (await screen.findByRole("link", { name: "HORSE-1" })).closest("tr");
    if (!row) throw new Error("row not found");
    expect(within(row).getByText(tenantDay)).toBeInTheDocument();
  });

  it("sends somebody who may fit a tyre to the units when none is fitted", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(200, []));
    renderScreen(["ViewFleet", "ManageAssets"]);

    expect(await screen.findByRole("heading", { name: "No tyres fitted yet" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to Units" })).toHaveAttribute("href", "/fleet");
  });

  it("offers no step to somebody who may not fit one", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(200, []));
    renderScreen();

    expect(
      await screen.findByText("Ask someone who manages assets to fit the first one."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("says that the fitments did not load, and shows them on Try again", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(500, { code: "boom", message: "down" }));
    renderScreen();

    expect(await screen.findByRole("alert")).toHaveTextContent("We could not load the fitments.");
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, [fitment({ fitmentId: "f1", fleetNumber: "HORSE-2" })]),
    );
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByRole("link", { name: "HORSE-2" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows the rows in the order the server sends", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, [
        fitment({ fitmentId: "c", fleetNumber: "LINK6", positionCode: "10", sequence: 1 }),
        fitment({ fitmentId: "d", fleetNumber: "LINK6", positionCode: "3", sequence: 2 }),
        fitment({ fitmentId: "b", fleetNumber: "LINK6", positionCode: "2", sequence: 3 }),
        fitment({ fitmentId: "a", fleetNumber: "LINK12", positionCode: "1", sequence: 1 }),
      ]),
    );
    renderScreen();

    const headers = await screen.findAllByRole("rowheader");
    const rows = headers.map((h) => {
      const row = h.closest("tr");
      if (row === null) throw new Error("no row");
      return `${h.textContent} ${within(row).getAllByRole("cell")[0].textContent}`;
    });
    expect(rows).toEqual(["LINK6 10", "LINK6 3", "LINK6 2", "LINK12 1"]);
  });
});
