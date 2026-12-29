import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AtRiskBody, TyreAtRisk } from "../api/dashboard";
import {
  atRiskTyre,
  dashboardBody,
  onboardingProgress,
  renderWithActor,
  requestedUrl,
  respond,
} from "../test/fixtures";
import { fakeServer, ok, refuse } from "../test/fakeServer";
import { forceNarrow } from "../test/media";
import { expectNoLegalClaim } from "../test/spoken";
import AtRisk from "./AtRisk";

function atRiskBody(overrides: Partial<AtRiskBody> = {}): AtRiskBody {
  const { running, spare } = dashboardBody().valueAtRisk;
  return {
    scope: { level: "TENANT", depotCount: 0, depot: null },
    judgedAt: "TODAY",
    running,
    spare,
    tyres: [
      atRiskTyre({ tyreId: "t1" }),
      atRiskTyre({
        tyreId: "t2",
        isSpare: true,
        positionCode: "S",
        currentTreadMm: 2,
        treadSource: "AUDIT",
        readAt: null,
        treadAgeDays: null,
        casingValue: null,
        casingBasis: "UNVALUED",
      }),
    ],
    ...overrides,
  };
}

function stubAtRisk(body: AtRiskBody = atRiskBody(), status = 200) {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const url = requestedUrl(input);
      if (url.startsWith("/api/valuation/at-risk")) {
        return Promise.resolve(
          status === 200
            ? respond(200, body)
            : respond(status, { code: "internal", message: "no" }),
        );
      }
      if (url.startsWith("/api/depots")) {
        return Promise.resolve(respond(200, [{ id: "d1", name: "Johannesburg", type: "DEPOT" }]));
      }
      if (url === "/api/onboarding-progress") {
        return Promise.resolve(respond(200, onboardingProgress()));
      }
      return Promise.resolve(respond(404, { code: "not_found", message: "no" }));
    }),
  );
}

function atRiskCalls(): string[] {
  return vi
    .mocked(fetch)
    .mock.calls.map((c) => requestedUrl(c[0]))
    .filter((u) => u.startsWith("/api/valuation/at-risk"));
}

