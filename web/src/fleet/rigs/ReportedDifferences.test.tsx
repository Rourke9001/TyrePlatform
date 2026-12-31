import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import { MemoryRouter } from "react-router";

import { ReportedDifferences } from "./ReportedDifferences";
import { ActorContext } from "../../auth/actorContext";
import type { ReportedDifference } from "../../api/observations";
import { officeQueryClient } from "../../api/queryClient";
import type { TyreDifference } from "../../api/tyreDifferences";
import { PageReads } from "../../office/PageReads";
import { observationsKey } from "../unit/queryKeys";
import {
  requestedUrl,
  respond,
  respondNoContent,
  signedInAs,
  testQueryClient,
} from "../../test/fixtures";
import { statusLine, statusLines } from "../../test/statusLines";

function report(overrides: Partial<ReportedDifference> & { id: string }): ReportedDifference {
  return {
    inspectionId: "i1",
    startedAt: "2026-10-07T05:30:00Z",
    submittedAt: "2026-10-08T05:33:00Z",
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
    submittedAt: "2026-12-10T05:33:00Z",
    driver: { id: "d1", displayName: "Sipho" },
    unit: { id: "u14", fleetNumber: "H14" },
    position: { id: "p5", code: "5" },
    tyre: { id: "t42", code: "T-0042" },
    reports: 1,
    ...overrides,
  };
}

const served: {
  rig: ReportedDifference[] | number;
  tyres: TyreDifference[] | number;
  posts: Response[];
} = { rig: [], tyres: [], posts: [] };

function answer(list: unknown[] | number): Promise<Response> {
  return Promise.resolve(
    typeof list === "number"
      ? respond(list, { code: "internal", message: "no" })
      : respond(200, list),
  );
}

