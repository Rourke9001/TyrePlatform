import type { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import { VehicleList } from "./VehicleList";
import type { OnboardingProgress, Vehicle } from "../api/vehicles";
import { getDevTenantId } from "../api/devTenant";
import { onboardingProgressKey } from "../fleet/unit/queryKeys";
import { renderWithActor, requestedUrl, respond, testQueryClient } from "../test/fixtures";

function renderList(
  capabilities: string[] = ["ViewFleet", "ManageAssets"],
  client: QueryClient = testQueryClient(),
) {
  return renderWithActor(<VehicleList />, { capabilities, withRouter: true, client });
}

function row(overrides: Partial<Vehicle> & { id: string; fleetNumber: string }): Vehicle {
  return {
    registration: null,
    unitKind: "HORSE",
    status: "ACTIVE",
    tyresFitted: null,
    positionsExpected: null,
    ...overrides,
  };
}

const ROWS: Vehicle[] = [
  row({
    id: "u9",
    fleetNumber: "HORSE-1",
    registration: "SBX001GP",
    tyresFitted: 10,
    positionsExpected: 11,
  }),
  row({ id: "u10", fleetNumber: "HORSE-2" }),
];

const PROGRESS: OnboardingProgress = {
  unitCount: 2,
  positionsExpected: 20,
  tyresFitted: 17,
  pctFitted: 85,
};

// Each read answered by path, so the list and the fleet figure cannot take
// each other's body whichever lands first.
function stubFetch(
  rows: Vehicle[],
  progress: () => Promise<Response> = () => Promise.resolve(respond(200, PROGRESS)),
) {
  vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => {
    const url = requestedUrl(input);
    if (url === "/api/vehicles") return Promise.resolve(respond(200, rows));
    if (url === "/api/onboarding-progress") return progress();
    throw new Error(`unstubbed ${url}`);
  });
}

describe("the unit list", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // D7: the list is the way into a unit. A row that is not a link leaves the
  // unit screen reachable by typed URL alone.
  it("makes every row a link to that unit", async () => {
    stubFetch(ROWS);
    renderList();

    const link = await screen.findByRole("link", { name: /HORSE-1/ });
    expect(link.getAttribute("href")).toBe("/fleet/units/u9");
    expect(screen.getByRole("link", { name: /HORSE-2/ }).getAttribute("href")).toBe(
      "/fleet/units/u10",
    );
  });

  it("points an empty fleet at the screen that adds a unit", async () => {
    stubFetch([]);
    renderList();

    expect(await screen.findByRole("heading", { name: "No units yet" })).toBeTruthy();
    expect(screen.getByText(/Add one from/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Add a unit" }).getAttribute("href")).toBe(
      "/admin/units/new",
    );
    expect(screen.queryByText(/upcoming release/)).toBeNull();
  });

  // The screen behind the link is AdminRoute'd on ManageAssets, so a reader
  // who lacks it is invited into a refusal (ADR-0013 decision 4); the empty
  // state still shows, since what the fleet holds is ViewFleet's.
  it("offers the link only to a reader who can add a unit", async () => {
    stubFetch([]);
    renderList(["ViewFleet"]);

    expect(await screen.findByRole("heading", { name: "No units yet" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Add a unit" })).toBeNull();
  });
});

describe("tyres fitted on the unit list", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("names each counted unit's figure in its row", async () => {
    stubFetch(ROWS);
    renderList();
    expect(
      await screen.findByRole("link", { name: /HORSE-1.*Tyres fitted 10 of 11/ }),
    ).toBeTruthy();
  });

  it("names no figure for a unit that is not counted", async () => {
    stubFetch(ROWS);
    renderList();
    const link = await screen.findByRole("link", { name: /HORSE-2/ });
    expect(link.textContent).not.toContain("Tyres fitted");
  });

  it("gives the fleet's figure beside the unit count", async () => {
    stubFetch(ROWS);
    renderList();
    expect(await screen.findByText("Tyres fitted 17 of 20 (85%)")).toBeTruthy();
    expect(screen.getByText("2 units")).toBeTruthy();
  });

  // Review Focus 2: the figure is for every unit the viewer sees, so the
  // search narrows the rows and the count and never the fleet line.
  it("keeps the fleet's figure while the search narrows the rows, and when none match", async () => {
    const user = userEvent.setup();
    stubFetch(ROWS);
    renderList();
    await screen.findByText("Tyres fitted 17 of 20 (85%)");
    const search = screen.getByRole("searchbox", {
      name: "Search units by fleet number or registration",
    });

    await user.type(search, "HORSE-1");
    expect(await screen.findByText("1 of 2 units")).toBeTruthy();
    expect(screen.getByText("Tyres fitted 17 of 20 (85%)")).toBeTruthy();

    await user.clear(search);
    await user.type(search, "NOTHING");
    expect(await screen.findByRole("heading", { name: "No matches" })).toBeTruthy();
    expect(screen.getByText("Tyres fitted 17 of 20 (85%)")).toBeTruthy();
  });

  // Review Focus 3: nothing counted is no line, never "0 of 0 (0%)".
  it("shows no figure at all when no unit is counted", async () => {
    stubFetch(
      [row({ id: "u9", fleetNumber: "HORSE-1" }), row({ id: "u10", fleetNumber: "HORSE-2" })],
      () =>
        Promise.resolve(
          respond(200, { unitCount: 0, positionsExpected: 0, tyresFitted: 0, pctFitted: null }),
        ),
    );
    const client = testQueryClient();
    renderList(undefined, client);
    await screen.findByText("2 units");
    // Absence is only worth asserting once the figure's read has answered.
    await waitFor(() => {
      expect(
        client.getQueryState(onboardingProgressKey(getDevTenantId() ?? "default"))?.status,
      ).toBe("success");
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText(/Tyres fitted/)).toBeNull();
  });

  it("keeps the rows when the figure fails, and retries the figure alone", async () => {
    const user = userEvent.setup();
    let calls = 0;
    stubFetch(ROWS, () => {
      calls += 1;
      return Promise.resolve(
        calls === 1 ? respond(500, { code: "internal", message: "boom" }) : respond(200, PROGRESS),
      );
    });
    renderList();

    expect(await screen.findByText("Tyres fitted could not be loaded.")).toBeTruthy();
    expect(screen.getByRole("link", { name: /HORSE-1/ })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Retry tyres fitted" }));
    expect(await screen.findByText("Tyres fitted 17 of 20 (85%)")).toBeTruthy();
  });
});
