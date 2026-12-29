import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ExceptionRow } from "../api/dashboard";
import { depotsKey } from "../fleet/unit/queryKeys";
import {
  exceptionRow,
  onboardingProgress,
  renderWithActor,
  requestedUrl,
  respond,
  testQueryClient,
} from "../test/fixtures";
import { fakeServer, held, ok, refuse } from "../test/fakeServer";
import { forceNarrow } from "../test/media";
import { expectNoLegalClaim } from "../test/spoken";
import Exceptions from "./Exceptions";

const rows = [
  exceptionRow({ subjectId: "a" }),
  exceptionRow({
    subjectId: "b",
    ruleCode: "FR-EXC-035",
    ruleName: "Irregular wear across the tread",
    severity: "WARNING",
    urgent: false,
    positionCode: "5",
    displayCode: "2102BAC5",
    measureMm: 4,
    thresholdMm: 4,
  }),
  exceptionRow({
    subjectId: "c",
    ruleCode: "FR-EXC-036",
    ruleName: "Dual-mate mismatch",
    severity: "WARNING",
    urgent: false,
    subjectType: "POSITION_PAIR",
    fleetNumber: "LINK6",
    positionCode: "8",
    positionCode2: "7",
    measureMm: 7,
    thresholdMm: 3,
  }),
  exceptionRow({
    subjectId: "d",
    ruleCode: "FR-EXC-022",
    ruleName: "Pressure dangerously under",
    fleetNumber: "LINK6",
    positionCode: "6",
    measureMm: null,
    thresholdMm: null,
    measurePct: 26.666666666666668,
    thresholdPct: 80,
  }),
  exceptionRow({
    subjectId: "e",
    positionCode: "8",
    displayCode: "2102BAC8",
    state: "CLOSED",
    open: false,
    closedAt: "2026-07-24T08:00:00Z",
  }),
];

