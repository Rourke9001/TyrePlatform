import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import { MemoryRouter } from "react-router";

import { ReportedDifferences } from "./ReportedDifferences";
import { ActorContext } from "../../auth/actorContext";
import type { ReportedDifference } from "../../api/observations";
import type { TyreDifference } from "../../api/tyreDifferences";
import { observationsKey } from "../unit/queryKeys";
import { me, requestedUrl, respond, testQueryClient } from "../../test/fixtures";

function report(overrides: Partial<ReportedDifference> & { id: string }): ReportedDifference {
  return {
    inspectionId: "i1",
    startedAt: "2026-09-07T05:30:00Z",
    submittedAt: "2026-09-07T05:33:00Z",
    driver: { id: "d1", displayName: "Sipho" },
    rig: { id: "r1", motiveFleetNumber: "HORSE-1", members: ["HORSE-1", "LINK-1", "LINK-2"] },
    observed: ["HORSE-1", "LINK-1"],
    removed: ["LINK-2"],
    stale: false,
    ...overrides,
  };
}

function tyreReport(overrides: Partial<TyreDifference> = {}): TyreDifference {
  return {
    id: "w1",
    inspectionId: "i9",
    startedAt: "2026-12-09T05:30:00Z",
    submittedAt: "2026-12-09T05:33:00Z",
    driver: { id: "d1", displayName: "Sipho" },
    unit: { id: "u14", fleetNumber: "H14" },
    position: { id: "p5", code: "5" },
    tyre: { id: "t42", code: "T-0042" },
    reports: 1,
    ...overrides,
  };
}

// Each list answered by its path, so the two reads can settle in any order;
// a POST takes the next queued answer, and the lists then read again.
const served: {
  rig: ReportedDifference[];
  tyres: TyreDifference[] | number;
  posts: Response[];
} = { rig: [], tyres: [], posts: [] };

function serve(rig: ReportedDifference[], tyres: TyreDifference[] | number = []) {
  served.rig = rig;
  served.tyres = tyres;
  served.posts = [];
  vi.mocked(fetch).mockImplementation((input, init) => {
    const url = requestedUrl(input);
    if (init?.method === "POST") {
      return Promise.resolve(served.posts.shift() ?? respond(500, {}));
    }
    if (url === "/api/combinations/observations") return Promise.resolve(respond(200, served.rig));
    if (url === "/api/tyre-differences") {
      return Promise.resolve(
        typeof served.tyres === "number"
          ? respond(served.tyres, { code: "internal", message: "no" })
          : respond(200, served.tyres),
      );
    }
    throw new Error(`unstubbed ${url}`);
  });
}

function posted(): [string, unknown][] {
  return vi
    .mocked(fetch)
    .mock.calls.flatMap(([input, init]): [string, unknown][] =>
      init?.method === "POST" && typeof init.body === "string"
        ? [[requestedUrl(input), JSON.parse(init.body)]]
        : [],
    );
}

// The client comes back too: the empty-list test needs the query cache's own
// settle signal (see below).
function renderSection(
  capabilities: string[] = ["ViewFleet", "ManageAssignments", "ManageAssets"],
) {
  const client = testQueryClient();
  const view = render(
    <ActorContext.Provider value={{ actor: me({ capabilities }), settled: true }}>
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ReportedDifferences />
        </MemoryRouter>
      </QueryClientProvider>
    </ActorContext.Provider>,
  );
  return { ...view, client };
}

