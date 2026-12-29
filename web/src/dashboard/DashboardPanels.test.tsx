import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DashboardBody } from "../api/dashboard";
import {
  INFLATION_PERIOD,
  FORECAST_DUE,
  dashboardBody,
  onboardingProgress,
  renderWithActor,
  requestedUrl,
  respond,
  spareRow,
} from "../test/fixtures";
import { DashboardPanels } from "./DashboardPanels";

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const url = requestedUrl(input);
      if (url.startsWith("/api/spares")) {
        return Promise.resolve(
          respond(200, {
            scope: { level: "TENANT", depotCount: 0, depot: null },
            judgedAt: "TENANT_TODAY",
            spares: [spareRow({ tyreId: "s1" })],
          }),
        );
      }
      return Promise.resolve(respond(404, { code: "not_found", message: "no" }));
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function Panels({
  body,
  depot,
  canClearDepotFilter,
}: {
  body: DashboardBody;
  depot?: string;
  canClearDepotFilter: boolean;
}) {
  return (
    <DashboardPanels
      body={body}
      params={{ depot }}
      depotName={undefined}
      onChange={() => undefined}
      canClearDepotFilter={canClearDepotFilter}
    />
  );
}

const follows = (a: Node, b: Node) =>
  (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

describe("DashboardPanels", () => {
  it("lays the panels out in the accepted mockup's order", async () => {
    renderWithActor(<Panels body={dashboardBody()} canClearDepotFilter={false} />, {
      withRouter: true,
    });
    const inflation = screen.getByRole("region", { name: "Inflation compliance" });
    const chart = screen.getByRole("region", { name: "Tread depth" });
    const forecast = screen.getByRole("article", { name: "Replacement window opens" });
    const spares = await screen.findByRole("region", { name: "Spares" });
    expect(follows(inflation, chart)).toBe(true);
    expect(follows(chart, forecast)).toBe(true);
    expect(follows(forecast, spares)).toBe(true);
  });

  it("renders the inflation window and its bands in words, with a null share named", () => {
    renderWithActor(<Panels body={dashboardBody()} canClearDepotFilter={false} />, {
      withRouter: true,
    });
    const panel = screen.getByRole("region", { name: "Inflation compliance" });
    expect(
      within(panel).getByText(
        /^Configured window: 30 days, 24 Aug 2026 to 23 Sept? 2026\. The end date is excluded\.$/,
      ),
    ).toBeInTheDocument();
    expect(within(panel).getAllByRole("cell", { name: "none classified" })).toHaveLength(5);
    expect(
      within(panel).getByRole("cell", { name: "Critically under target" }),
    ).toBeInTheDocument();
    expect(within(panel).queryByText("dangerously_under")).toBeNull();
  });

  it("renders each inflation column from its own field", () => {
    const base = dashboardBody().inflationCompliance;
    renderWithActor(
      <Panels
        body={dashboardBody({
          inflationCompliance: {
            ...base,
            bands: [
              {
                ...base.bands[0],
                readingCount: 40,
                tyreCount: 12,
                pctOfClassified: 62.5,
                coldCount: 25,
                hotCount: 9,
                unknownCount: 6,
              },
            ],
          },
        })}
        canClearDepotFilter={false}
      />,
      { withRouter: true },
    );
    const table = screen.getByRole("table", { name: "Inflation compliance by band" });
    const [, row] = within(table).getAllByRole("row");
    expect(
      within(row)
        .getAllByRole("cell")
        .map((c) => c.textContent),
    ).toEqual(["Critically under target", "40", "12", "63%", "25", "9", "6"]);
  });

  it("names a chosen period by its dates", () => {
    const body = dashboardBody({
      inflationCompliance: {
        ...INFLATION_PERIOD,
        from: "2026-07-01",
        to: "2026-08-01",
        windowDays: null,
      },
    });
    renderWithActor(<Panels body={body} canClearDepotFilter={false} />, {
      withRouter: true,
    });
    expect(
      screen.getByText(/^Chosen period: 01 Jul 2026 to 01 Aug 2026\. The end date is excluded\.$/),
    ).toBeInTheDocument();
  });

  it("tells a depot-filtered reader to clear the filter and a depot actor it is not there yet", () => {
    const body = dashboardBody({
      inflationCompliance: {
        judgedAt: "PERIOD",
        from: null,
        to: null,
        windowDays: null,
        unavailable: "TENANT_ONLY",
        bands: [],
      },
    });
    const { unmount } = renderWithActor(<Panels body={body} depot="d1" canClearDepotFilter />, {
      withRouter: true,
    });
    expect(
      screen.getByText("Tenant-wide only. Clear the depot filter to see it."),
    ).toBeInTheDocument();
    unmount();
    renderWithActor(<Panels body={body} canClearDepotFilter={false} />, {
      withRouter: true,
    });
    expect(screen.getByText("Not available for a depot view yet.")).toBeInTheDocument();
  });

  it("draws the tread bands from their bounds", () => {
    renderWithActor(<Panels body={dashboardBody()} canClearDepotFilter={false} />, {
      withRouter: true,
    });
    const panel = screen.getByRole("region", { name: "Tread depth" });
    expect(
      within(panel).getByRole("img", { name: "0 to under 5 mm: 10 tyres, 37%" }),
    ).toBeInTheDocument();
  });

  it("renders the forecast and irregular-wear tiles with the window's date and the configured spread", () => {
    renderWithActor(<Panels body={dashboardBody()} depot="d1" canClearDepotFilter={false} />, {
      withRouter: true,
    });
    const forecast = screen.getByRole("article", { name: "Replacement window opens" });
    expect(forecast).toHaveAttribute("data-requirement", "FR-DSH-009");
    expect(within(forecast).getByText("10")).toBeInTheDocument();
    expect(forecast).toHaveTextContent(/within 30 days of 22 Sept? 2026/);
    expect(forecast).toHaveTextContent("today");
    const wear = screen.getByRole("article", { name: "Irregular wear" });
    expect(within(wear).getByText("5")).toBeInTheDocument();
    expect(wear).toHaveTextContent(
      "running positions with a spread of 4.0 mm or more; 1 spare disclosed separately",
    );
    expect(wear).toHaveTextContent("at the latest reading");
    expect(within(wear).getByRole("link", { name: "See the list" })).toHaveAttribute(
      "href",
      "/exceptions?rule=FR-EXC-035&depot=d1",
    );
  });

  it("says one day and one running position in the singular", () => {
    const base = dashboardBody();
    renderWithActor(
      <Panels
        body={dashboardBody({
          inflationCompliance: { ...INFLATION_PERIOD, windowDays: 1 },
          removalForecast: { ...FORECAST_DUE, horizonDays: 1 },
          irregularWear: { ...base.irregularWear, running: 1 },
        })}
        canClearDepotFilter={false}
      />,
      { withRouter: true },
    );
    expect(
      screen.getByText(/^Configured window: 1 day, 24 Aug 2026 to 23 Sept? 2026\./),
    ).toBeInTheDocument();
    expect(screen.getByRole("article", { name: "Replacement window opens" })).toHaveTextContent(
      /within 1 day of 22 Sept? 2026/,
    );
    expect(screen.getByRole("article", { name: "Irregular wear" })).toHaveTextContent(
      "running position with a spread of 4.0 mm or more",
    );
  });

  it("names an empty inflation period rather than drawing an empty table", () => {
    const base = dashboardBody().inflationCompliance;
    renderWithActor(
      <Panels
        body={dashboardBody({ inflationCompliance: { ...base, bands: [] } })}
        canClearDepotFilter={false}
      />,
      { withRouter: true },
    );
    const panel = screen.getByRole("region", { name: "Inflation compliance" });
    expect(within(panel).getByText("No readings in the period")).toBeInTheDocument();
  });

  it("names an unconfigured horizon and spread instead of showing 0", () => {
    renderWithActor(
      <Panels
        body={dashboardBody({
          removalForecast: {
            horizonDays: null,
            from: "2026-09-22",
            unavailable: "NO_HORIZON",
            judgedAt: "TODAY",
            dueCount: null,
          },
          irregularWear: {
            ...dashboardBody().irregularWear,
            spreadWarnMm: null,
            running: 0,
            spare: 0,
          },
        })}
        canClearDepotFilter={false}
      />,
      { withRouter: true },
    );
    expect(screen.getByRole("article", { name: "Replacement window opens" })).toHaveTextContent(
      "No forecast horizon is configured for this tenant.",
    );
    expect(screen.getByRole("article", { name: "Irregular wear" })).toHaveTextContent(
      "No width spread is configured for this tenant.",
    );
  });

  it("lists the spares from their own endpoint", async () => {
    renderWithActor(<Panels body={dashboardBody()} canClearDepotFilter={false} />, {
      withRouter: true,
    });
    const panel = await screen.findByRole("region", { name: "Spares" });
    expect(await within(panel).findByRole("cell", { name: "2102BACS" })).toBeInTheDocument();
    expect(panel).toHaveTextContent("on the tenant's calendar day");
    expect(within(panel).getByRole("cell", { name: "2.0 mm" })).toBeInTheDocument();
    expect(within(panel).getByRole("cell", { name: "inspection reading" })).toBeInTheDocument();
    expect(
      within(panel).getByRole("cell", { name: "23 Jul 2026, 61 days ago" }),
    ).toBeInTheDocument();
    expect(within(panel).getByRole("cell", { name: "935" })).toBeInTheDocument();
  });

  it("dates a spare's last measurement on the tenant's calendar", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          respond(200, {
            scope: { level: "TENANT", depotCount: 0, depot: null },
            judgedAt: "TENANT_TODAY",
            spares: [spareRow({ tyreId: "s1", lastMeasuredAt: "2026-07-23T22:30:00Z" })],
          }),
        ),
      ),
    );
    renderWithActor(<Panels body={dashboardBody()} canClearDepotFilter={false} />, {
      withRouter: true,
    });
    const panel = await screen.findByRole("region", { name: "Spares" });
    expect(
      await within(panel).findByRole("cell", { name: "24 Jul 2026, 61 days ago" }),
    ).toBeInTheDocument();
  });

  it("names an empty spares list", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) =>
        Promise.resolve(
          requestedUrl(input) === "/api/onboarding-progress"
            ? respond(200, onboardingProgress())
            : respond(200, {
                scope: { level: "TENANT", depotCount: 0, depot: null },
                judgedAt: "TENANT_TODAY",
                spares: [],
              }),
        ),
      ),
    );
    renderWithActor(<Panels body={dashboardBody()} canClearDepotFilter={false} />, {
      withRouter: true,
    });
    const panel = await screen.findByRole("region", { name: "Spares" });
    expect(await within(panel).findByText("No spares")).toBeInTheDocument();
    expect(
      within(panel).getByText("No spare position carries a tyre in this view."),
    ).toBeInTheDocument();
  });
});

describe("DashboardPanels spare age", () => {
  it("a spare's last measured shows its age", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          respond(200, {
            scope: { level: "TENANT", depotCount: 0, depot: null },
            judgedAt: "TENANT_TODAY",
            spares: [
              spareRow({ tyreId: "s1", daysSinceMeasured: 4 }),
              spareRow({
                tyreId: "s2",
                displayCode: "2102BACT",
                lastMeasuredAt: null,
                measuredSource: null,
                daysSinceMeasured: null,
              }),
            ],
          }),
        ),
      ),
    );
    renderWithActor(<Panels body={dashboardBody()} canClearDepotFilter={false} />, {
      withRouter: true,
    });
    const panel = await screen.findByRole("region", { name: "Spares" });
    expect(
      await within(panel).findByRole("cell", { name: "23 Jul 2026, 4 days ago" }),
    ).toBeInTheDocument();
    expect(within(panel).getByRole("cell", { name: "never" })).toBeInTheDocument();
    const table = within(panel).getByRole("table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["Tyre", "Unit", "Position", "Tread", "Source", "Last measured", "Age (days)"]);
  });
});