beforeEach(() => {
  stubAtRisk();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AtRisk", () => {
  it("lists every at-risk tyre with its tread, its source, its casing value and the basis", async () => {
    renderWithActor(<AtRisk />, { capabilities: ["ViewFleet", "ViewValuation"], withRouter: true });
    const table = await screen.findByRole("table", {
      name: "Tyres at or below the removal threshold",
    });
    await waitFor(() => expect(table).not.toHaveAttribute("aria-busy"));
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(within(table).getByRole("cell", { name: "1.0 mm of 4.0 mm" })).toBeInTheDocument();
    expect(within(table).getByRole("cell", { name: "2.0 mm of 4.0 mm" })).toBeInTheDocument();
    expect(within(table).getAllByRole("cell", { name: "inspection reading" })).toHaveLength(1);
    expect(
      within(table).getAllByRole("cell", { name: "measured outside an inspection" }),
    ).toHaveLength(1);
    expect(within(table).getByRole("cell", { name: "R1,837.50" })).toBeInTheDocument();
    expect(within(table).getByRole("cell", { name: "audit valuation" })).toBeInTheDocument();
    expect(within(table).getByRole("cell", { name: "Not valued" })).toBeInTheDocument();
    expect(within(table).getByRole("cell", { name: "not valued" })).toBeInTheDocument();
    expect(within(table).getByRole("cell", { name: "not dated" })).toBeInTheDocument();
    expect(
      within(table).getByRole("cell", { name: "23 Jul 2026 07:46, 90 days ago" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("article", { name: "Running" })).toHaveTextContent("R16,537.50");
    expect(screen.getByRole("article", { name: "Spares" })).toHaveTextContent("R1,837.50");
    expect(screen.getByText(/judged today/)).toBeInTheDocument();
    expectNoLegalClaim(document.body);
  });

  it("qualifies each class as the hero does, one tyre in the singular", async () => {
    renderWithActor(<AtRisk />, { capabilities: ["ViewFleet", "ViewValuation"], withRouter: true });
    const running = await screen.findByRole("article", { name: "Running" });
    expect(
      within(running).getByText(
        "9 tyres: 0 at actual cost, 9 estimated or audit, of which 9 audit; 0 unvalued",
      ),
    ).toBeInTheDocument();
    const spares = screen.getByRole("article", { name: "Spares" });
    expect(
      within(spares).getByText(
        "1 tyre: 0 at actual cost, 1 estimated or audit, of which 1 audit; 0 unvalued",
      ),
    ).toBeInTheDocument();
  });

  it("reads each count of the running class from its own field", async () => {
    const { running } = dashboardBody().valueAtRisk;
    stubAtRisk(
      atRiskBody({
        running: {
          ...running,
          tyreCount: 9,
          actualCount: 1,
          estimatedOrAuditCount: 6,
          auditCount: 4,
          unvaluedCount: 2,
        },
      }),
    );
    renderWithActor(<AtRisk />, { capabilities: ["ViewFleet", "ViewValuation"], withRouter: true });
    const tile = await screen.findByRole("article", { name: "Running" });
    expect(
      within(tile).getByText(
        "9 tyres: 1 at actual cost, 6 estimated or audit, of which 4 audit; 2 unvalued",
      ),
    ).toBeInTheDocument();
  });

  it("sends the depot from the URL and names it", async () => {
    renderWithActor(<AtRisk />, {
      capabilities: ["ViewFleet", "ViewValuation"],
      withRouter: true,
      initialEntries: ["/at-risk?depot=d1"],
    });
    expect(
      await screen.findByText(
        "Tyres at or below the removal threshold, furthest below first, judged today, at Johannesburg",
      ),
    ).toBeInTheDocument();
    expect(atRiskCalls()).toEqual(["/api/valuation/at-risk?depot=d1"]);
  });

  it("reads an empty depot in the URL as no depot", async () => {
    renderWithActor(<AtRisk />, {
      capabilities: ["ViewFleet", "ViewValuation"],
      withRouter: true,
      initialEntries: ["/at-risk?depot="],
    });
    expect(
      await screen.findByText(
        "Tyres at or below the removal threshold, furthest below first, judged today",
      ),
    ).toBeInTheDocument();
    expect(atRiskCalls()).toEqual(["/api/valuation/at-risk"]);
    expect(
      vi.mocked(fetch).mock.calls.some((c) => requestedUrl(c[0]).startsWith("/api/depots")),
    ).toBe(false);
  });

  it("explains a failed load rather than an empty list", async () => {
    stubAtRisk(atRiskBody(), 500);
    renderWithActor(<AtRisk />, { capabilities: ["ViewFleet", "ViewValuation"], withRouter: true });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We could not load the tyres at risk.",
    );
    expect(screen.queryByText("Nothing at or below the removal threshold")).toBeNull();
  });

  it("says none at risk for an empty class and names the empty list", async () => {
    const empty = {
      tyreCount: 0,
      actualCount: 0,
      estimatedOrAuditCount: 0,
      auditCount: 0,
      unvaluedCount: 0,
      casingValueAtRisk: null,
    };
    stubAtRisk(atRiskBody({ running: empty, spare: empty, tyres: [] }));
    renderWithActor(<AtRisk />, { capabilities: ["ViewFleet", "ViewValuation"], withRouter: true });
    const running = await screen.findByRole("article", { name: "Running" });
    expect(within(running).getByText("None at risk")).toBeInTheDocument();
    const spares = screen.getByRole("article", { name: "Spares" });
    expect(within(spares).getByText("None at risk")).toBeInTheDocument();
    expect(screen.queryByText("Not valued")).toBeNull();
    expect(
      screen.getByText("Tyres at or below the removal threshold, judged today"),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("heading", {
        level: 2,
        name: "Nothing at or below the removal threshold",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Every fitted tyre in this view reads above the configured removal threshold.",
      ),
    ).toBeInTheDocument();
  });

  it("refetches the list when Refresh is pressed", async () => {
    renderWithActor(<AtRisk />, { capabilities: ["ViewFleet", "ViewValuation"], withRouter: true });
    await screen.findByRole("article", { name: "Running" });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Refresh" })).not.toHaveAttribute("aria-disabled"),
    );
    expect(atRiskCalls()).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(atRiskCalls()).toHaveLength(2));
  });

  it("names the tenant's zone under the list", async () => {
    renderWithActor(<AtRisk />, { capabilities: ["ViewFleet", "ViewValuation"], withRouter: true });
    await screen.findByRole("article", { name: "Running" });
    expect(screen.getByText(/^Times are Africa\/Johannesburg\.$/)).toBeInTheDocument();
  });

  it("heads its two tiles at level 2", async () => {
    renderWithActor(<AtRisk />, { capabilities: ["ViewFleet", "ViewValuation"], withRouter: true });
    expect(await screen.findByRole("heading", { level: 2, name: "Running" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Spares" })).toBeInTheDocument();
  });

  describe("on a phone", () => {
    let restore: () => void;

    beforeEach(() => {
      restore = forceNarrow();
    });

    afterEach(() => {
      restore();
    });

    it("heads each card at level 2", async () => {
      renderWithActor(<AtRisk />, {
        capabilities: ["ViewFleet", "ViewValuation"],
        withRouter: true,
      });
      const list = await screen.findByRole("list", {
        name: "Tyres at or below the removal threshold",
      });
      await waitFor(() => expect(list).not.toHaveAttribute("aria-busy"));
      expect(within(list).getAllByRole("heading", { level: 2 })).toHaveLength(2);
    });
  });
});

describe("AtRisk tread age", () => {
  const headers = (t: HTMLElement) =>
    within(t)
      .getAllByRole("columnheader")
      .map((h) => h.textContent);

  async function tableOf(tyre: TyreAtRisk) {
    stubAtRisk(atRiskBody({ tyres: [tyre] }));
    renderWithActor(<AtRisk />, { capabilities: ["ViewFleet", "ViewValuation"], withRouter: true });
    const table = await screen.findByRole("table", {
      name: "Tyres at or below the removal threshold",
    });
    await waitFor(() => expect(table).not.toHaveAttribute("aria-busy"));
    return table;
  }

  it("shows a read's age beside its date", async () => {
    const table = await tableOf(atRiskTyre({ tyreId: "t1", treadAgeDays: 1 }));
    expect(
      within(table).getByRole("cell", { name: "23 Jul 2026 07:46, 1 day ago" }),
    ).toBeInTheDocument();
  });

  it("says that a read with no date is not dated", async () => {
    const table = await tableOf(
      atRiskTyre({ tyreId: "t2", treadSource: "AUDIT", readAt: null, treadAgeDays: null }),
    );
    expect(within(table).getByRole("cell", { name: "not dated" })).toBeInTheDocument();
  });

  it("gives the age no column of its own", async () => {
    const table = await tableOf(atRiskTyre({ tyreId: "t1" }));
    expect(headers(table)).toEqual([
      "Tyre",
      "Unit",
      "Position",
      "Tread against threshold",
      "Tread source",
      "Read at",
      "Casing value",
      "Basis",
    ]);
  });
});

describe("AtRisk while a depot hides the tyres or a read fails", () => {
  const LIST = "GET /api/valuation/at-risk";
  const DEPOTS = "GET /api/depots";
  const open = (address: string) =>
    renderWithActor(<AtRisk />, {
      capabilities: ["ViewFleet", "ViewValuation"],
      withRouter: true,
      initialEntries: [address],
    });

  it("keeps the rows and both money tiles through a refresh that fails", async () => {
    const server = fakeServer({ [LIST]: ok(atRiskBody()) });
    open("/at-risk");
    await screen.findByRole("article", { name: "Running" });
    server.now(LIST, refuse(500, "internal", "no"));
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText("We could not check the tyres at risk.")).toBeVisible();
    expect(screen.getAllByRole("row")).toHaveLength(3);
    expect(screen.getByRole("article", { name: "Running" })).toHaveTextContent("R16,537.50");
    expect(screen.getByRole("article", { name: "Spares" })).toHaveTextContent("R1,837.50");
    expect(screen.getByText(/^Read at \d\d:\d\d$/)).toBeVisible();
  });

  it("names the depot that hides the tyres, and Clear it brings them back", async () => {
    fakeServer({
      [`${LIST}?depot=d1`]: ok(atRiskBody({ tyres: [] })),
      [DEPOTS]: ok([{ id: "d1", name: "Johannesburg", type: "DEPOT" }]),
      [LIST]: ok(atRiskBody()),
    });
    open("/at-risk?depot=d1");
    expect(await screen.findByText("Johannesburg may be hiding the rest.")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Clear it" }));
    expect(await screen.findAllByRole("row")).toHaveLength(3);
    expect(screen.getByRole("heading", { level: 1, name: "Value at risk" })).toHaveFocus();
  });

  it("says each failure once when the depots and the list both fail", async () => {
    fakeServer({
      [`${LIST}?depot=d1`]: refuse(500, "internal", "no"),
      [DEPOTS]: refuse(500, "internal", "no"),
    });
    open("/at-risk?depot=d1");
    expect(await screen.findAllByText("We could not load the tyres at risk.")).toHaveLength(1);
    expect(await screen.findAllByText("We could not load the depots.")).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(2);
  });
});