describe("reported differences", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders nothing when the list is empty", async () => {
    serve([]);
    const { client } = renderSection();

    // The settle signal is the query cache's own status, not "fetch was
    // called": that fires before the mock's Promise resolves, so it would
    // pass whether or not the empty-list branch ran.
    await waitFor(() =>
      expect(client.getQueryState(observationsKey("default"))?.status).toBe("success"),
    );
    expect(screen.queryByRole("heading", { name: "Reported differences" })).not.toBeInTheDocument();
  });

  it("renders the driver's sentence", async () => {
    serve([report({ id: "o1" })]);
    renderSection();

    expect(
      await screen.findByText(
        /Sipho reported on .* that LINK-2 was not coupled to HORSE-1's rig\./,
      ),
    ).toBeInTheDocument();
  });

  it("posts the note and re-fetches the list on Apply", async () => {
    serve([report({ id: "o1" })]);
    renderSection();
    await screen.findByRole("button", { name: "Apply" });

    await userEvent.type(screen.getByLabelText("Note"), "seen in the yard");

    served.posts.push(respond(200, { resultingRigId: null }));
    served.rig = [];
    await userEvent.click(screen.getByRole("button", { name: "Apply" }));

    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0]).toStrictEqual([
      "/api/combinations/observations/o1/apply",
      { note: "seen in the yard" },
    ]);
    // NFR-USE-010: the confirmation outlives the card, which the refetch
    // has emptied away.
    expect(await screen.findByRole("status")).toHaveTextContent(
      "The report on HORSE-1's rig was applied.",
    );
  });

  it("confirms a dismissal in a status line", async () => {
    serve([report({ id: "o1" })]);
    renderSection();
    await screen.findByRole("button", { name: "Dismiss" });

    await userEvent.type(screen.getByLabelText("Note"), "not our rig");
    served.posts.push(new Response(null, { status: 204 }));
    served.rig = [];
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    expect(await screen.findByRole("status")).toHaveTextContent(
      "The report on HORSE-1's rig was dismissed.",
    );
  });

  it("keeps Dismiss disabled until the note is non-blank", async () => {
    serve([report({ id: "o1" })]);
    renderSection();
    const dismiss = await screen.findByRole("button", { name: "Dismiss" });
    expect(dismiss).toBeDisabled();

    await userEvent.type(screen.getByLabelText("Note"), "   ");
    expect(dismiss).toBeDisabled();

    await userEvent.type(screen.getByLabelText("Note"), "reason");
    expect(dismiss).toBeEnabled();
  });

  it("offers no Apply on a stale report", async () => {
    serve([report({ id: "o1", stale: true })]);
    renderSection();

    await screen.findByRole("button", { name: "Dismiss" });
    expect(screen.queryByRole("button", { name: "Apply" })).not.toBeInTheDocument();
    expect(screen.getByText("This rig has since ended; dismiss the report.")).toBeInTheDocument();
  });

  it("shows the sentence and no controls to a ViewFleet-only reader", async () => {
    serve([report({ id: "o1" })]);
    renderSection(["ViewFleet"]);

    expect(
      await screen.findByText(
        /Sipho reported on .* that LINK-2 was not coupled to HORSE-1's rig\./,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Apply" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Dismiss" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Note")).not.toBeInTheDocument();
  });

  // TYRE-448 (spec D6, U287 item 2): a driver's tyre report, listed under the
  // rig reports, with Dismiss and no Apply.
  it("lists a tyre report in the yard's words, with the way to the unit and the inspection", async () => {
    serve([], [tyreReport({ reports: 3 })]);
    renderSection();
    expect(
      await screen.findByText(
        /^Sipho reported on .* that the tyre at H14 position 5 is not T-0042\.$/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Reported differences" })).toBeInTheDocument();
    expect(screen.getByText("Reported 3 times")).toBeInTheDocument();
    expect(
      screen.getByText("Record the tyre change on the unit's page, or dismiss this report."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open unit" })).toHaveAttribute(
      "href",
      "/fleet/units/u14",
    );
    expect(screen.getByRole("link", { name: "Open inspection" })).toHaveAttribute(
      "href",
      "/fleet/units/u14/inspections/i9",
    );
    expect(
      screen.getByText("For example: tapped by mistake, or checked and the record is right."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Apply" })).not.toBeInTheDocument();
  });

  it("says nothing of the count for a report made once", async () => {
    serve([], [tyreReport()]);
    renderSection();
    await screen.findByText(/is not T-0042/);
    expect(screen.queryByText(/^Reported \d+ times$/)).toBeNull();
  });

  it("dismisses a tyre report with its reason and says so", async () => {
    serve([], [tyreReport()]);
    renderSection();
    const dismiss = await screen.findByRole("button", { name: "Dismiss" });
    expect(dismiss).toBeDisabled();
    await userEvent.type(screen.getByLabelText(/^Reason/), "tapped by mistake");
    served.posts.push(new Response(null, { status: 204 }));
    served.tyres = [];
    await userEvent.click(dismiss);
    expect(await screen.findByRole("status")).toHaveTextContent(
      "The report on H14 position 5 was dismissed.",
    );
    expect(posted()).toStrictEqual([
      ["/api/tyre-differences/w1/dismiss", { note: "tapped by mistake" }],
    ]);
  });

  it("shows a refusal's own words", async () => {
    serve([], [tyreReport()]);
    renderSection();
    await userEvent.type(await screen.findByLabelText(/^Reason/), "checked");
    served.posts.push(
      respond(422, {
        code: "TY022",
        message: "this report has left the list: it was dismissed, or the tyre has moved",
      }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(
      await screen.findByText(
        "this report has left the list: it was dismissed, or the tyre has moved",
      ),
    ).toBeInTheDocument();
  });

  it("offers no reason and no Dismiss without ManageAssets", async () => {
    serve([], [tyreReport()]);
    renderSection(["ViewFleet"]);
    await screen.findByText(/is not T-0042/);
    expect(screen.queryByRole("button", { name: "Dismiss" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Reason/)).not.toBeInTheDocument();
  });

  it("lists the rig reports first, unchanged", async () => {
    serve([report({ id: "o1" })], [tyreReport()]);
    renderSection();
    const rig = await screen.findByText(/LINK-2 was not coupled/);
    const tyre = await screen.findByText(/is not T-0042/);
    expect(rig.compareDocumentPosition(tyre) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // Lead's call 24 (M15): an API older than the web, or a failed read, shows
  // the rig reports alone and no error.
  it.each([404, 500])("shows the rig reports when the tyre list answers %i", async (status) => {
    serve([report({ id: "o1" })], status);
    renderSection();
    expect(await screen.findByText(/LINK-2 was not coupled/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
