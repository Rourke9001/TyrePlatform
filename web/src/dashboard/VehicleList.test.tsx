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
    expect(screen.getByRole("link", { name: "Add a unit" }).getAttribute("href")).toBe(
      "/admin/units/new",
    );
    expect(screen.queryByText(/upcoming release/)).toBeNull();
  });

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
    expect(await screen.findByRole("heading", { name: "Nothing matches" })).toBeTruthy();
    expect(screen.getByText('"NOTHING" may be hiding the rest.')).toBeVisible();
    expect(screen.getByText("Tyres fitted 17 of 20 (85%)")).toBeTruthy();
  });

  it("clears a search that matches nothing from the keyboard, and starts again at the heading", async () => {
    const user = userEvent.setup();
    stubFetch(ROWS);
    renderList();
    const search = await screen.findByRole("searchbox", {
      name: "Search units by fleet number or registration",
    });
    await screen.findByText("2 units");
    await user.type(search, "NOTHING");
    screen.getByRole("button", { name: "Clear it" }).focus();
    await user.keyboard("{Enter}");

    expect(await screen.findByText("2 units")).toBeVisible();
    expect(search).toHaveValue("");
    expect(screen.getByRole("heading", { level: 1, name: "Units" })).toHaveFocus();
  });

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

    expect(await screen.findByText("We could not load how many tyres are fitted.")).toBeTruthy();
    expect(screen.getByRole("link", { name: /HORSE-1/ })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Tyres fitted 17 of 20 (85%)")).toBeTruthy();
  });

  it("asks for the units and the figure together", async () => {
    const asked: string[] = [];
    vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => {
      asked.push(requestedUrl(input));
      return new Promise<Response>(() => undefined);
    });
    renderList();
    await waitFor(() =>
      expect(asked.sort()).toEqual(["/api/onboarding-progress", "/api/vehicles"]),
    );
  });

  it("keeps the search and its rows through a refresh that fails", async () => {
    const user = userEvent.setup();
    const client = testQueryClient();
    stubFetch(ROWS);
    renderList(undefined, client);
    await screen.findByText("2 units");
    const search = screen.getByRole("searchbox");
    await user.type(search, "HORSE-1");
    vi.mocked(fetch).mockImplementation(() =>
      Promise.resolve(respond(500, { code: "internal", message: "no" })),
    );
    void client.invalidateQueries();
    expect(
      await screen.findByText("We could not check how many tyres are fitted and the units."),
    ).toBeVisible();
    expect(screen.getByText("1 of 2 units")).toBeVisible();
    expect(search).toHaveValue("HORSE-1");
    expect(search).toHaveFocus();
  });

  it("says that the units did not load, with one button for them", async () => {
    vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) =>
      Promise.resolve(
        requestedUrl(input) === "/api/vehicles"
          ? respond(500, { code: "internal", message: "no" })
          : respond(200, PROGRESS),
      ),
    );
    renderList();
    expect(await screen.findByText("We could not load the units.")).toBeVisible();
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
    expect(screen.queryByText("No units yet")).toBeNull();
  });
});