function stubExceptions(served: ExceptionRow[] = rows, status = 200) {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const url = requestedUrl(input);
      if (url.startsWith("/api/exceptions")) {
        if (status !== 200) {
          return Promise.resolve(respond(status, { code: "internal", message: "no" }));
        }
        const state = new URL(url, "http://test").searchParams.get("state") ?? "open";
        return Promise.resolve(
          respond(200, {
            scope: { level: "TENANT", depotCount: 0, depot: null },
            judgedAt: "SUBMITTED_AT",
            exceptions: served.filter((r) =>
              state === "all" ? true : state === "closed" ? !r.open : r.open,
            ),
          }),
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

beforeEach(() => {
  stubExceptions();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Exceptions", () => {
  it("lists every row with the rule, the severity as a word, the measure against its threshold and the clock", async () => {
    renderWithActor(<Exceptions />, { capabilities: ["ViewFleet"], withRouter: true });
    const table = await screen.findByRole("table", { name: "Exceptions" });
    await waitFor(() => expect(table).not.toHaveAttribute("aria-busy"));
    expect(within(table).getAllByRole("row")).toHaveLength(5);
    expect(
      within(table).getByRole("cell", { name: "Irregular wear across the tread FR-EXC-035" }),
    ).toBeInTheDocument();
    expect(within(table).getByRole("cell", { name: "1.0 mm of 4.0 mm" })).toBeInTheDocument();
    expect(within(table).getByRole("cell", { name: "7.0 mm of 3.0 mm" })).toBeInTheDocument();
    expect(within(table).getByRole("cell", { name: "27% of 80%" })).toBeInTheDocument();
    expect(within(table).getByRole("cell", { name: "8 and 7" })).toBeInTheDocument();
    expect(within(table).getAllByText("Warning")).toHaveLength(2);
    expect(
      within(table).getAllByRole("cell", { name: "23 Jul 2026 07:46, 90 days ago" }),
    ).toHaveLength(4);
    expect(within(table).getAllByRole("cell", { name: "Raised" })).toHaveLength(4);
    expect(within(table).getAllByRole("cell", { name: "Nobody" })).toHaveLength(4);
    expect(
      screen.getByText("4 exceptions, critical first, then longest open, as inspected"),
    ).toBeInTheDocument();
    expect(screen.getByText(/^Times are Africa\/Johannesburg\./)).toBeInTheDocument();
    expectNoLegalClaim(document.body);
  });

  it("sends the URL's filters to the API", async () => {
    renderWithActor(<Exceptions />, {
      capabilities: ["ViewFleet"],
      withRouter: true,
      initialEntries: ["/exceptions?severity=CRITICAL&rule=FR-EXC-020&status=closed&mine=true"],
    });
    await screen.findByRole("table", { name: "Exceptions" });
    const calls = vi.mocked(fetch).mock.calls.map((c) => requestedUrl(c[0]));
    expect(calls).toContain(
      "/api/exceptions?severity=CRITICAL&rule=FR-EXC-020&state=closed&assignee=me",
    );
    expect(screen.getByRole("checkbox", { name: "Assigned to me" })).toBeChecked();
  });

  it("filters by status and by who it is assigned to", async () => {
    const user = userEvent.setup();
    renderWithActor(<Exceptions />, { capabilities: ["ViewFleet"], withRouter: true });
    await screen.findByText("4 exceptions, critical first, then longest open, as inspected");
    await user.click(screen.getByRole("checkbox", { name: "Assigned to me" }));
    await waitFor(() => {
      const calls = vi.mocked(fetch).mock.calls.map((c) => requestedUrl(c[0]));
      expect(calls.filter((u) => u.startsWith("/api/exceptions")).at(-1)).toBe(
        "/api/exceptions?assignee=me",
      );
    });
    const status = screen.getByRole("combobox", { name: "Status" });
    expect(status).toHaveDisplayValue("Open");
    await user.selectOptions(status, "Closed");
    await waitFor(() => {
      const calls = vi.mocked(fetch).mock.calls.map((c) => requestedUrl(c[0]));
      expect(calls.filter((u) => u.startsWith("/api/exceptions")).at(-1)).toBe(
        "/api/exceptions?state=closed&assignee=me",
      );
    });
  });

  it("links each rule to its record", async () => {
    renderWithActor(<Exceptions />, { capabilities: ["ViewFleet"], withRouter: true });
    const table = await screen.findByRole("table", { name: "Exceptions" });
    await waitFor(() => expect(table).not.toHaveAttribute("aria-busy"));
    expect(
      within(table).getByRole("link", { name: "Irregular wear across the tread FR-EXC-035" }),
    ).toHaveAttribute("href", "/exceptions/x-b");
  });

  it("marks only a critical row with the critical edge", async () => {
    renderWithActor(<Exceptions />, { capabilities: ["ViewFleet"], withRouter: true });
    const table = await screen.findByRole("table", { name: "Exceptions" });
    await waitFor(() => expect(table).not.toHaveAttribute("aria-busy"));
    const rowOf = (name: string) => within(table).getByRole("cell", { name }).closest("tr");
    expect(rowOf("Pressure dangerously under FR-EXC-022")).toHaveAttribute("data-tone", "critical");
    expect(rowOf("Irregular wear across the tread FR-EXC-035")).not.toHaveAttribute("data-tone");
    expect(rowOf("Dual-mate mismatch FR-EXC-036")).not.toHaveAttribute("data-tone");
  });

  it("shows a closed record only under All or Closed", async () => {
    renderWithActor(<Exceptions />, {
      capabilities: ["ViewFleet"],
      withRouter: true,
      initialEntries: ["/exceptions?status=all"],
    });
    const table = await screen.findByRole("table", { name: "Exceptions" });
    await waitFor(() => expect(table).not.toHaveAttribute("aria-busy"));
    expect(within(table).getAllByRole("row")).toHaveLength(6);
    expect(within(table).getByRole("cell", { name: "Closed" })).toBeInTheDocument();
    expect(
      screen.getByText("5 exceptions, open first, then closed, as inspected"),
    ).toBeInTheDocument();
  });

  it("says that Closed may hide the rest of an empty list", async () => {
    stubExceptions(rows.filter((r) => r.open));
    renderWithActor(<Exceptions />, {
      capabilities: ["ViewFleet"],
      withRouter: true,
      initialEntries: ["/exceptions?status=closed"],
    });
    expect(
      await screen.findByRole("heading", { level: 2, name: "Nothing matches" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Closed may be hiding the rest.")).toBeVisible();
  });

  it("keeps the depot when the severity changes", async () => {
    const user = userEvent.setup();
    renderWithActor(<Exceptions />, {
      capabilities: ["ViewFleet"],
      withRouter: true,
      initialEntries: ["/exceptions?depot=d1"],
    });
    await screen.findByText(
      "4 exceptions, critical first, then longest open, as inspected, at Johannesburg",
    );
    const severity = screen.getByRole("combobox", { name: "Severity" });
    expect(severity).toHaveDisplayValue("All severities");
    await user.selectOptions(severity, "Critical");
    await waitFor(() => {
      const calls = vi.mocked(fetch).mock.calls.map((c) => requestedUrl(c[0]));
      expect(calls.filter((u) => u.startsWith("/api/exceptions")).at(-1)).toBe(
        "/api/exceptions?severity=CRITICAL&depot=d1",
      );
    });
  });

  it("explains a failed load rather than an empty list", async () => {
    stubExceptions(rows, 500);
    renderWithActor(<Exceptions />, { capabilities: ["ViewFleet"], withRouter: true });
    expect(await screen.findByRole("alert")).toHaveTextContent("We could not load the exceptions.");
    expect(screen.queryByText("No open exceptions")).toBeNull();
  });

  it("names the depot a link from the dashboard narrowed it to", async () => {
    renderWithActor(<Exceptions />, {
      capabilities: ["ViewFleet"],
      withRouter: true,
      initialEntries: ["/exceptions?depot=d1"],
    });
    expect(
      await screen.findByText(
        "4 exceptions, critical first, then longest open, as inspected, at Johannesburg",
      ),
    ).toBeInTheDocument();
    const calls = vi.mocked(fetch).mock.calls.map((c) => requestedUrl(c[0]));
    expect(calls).toContain("/api/exceptions?depot=d1");
  });

  it("counts one exception in the singular", async () => {
    stubExceptions([rows[0]]);
    renderWithActor(<Exceptions />, { capabilities: ["ViewFleet"], withRouter: true });
    expect(await screen.findByText("1 exception, as inspected")).toBeInTheDocument();
  });

  it("names an empty list", async () => {
    stubExceptions([]);
    renderWithActor(<Exceptions />, { capabilities: ["ViewFleet"], withRouter: true });
    expect(
      await screen.findByRole("heading", { level: 2, name: "No open exceptions" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Nothing the configured rules flag at the latest inspection of any unit in this view.",
      ),
    ).toBeInTheDocument();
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
      renderWithActor(<Exceptions />, { capabilities: ["ViewFleet"], withRouter: true });
      const list = await screen.findByRole("list", { name: "Exceptions" });
      await waitFor(() => expect(list).not.toHaveAttribute("aria-busy"));
      expect(within(list).getAllByRole("heading", { level: 2 })).toHaveLength(4);
    });
  });
});

describe("Exceptions observed age", () => {
  it("each row's last seen shows its age", async () => {
    stubExceptions([exceptionRow({ subjectId: "a", observedAgeDays: 12 })]);
    renderWithActor(<Exceptions />, { capabilities: ["ViewFleet"], withRouter: true });
    const table = await screen.findByRole("table", { name: "Exceptions" });
    await waitFor(() => expect(table).not.toHaveAttribute("aria-busy"));
    expect(
      within(table).getByRole("cell", { name: "23 Jul 2026 07:46, 12 days ago" }),
    ).toBeInTheDocument();
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual([
      "Rule",
      "Severity",
      "Unit",
      "Position",
      "Measure against threshold",
      "Last seen",
      "Status",
      "Assigned to",
    ]);
  });
});

describe("Exceptions while a filter hides them or a read fails", () => {
  const DEPOTS = "GET /api/depots";
  const ALL = "GET /api/exceptions";
  const PROGRESS = "GET /api/onboarding-progress";
  const list = (exceptions: ExceptionRow[]) =>
    ok({
      scope: { level: "TENANT", depotCount: 0, depot: null },
      judgedAt: "SUBMITTED_AT",
      exceptions,
    });
  const failed = refuse(500, "internal", "no");
  const open = rows.filter((row) => row.open);
  const heading = () => screen.getByRole("heading", { level: 1, name: "Exceptions" });
  const show = (address: string) =>
    renderWithActor(<Exceptions />, {
      capabilities: ["ViewFleet"],
      withRouter: true,
      initialEntries: [address],
    });

  it("says that Critical and Assigned to me hide the rest, and Clear them brings it back", async () => {
    const user = userEvent.setup();
    fakeServer({
      [ALL]: list(open),
      "GET /api/exceptions?severity=CRITICAL&assignee=me": list([]),
    });
    show("/exceptions?severity=CRITICAL&mine=true");
    expect(await screen.findByRole("heading", { level: 2, name: "Nothing matches" })).toBeVisible();
    expect(screen.getByText("Critical and Assigned to me may be hiding the rest.")).toBeVisible();
    screen.getByRole("button", { name: "Clear them" }).focus();
    await user.keyboard("{Enter}");
    expect(await screen.findAllByRole("row")).toHaveLength(5);
    expect(heading()).toHaveFocus();
    expect(screen.getByRole("combobox", { name: "Severity" })).toHaveDisplayValue("All severities");
    expect(screen.getByRole("checkbox", { name: "Assigned to me" })).not.toBeChecked();
  });

  it("never blames the status All, and Clear it keeps it", async () => {
    const user = userEvent.setup();
    fakeServer({
      "GET /api/exceptions?severity=CRITICAL&state=all": list([]),
      "GET /api/exceptions?state=all": list([]),
      [PROGRESS]: ok(onboardingProgress()),
    });
    show("/exceptions?severity=CRITICAL&status=all");
    expect(await screen.findByText("Critical may be hiding the rest.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Clear it" }));
    expect(await screen.findByRole("heading", { level: 2, name: "No exceptions" })).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveDisplayValue("All");
    expect(screen.queryByRole("button", { name: /^Clear/ })).toBeNull();
  });

  it("asks for no depots while the address names none, and leaves their list alone", async () => {
    const client = testQueryClient();
    fakeServer({ [ALL]: list(open) });
    renderWithActor(<Exceptions />, { capabilities: ["ViewFleet"], withRouter: true, client });
    await screen.findByText(/^4 exceptions/);
    expect(client.getQueryState(depotsKey("default"))).toBeUndefined();
  });

  it("names the rule and the depot of the address among what hides rows", async () => {
    fakeServer({
      "GET /api/exceptions?rule=FR-EXC-020&depot=d1": list([]),
      [DEPOTS]: ok([{ id: "d1", name: "Johannesburg", type: "DEPOT" }]),
    });
    show("/exceptions?rule=FR-EXC-020&depot=d1");
    expect(
      await screen.findByText("Johannesburg and FR-EXC-020 may be hiding the rest."),
    ).toBeVisible();
  });

  it("keeps the rows, the count and the filters through a refresh that fails", async () => {
    const user = userEvent.setup();
    const server = fakeServer({ "GET /api/exceptions?severity=CRITICAL": list(open.slice(0, 1)) });
    show("/exceptions?severity=CRITICAL");
    await screen.findByText("1 exception, as inspected");
    const readAt = screen.getByText(/^Read at \d\d:\d\d$/).textContent;
    server.now("GET /api/exceptions?severity=CRITICAL", failed);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText("We could not check the exceptions.")).toBeVisible();
    expect(screen.getAllByRole("row")).toHaveLength(2);
    expect(screen.getByText("1 exception, as inspected")).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Severity" })).toHaveDisplayValue("Critical");
    expect(screen.getByText(/^Read at \d\d:\d\d$/)).toHaveTextContent(readAt ?? "none");
    expect(screen.getAllByRole("button", { name: "Check again" })).toHaveLength(1);
  });

  it("says once that the list did not load, with one button and no count above it", async () => {
    const user = userEvent.setup();
    const server = fakeServer({ [ALL]: failed });
    show("/exceptions");
    expect(await screen.findAllByText("We could not load the exceptions.")).toHaveLength(1);
    expect(screen.queryByText(/as inspected/)).toBeNull();
    expect(screen.queryByText(/^Read at/)).toBeNull();
    server.now(ALL, list(open));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/^4 exceptions/)).toBeVisible();
    expect(server.sent(ALL)).toHaveLength(2);
    expect(heading()).toHaveFocus();
  });

  it("keeps the focus in the Rule box, and the chosen rule, while the new answer loads", async () => {
    const user = userEvent.setup();
    const slow = held();
    fakeServer({ [ALL]: list(open), "GET /api/exceptions?rule=FR-EXC-035": slow.answer });
    show("/exceptions");
    await screen.findByText(/^4 exceptions/);
    const rule = screen.getByRole("combobox", { name: "Rule" });
    rule.focus();
    await user.selectOptions(rule, "FR-EXC-035");
    expect(await screen.findByText("Loading the exceptions…")).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Rule" })).toHaveFocus();
    expect(rule).toHaveDisplayValue("FR-EXC-035");
    slow.settle(list(open.slice(1, 2)));
    await screen.findByText("1 exception, as inspected");
    expect(rule).toHaveFocus();
  });

  it("says once, under the heading, that the depots of the address did not load, until it is cleared", async () => {
    const user = userEvent.setup();
    fakeServer({
      [DEPOTS]: failed,
      "GET /api/exceptions?depot=d1": list([]),
      [ALL]: list(open),
    });
    show("/exceptions?depot=d1");
    expect(await screen.findByText("One depot may be hiding the rest.")).toBeVisible();
    expect(await screen.findAllByText("We could not load the depots.")).toHaveLength(1);
    expect(screen.getByText("0 exceptions, as inspected, at one depot")).toBeVisible();
    const alert = screen.getByRole("alert");
    expect(heading().compareDocumentPosition(alert)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(alert.compareDocumentPosition(screen.getByRole("group", { name: "Filters" }))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    screen.getByRole("button", { name: "Clear it" }).focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByText(/^4 exceptions/)).toBeVisible();
    expect(screen.queryByText(/the depots/)).toBeNull();
    expect(heading()).toHaveFocus();
  });
});