function serve(rig: ReportedDifference[] | number, tyres: TyreDifference[] | number = []) {
  served.rig = rig;
  served.tyres = tyres;
  served.posts = [];
  vi.mocked(fetch).mockImplementation((input, init) => {
    const url = requestedUrl(input);
    if (init?.method === "POST") {
      return Promise.resolve(served.posts.shift() ?? respond(500, {}));
    }
    if (url === "/api/combinations/observations") return answer(served.rig);
    if (url === "/api/tyre-differences") return answer(served.tyres);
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

function clientWithTheAppsOwnTries(): QueryClient {
  const client = officeQueryClient();
  const { queries } = client.getDefaultOptions();
  client.setDefaultOptions({ queries: { ...queries, retryDelay: 0 } });
  return client;
}

function renderSection(
  capabilities: string[] = ["ViewFleet", "ManageAssignments", "ManageAssets"],
  client = testQueryClient(),
) {
  const view = render(
    <ActorContext.Provider value={signedInAs({ capabilities })}>
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <PageReads>
            <ReportedDifferences />
          </PageReads>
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

    await waitFor(() =>
      expect(client.getQueryState(observationsKey("default"))?.status).toBe("success"),
    );
    expect(screen.queryByRole("heading", { name: "Reported differences" })).not.toBeInTheDocument();
  });

  it("renders the driver's sentence with the day of the capture, not of the sending", async () => {
    serve([report({ id: "o1" })]);
    renderSection();

    expect(
      await screen.findByText(
        "Sipho reported on 07 Oct 2026 that LINK-2 was not coupled to HORSE-1's rig.",
      ),
    ).toBeInTheDocument();
  });

  it("posts the note on Apply, and confirms it once the card has gone", async () => {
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
    expect(await statusLine()).toHaveTextContent("The report on HORSE-1's rig was applied.");
    expect(screen.queryByRole("heading", { name: "Reported differences" })).toBeNull();
  });

  it("confirms a dismissal once the card has gone", async () => {
    serve([report({ id: "o1" })]);
    renderSection();
    await screen.findByRole("button", { name: "Dismiss" });

    await userEvent.type(screen.getByLabelText("Note"), "not our rig");
    served.posts.push(respondNoContent());
    served.rig = [];
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    expect(await statusLine()).toHaveTextContent("The report on HORSE-1's rig was dismissed.");
    expect(screen.queryByRole("heading", { name: "Reported differences" })).toBeNull();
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

  it("lists a tyre report in the yard's words, with the way to the unit and the inspection", async () => {
    serve([], [tyreReport({ reports: 3 })]);
    renderSection();
    expect(
      await screen.findByText(
        "Sipho reported on 09 Dec 2026 that the tyre at H14 position 5 is not T-0042.",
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
    served.posts.push(respondNoContent());
    served.tyres = [];
    await userEvent.click(dismiss);
    expect(await statusLine()).toHaveTextContent("The report on H14 position 5 was dismissed.");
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

  it.each([404, 500])(
    "keeps the rig reports when the tyre list answers %i, and says that those did not load",
    async (status) => {
      serve([report({ id: "o1" })], status);
      renderSection();
      expect(await screen.findByText(/LINK-2 was not coupled/)).toBeInTheDocument();
      expect(
        await screen.findByText("We could not load the reports on tyres."),
      ).toBeInTheDocument();
      expect(screen.getByText("Something went wrong on our side.")).toBeInTheDocument();

      served.tyres = [tyreReport()];
      await userEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(await screen.findByText(/is not T-0042/)).toBeInTheDocument();
      expect(statusLines()).toEqual([]);
    },
  );

  it.each([
    ["rigs", 500, []],
    ["tyres", [], 500],
  ])("says under its own title that the reports on %s did not load", async (which, rig, tyres) => {
    serve(rig, tyres);
    renderSection();
    const card = await screen.findByRole("region", { name: "Reported differences" });
    expect(
      await within(card).findByText(`We could not load the reports on ${which}.`),
    ).toBeInTheDocument();
    expect(statusLines()).toHaveLength(1);
  });

  it("stays and says so when both lists fail, also while they are asked for again", async () => {
    serve(500, 500);
    renderSection();
    const card = await screen.findByRole("region", { name: "Reported differences" });
    await waitFor(() => expect(statusLines(card)).toHaveLength(2));
    expect(within(card).getByText("We could not load the reports on rigs.")).toBeInTheDocument();

    vi.mocked(fetch).mockReturnValue(new Promise(() => undefined));
    const [again] = within(card).getAllByRole("button", { name: "Try again" });
    await userEvent.click(again);
    expect(card).toBeInTheDocument();
    expect(again).toHaveFocus();
  });

  const requestsFor = (path: string) =>
    vi.mocked(fetch).mock.calls.filter(([input]) => requestedUrl(input) === path).length;

  it.each([
    ["fail", 500, 4],
    ["are not there", 404, 1],
  ])(
    "asks for each list once over when both %s, and never shows an empty card",
    async (_, status, tries) => {
      serve(status, status);
      renderSection(undefined, clientWithTheAppsOwnTries());
      const card = await screen.findByRole("region", { name: "Reported differences" });
      expect(statusLines(card)).not.toHaveLength(0);
      await waitFor(() => expect(statusLines(card)).toHaveLength(2));
      expect(requestsFor("/api/combinations/observations")).toBe(tries);
      expect(requestsFor("/api/tyre-differences")).toBe(tries);
    },
  );

  it("asks for each list once when there is a report", async () => {
    serve([report({ id: "o1" })], []);
    renderSection(undefined, clientWithTheAppsOwnTries());
    await screen.findByText(/LINK-2 was not coupled/);
    expect(requestsFor("/api/combinations/observations")).toBe(1);
    expect(requestsFor("/api/tyre-differences")).toBe(1);
  });

  it("says nothing while it loads", async () => {
    vi.mocked(fetch).mockReturnValue(new Promise(() => undefined));
    renderSection();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("Reported differences")).toBeNull();
    expect(screen.queryByRole("region")).toBeNull();
    const lines = screen.getAllByRole("status");
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line).toBeEmptyDOMElement();
  });

  it("keeps the typed reason through a refresh that fails", async () => {
    serve([], [tyreReport()]);
    const { client } = renderSection();
    const reason = await screen.findByLabelText(/^Reason/);
    await userEvent.type(reason, "tapped by mistake");
    serve(500, 500);
    await act(() => client.refetchQueries());
    expect(
      await screen.findByText("We could not check the reports on rigs and the reports on tyres."),
    ).toBeInTheDocument();
    expect(reason).toHaveValue("tapped by mistake");
    expect(reason).toHaveFocus();
  });
});
