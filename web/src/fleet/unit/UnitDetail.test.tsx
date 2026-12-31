import { QueryClientProvider, focusManager, type QueryClient } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import { UnitDetail } from "./UnitDetail";
import { rigsKey, unitKey } from "./queryKeys";
import { ActorContext } from "../../auth/actorContext";
import { getDevTenantId } from "../../api/devTenant";
import type { Rig } from "../../api/combinations";
import type { LastReading, Unit } from "../../api/units";
import type { ExceptionRow } from "../../api/dashboard";
import type { InspectionDetail, UnitInspectionPage } from "../../api/inspections";
import { PageReads } from "../../office/PageReads";
import { forceNarrow } from "../../test/media";
import { TEST_TENANT, withTitle } from "../../test/routeTitle";
import { expectNoLegalClaim } from "../../test/spoken";
import {
  dashboardBody,
  exceptionRow,
  fitmentRow,
  inspectionDetail,
  inspectionReading,
  lastReading,
  openFitment,
  requestedUrl,
  respond,
  respondNoContent,
  signedInAs,
  testQueryClient,
  unit,
  unitInspection,
  unitPosition,
} from "../../test/fixtures";

const TENANT = getDevTenantId() ?? "default";

const UNIT = unit({
  id: "u9",
  fleetNumber: "HORSE-1",
  positions: [
    unitPosition({ id: "p1", code: "POS1" }),
    unitPosition({
      id: "p2",
      code: "POS2",
      side: "RIGHT",
      fitment: openFitment({ displayCode: "TY100" }),
    }),
  ],
});

function rig(overrides: Partial<Rig> = {}): Rig {
  return {
    id: "r1",
    motiveVehicleId: "u9",
    motiveFleetNumber: "HORSE-1",
    effectiveFrom: "2026-08-01T06:00:00Z",
    effectiveTo: null,
    members: [
      { vehicleId: "u9", fleetNumber: "HORSE-1", sequence: 1, descriptor: null, unitKind: "HORSE" },
      {
        vehicleId: "u5",
        fleetNumber: "LINK-5",
        sequence: 2,
        descriptor: null,
        unitKind: "TRAILER",
      },
    ],
    ...overrides,
  };
}

interface InspectionReads {
  page?: () => Promise<Response>;
  older?: () => Promise<Response>;
  detail?: (inspectionId: string) => Promise<Response>;
  exceptions?: () => Promise<Response>;
}

const NO_INSPECTIONS: UnitInspectionPage = {
  inspections: [],
  nextAfter: null,
  latestInspectionId: null,
};

function exceptionsBody(rows: ExceptionRow[]) {
  return { scope: dashboardBody().scope, judgedAt: "SUBMITTED_AT", exceptions: rows };
}

function readAtPos2(rows: ExceptionRow[]): InspectionReads {
  const detail: InspectionDetail = inspectionDetail({
    inspection: unitInspection({ inspectionId: "i1" }),
    readings: [inspectionReading({ positionId: "p2", positionCode: "POS2", tyreId: "t1" })],
  });
  return {
    page: () =>
      Promise.resolve(
        respond(200, {
          inspections: [unitInspection({ inspectionId: "i1" })],
          nextAfter: null,
          latestInspectionId: "i1",
        }),
      ),
    detail: (id) =>
      Promise.resolve(id === "i1" ? respond(200, detail) : respond(404, { code: "not_found" })),
    exceptions: () => Promise.resolve(respond(200, exceptionsBody(rows))),
  };
}

function stubFetch(rigs: Rig[] = [], reads: InspectionReads = {}, theUnit: Unit = UNIT) {
  vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => {
    const url = requestedUrl(input);
    if (url === "/api/vehicles/u9/inspections")
      return reads.page?.() ?? Promise.resolve(respond(200, NO_INSPECTIONS));
    if (url.startsWith("/api/vehicles/u9/inspections?after="))
      return reads.older?.() ?? Promise.resolve(respond(200, NO_INSPECTIONS));
    if (url.startsWith("/api/vehicles/u9/inspections/"))
      return (
        reads.detail?.(url.slice("/api/vehicles/u9/inspections/".length)) ??
        Promise.resolve(respond(404, { code: "not_found" }))
      );
    if (url === "/api/exceptions?vehicle=u9")
      return reads.exceptions?.() ?? Promise.resolve(respond(200, exceptionsBody([])));
    if (url === "/api/vehicles/u9") return Promise.resolve(respond(200, theUnit));
    if (url === "/api/combinations") return Promise.resolve(respond(200, rigs));
    if (url === "/api/vehicles/u9/fitments")
      return Promise.resolve(respond(200, [fitmentRow({ fitmentId: "f1", displayCode: "TY100" })]));
    if (url === "/api/vehicles/u9/trip")
      return Promise.resolve(respond(200, { trip: null, pulledBy: null }));
    if (url === "/api/drivers") return Promise.resolve(respond(200, []));
    if (url === "/api/vehicles") return Promise.resolve(respond(200, []));
    if (url.startsWith("/api/vehicles/u9/trip-blockers")) return Promise.resolve(respond(200, []));
    if (url === "/api/vehicles/u9/inspection-tasks") return Promise.resolve(respond(200, []));
    if (url.startsWith("/api/tyres")) return Promise.resolve(respond(200, { tyres: [] }));
    if (url.startsWith("/api/depots")) return Promise.resolve(respond(200, []));
    if (url === "/api/operating-groups") return Promise.resolve(respond(200, []));
    throw new Error(`unstubbed ${url}`);
  });
}

function renderScreen(
  capabilities: string[] = ["ViewFleet", "ManageAssets"],
  client: QueryClient = testQueryClient(),
) {
  return {
    client,
    ...render(
      <ActorContext.Provider value={signedInAs({ capabilities })}>
        <QueryClientProvider client={client}>
          <PageReads>
            <MemoryRouter>{withTitle("Unit", <UnitDetail unitId="u9" />)}</MemoryRouter>
          </PageReads>
        </QueryClientProvider>
      </ActorContext.Provider>,
    ),
  };
}

async function rigsSettled(client: QueryClient) {
  await waitFor(() => {
    expect(client.getQueryState(rigsKey(TENANT))?.status).toBe("success");
  });
}

describe("the unit screen", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    stubFetch();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("names the unit and draws its plan", async () => {
    renderScreen();
    expect(await screen.findByRole("heading", { name: "HORSE-1" })).toBeTruthy();
    expect(
      await screen.findByRole("button", { name: "Position POS2: TY100, Not read" }),
    ).toBeTruthy();
  });

  it("names the unit's operating group in the header, and nothing when it has none", async () => {
    stubFetch([], {}, { ...UNIT, operatingGroupName: "Northern" });
    const { unmount } = renderScreen(["ViewFleet"]);
    expect(
      await screen.findByText(`${UNIT.registration} · ${UNIT.configurationName} · Northern`),
    ).toBeTruthy();
    unmount();

    stubFetch([], {}, { ...UNIT, operatingGroupName: null });
    renderScreen(["ViewFleet"]);
    expect(
      await screen.findByText(`${UNIT.registration} · ${UNIT.configurationName}`),
    ).toBeTruthy();
  });

  it("says how many tyres the unit has fitted, and nothing when it is not counted", async () => {
    stubFetch([], {}, { ...UNIT, tyresFitted: 3, positionsExpected: 4 });
    const { unmount } = renderScreen(["ViewFleet"]);
    expect(await screen.findByText("Tyres fitted 3 of 4")).toBeTruthy();
    unmount();

    stubFetch([], {}, { ...UNIT, tyresFitted: null, positionsExpected: null });
    renderScreen(["ViewFleet"]);
    await screen.findByRole("heading", { name: "HORSE-1" });
    expect(screen.queryByText(/Tyres fitted/)).toBeNull();
  });

  it("opens the picked position's panel", async () => {
    const user = userEvent.setup();
    renderScreen();
    await user.click(await screen.findByRole("button", { name: "Position POS2: TY100, Not read" }));

    expect(await screen.findByRole("combobox", { name: "Reason" })).toBeTruthy();
  });

  it("shows a reader the plan and the history and none of the writes", async () => {
    renderScreen(["ViewFleet"]);
    await screen.findByRole("heading", { name: "HORSE-1" });

    expect(screen.getByRole("button", { name: "Position POS1: empty" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Rotate" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Set status" })).toBeNull();
  });

  it("shows a reader the trip panel with no trip controls", async () => {
    renderScreen(["ViewFleet"]);

    expect(await screen.findByRole("heading", { name: "Trip" })).toBeInTheDocument();
    expect(await screen.findByText("Not on a trip.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start trip" })).toBeNull();
    expect(screen.queryByRole("button", { name: "End trip" })).toBeNull();
  });

  it("prompts a reader to look and a manager to fit or remove", async () => {
    const reader = renderScreen(["ViewFleet"]);
    await screen.findByRole("heading", { name: "HORSE-1" });
    expect(screen.getByText("Pick a position on the plan to see its tyre.")).toBeTruthy();
    expect(screen.queryByText(/fit or remove/)).toBeNull();
    reader.unmount();

    renderScreen();
    await screen.findByRole("heading", { name: "HORSE-1" });
    expect(screen.getByText("Pick a position on the plan to fit or remove a tyre.")).toBeTruthy();
  });

  it("gives a controller the rotate, edit and status forms", async () => {
    renderScreen();
    await screen.findByRole("heading", { name: "HORSE-1" });

    expect(screen.getByRole("button", { name: "Rotate" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Set status" })).toBeTruthy();
  });

  it("says the unit did not load rather than rendering an empty screen", async () => {
    vi.mocked(fetch).mockResolvedValue(respond(500, {}));
    renderScreen();
    expect(await screen.findByRole("alert")).toHaveTextContent("We could not load this truck.");
  });

  it("shows a reader Open inspections but not the schedule form", async () => {
    renderScreen(["ViewFleet"]);
    await screen.findByRole("heading", { name: "HORSE-1" });

    expect(screen.getByRole("heading", { name: "Open inspections" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Schedule an inspection" })).toBeNull();
  });

  it("keeps the schedule form hidden for ManageAssets alone", async () => {
    renderScreen(["ViewFleet", "ManageAssets"]);
    await screen.findByRole("heading", { name: "HORSE-1" });

    expect(screen.queryByRole("heading", { name: "Schedule an inspection" })).toBeNull();
  });

  it("gives ManageAssignments the schedule form", async () => {
    renderScreen(["ViewFleet", "ManageAssignments"]);
    await screen.findByRole("heading", { name: "HORSE-1" });

    expect(screen.getByRole("heading", { name: "Schedule an inspection" })).toBeTruthy();
  });

  it("names the open rig's other units and says nothing about one already ended", async () => {
    stubFetch([rig()]);
    const { unmount } = renderScreen(["ViewFleet"]);

    const link = await screen.findByRole("link", { name: "LINK-5" });
    expect(link.getAttribute("href")).toBe("/fleet/rigs");
    expect(screen.getByText(/^In a rig with/).textContent).toBe("In a rig with LINK-5");
    unmount();

    stubFetch([rig({ effectiveTo: "2026-08-20T06:00:00Z" })]);
    const ended = renderScreen(["ViewFleet"]);
    await screen.findByRole("heading", { name: "HORSE-1" });
    await rigsSettled(ended.client);

    expect(screen.queryByText(/^In a rig with/)).toBeNull();
  });
  it("marks a position Critical when the latest inspection read its tyre and a CRITICAL row names it", async () => {
    stubFetch(
      [],
      readAtPos2([
        exceptionRow({
          subjectId: "t1",
          vehicleId: "u9",
          positionCode: "POS2",
          severity: "CRITICAL",
          inspectionId: "i1",
        }),
      ]),
    );
    renderScreen(["ViewFleet"]);

    expect(
      await screen.findByRole("button", {
        name: "Position POS2: TY100, Critical",
      }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Position POS1: empty" })).toBeTruthy();
  });

  it("keeps a critical tyre red when the latest inspection skips it, and says both of the tenant's days", async () => {
    const row = exceptionRow({
      subjectId: "t1",
      vehicleId: "u9",
      positionCode: "POS2",
      inspectionId: "i0",
      observedAt: "2026-12-17T23:00:00Z",
      measureMm: 2,
    });
    const latest = unitInspection({ inspectionId: "i1", submittedAt: "2026-12-21T22:30:00Z" });
    const fitment = openFitment({
      displayCode: "TY100",
      lastTreadMm: "2.0",
      lastReading: lastReading({
        inspectionId: "i0",
        submittedAt: "2026-12-17T23:00:00Z",
        treadsMm: [3, 2.5, 2],
      }),
    });
    stubFetch(
      [],
      {
        ...readAtPos2([row]),
        detail: () => Promise.resolve(respond(200, inspectionDetail({ inspection: latest }))),
      },
      { ...UNIT, positions: [{ ...UNIT.positions[1], fitment }] },
    );
    const user = userEvent.setup();
    renderScreen(["ViewFleet"]);

    const note =
      "Not read on 22\u00a0Dec\u00a02026. Last read on 18\u00a0Dec\u00a02026, 2.0\u00a0mm.";
    const tile = await screen.findByRole("button", {
      name: `Position POS2: TY100, Critical. ${note}`,
    });
    expect(within(tile).getByText("Critical Not read")).toBeInTheDocument();
    await user.click(tile);
    expect((await screen.findByText(/^Not read on 22 Dec 2026\./)).textContent).toBe(note);
    expect(
      screen.getByText("Tread below removal threshold: Critical, 2.0 mm on 18 Dec 2026"),
    ).toBeInTheDocument();
  });

  describe("a problem says its own figure, what it is a figure of, and when it was read", () => {
    const NOON = "2026-12-27T10:00:00Z";
    const LATEST = unitInspection({ inspectionId: "i1", submittedAt: "2026-12-28T10:00:00Z" });
    const LAST = lastReading({ inspectionId: "i0", submittedAt: NOON, treadsMm: [13, 12, 13] });
    const SOFT = {
      ruleCode: "FR-EXC-022",
      ruleName: "Pressure dangerously under",
      severity: "CRITICAL",
      measureMm: null,
      measurePct: 40,
    };
    const open = (row: Partial<ExceptionRow>) =>
      exceptionRow({
        subjectId: "t1",
        vehicleId: "u9",
        positionCode: "POS2",
        inspectionId: "i0",
        observedAt: NOON,
        ...row,
      });

    async function panel(
      rows: ExceptionRow[],
      last: LastReading,
      readings: InspectionDetail["readings"] = [],
    ) {
      const fitment = openFitment({ displayCode: "TY100", lastTreadMm: "12.0", lastReading: last });
      const detail = inspectionDetail({ inspection: LATEST, readings });
      stubFetch(
        [],
        { ...readAtPos2(rows), detail: () => Promise.resolve(respond(200, detail)) },
        { ...UNIT, positions: [{ ...UNIT.positions[1], fitment }] },
      );
      const user = userEvent.setup();
      renderScreen(["ViewFleet"]);
      await user.click(
        await screen.findByRole("button", { name: /^Position POS2: TY100, (Critical|Warning)/ }),
      );
      await screen.findByRole("heading", { name: "Latest inspection" });
      const lines = (name: string) => {
        const list = screen.queryByRole("list", { name });
        return (
          list &&
          within(list)
            .getAllByRole("listitem")
            .map((li) => li.textContent)
        );
      };
      return {
        note: screen.queryByText(/^Not read on /)?.textContent,
        open: lines("Open exceptions"),
        last: lines("From the last reading"),
      };
    }

    it("a pair's difference is not a tread, beside the tyre that was read again", async () => {
      const pair = open({
        ruleCode: "FR-EXC-036",
        ruleName: "Dual-mate mismatch",
        severity: "WARNING",
        measureMm: 10,
        positionCode2: "POS3",
        tyreId2: "t3",
      });
      const again = inspectionReading({ positionId: "p2", positionCode: "POS2", tyreId: "t1" });
      const last = { ...LAST, inspectionId: "i1", submittedAt: LATEST.submittedAt };
      expect((await panel([pair], last, [again])).open).toEqual([
        "Dual-mate mismatch: Warning, 10.0\u00a0mm apart on 27\u00a0Dec\u00a02026",
      ]);
    });

    it("a soft tyre says its pressure, when only the tread of its last reading is shown", async () => {
      expect(await panel([open(SOFT)], LAST)).toEqual({
        note: "Not read on 28\u00a0Dec\u00a02026. Last read on 27\u00a0Dec\u00a02026, 12.0\u00a0mm.",
        open: ["Pressure dangerously under: Critical, 40% of target on 27\u00a0Dec\u00a02026"],
        last: null,
      });
    });

    it("a soft tyre with nothing open says its pressure too", async () => {
      const findings = [{ ...SOFT, closedByHand: false }];
      const last = { ...LAST, severity: "CRITICAL", findings };
      expect((await panel([], last)).last).toEqual([
        "Pressure dangerously under: Critical, 40% of target on 27\u00a0Dec\u00a02026, no exception open",
      ]);
    });

    it("two readings on one day say their times, in every line", async () => {
      const last = { ...LAST, inspectionId: "i2", submittedAt: "2026-12-27T16:00:00Z" };
      expect(await panel([open({ measureMm: 2 })], last)).toEqual({
        note: "Not read on 28\u00a0Dec\u00a02026\u00a012:00. Last read on 27\u00a0Dec\u00a02026\u00a018:00, 12.0\u00a0mm.",
        open: [
          "Tread below removal threshold: Critical, 2.0\u00a0mm on 27\u00a0Dec\u00a02026\u00a012:00",
        ],
        last: null,
      });
    });
  });

  it("keeps a skipped tyre red when its last reading was critical and nothing is open", async () => {
    const fitment = openFitment({
      displayCode: "TY100",
      lastReading: lastReading({ severity: "CRITICAL" }),
    });
    stubFetch(
      [],
      {
        ...readAtPos2([]),
        detail: () => Promise.resolve(respond(200, inspectionDetail())),
      },
      { ...UNIT, positions: [{ ...UNIT.positions[1], fitment }] },
    );
    renderScreen(["ViewFleet"]);

    const tile = await screen.findByRole("button", { name: /^Position POS2: TY100, Critical\./ });
    expect(within(tile).getByText("Critical Not read")).toBeInTheDocument();
  });

  it("drops a problem that the server closed once its tyre was rotated away and back", async () => {
    const wheel = (code: string, id: string, tyreId: string, displayCode: string) =>
      unitPosition({ id, code, fitment: openFitment({ tyreId, displayCode }) });
    const home = [wheel("POS1", "p1", "t1", "TY100"), wheel("POS2", "p2", "t2", "TY200")];
    const away = [wheel("POS1", "p1", "t2", "TY200"), wheel("POS2", "p2", "t1", "TY100")];
    let positions = home;
    let open = [exceptionRow({ subjectId: "t1", vehicleId: "u9", positionCode: "POS1" })];
    stubFetch(
      [],
      {
        ...readAtPos2([]),
        detail: () => Promise.resolve(respond(200, inspectionDetail())),
        exceptions: () => Promise.resolve(respond(200, exceptionsBody(open))),
      },
      UNIT,
    );
    const answer = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((input, init) => {
      const url = requestedUrl(input);
      if (url === "/api/vehicles/u9/rotations") {
        positions = positions === home ? away : home;
        open = [];
        return Promise.resolve(respond(200, { moves: [] }));
      }
      if (url === "/api/vehicles/u9")
        return Promise.resolve(respond(200, { ...UNIT, hasOdometer: false, positions }));
      return answer(input, init);
    });
    const user = userEvent.setup();
    const swap = async () => {
      await user.click(screen.getByRole("checkbox", { name: "Rotate POS1" }));
      await user.click(screen.getByRole("checkbox", { name: "Rotate POS2" }));
      await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS1" }), "p2");
      await user.selectOptions(screen.getByRole("combobox", { name: "Target for POS2" }), "p1");
      await user.type(screen.getByRole("textbox", { name: "Tread for POS1" }), "11.0");
      await user.type(screen.getByRole("textbox", { name: "Tread for POS2" }), "12.5");
      await user.click(screen.getByRole("button", { name: "Rotate" }));
    };
    renderScreen();

    expect(
      await screen.findByRole("button", { name: /^Position POS1: TY100, Critical/ }),
    ).toBeInTheDocument();
    await swap();
    await screen.findByRole("button", { name: /^Position POS2: TY100, Not read/ });
    await swap();
    expect(
      await screen.findByRole("button", { name: /^Position POS1: TY100, Not read/ }),
    ).toBeInTheDocument();
  });

  it("lists a rule that names no position beside the plan, in words", async () => {
    stubFetch(
      [],
      readAtPos2([
        exceptionRow({
          subjectId: "u9",
          subjectType: "VEHICLE",
          vehicleId: "u9",
          ruleCode: "FR-EXC-039",
          ruleName: "Pressure spread across the unit",
          severity: "WARNING",
          positionCode: null,
          inspectionId: "i1",
        }),
      ]),
    );
    renderScreen(["ViewFleet"]);

    expect(await screen.findByText("Pressure spread across the unit: Warning")).toBeTruthy();
    expectNoLegalClaim(document.body);
  });

  it("draws no condition while the condition read is pending", async () => {
    stubFetch([], { exceptions: () => new Promise<Response>(() => undefined) });
    renderScreen(["ViewFleet"]);

    expect(await screen.findByRole("button", { name: "Position POS2: TY100" })).toBeTruthy();
  });

  it("says that the colours could not be loaded, and tries again", async () => {
    let failing = true;
    stubFetch([], {
      exceptions: () =>
        Promise.resolve(failing ? respond(500, {}) : respond(200, exceptionsBody([]))),
    });
    const user = userEvent.setup();
    renderScreen(["ViewFleet"]);

    expect(await screen.findByText("We could not check its colours.")).toBeInTheDocument();
    failing = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("button", {
        name: "Position POS2: TY100, Not read",
      }),
    ).toBeTruthy();
  });

  it("reads the condition again with the unit on window focus", async () => {
    const calls = (path: string) =>
      vi.mocked(fetch).mock.calls.filter(([input]) => requestedUrl(input) === path).length;
    renderScreen(["ViewFleet"]);
    await screen.findByRole("button", { name: "Position POS2: TY100, Not read" });
    expect(calls("/api/exceptions?vehicle=u9")).toBe(1);
    expect(calls("/api/vehicles/u9")).toBe(1);

    act(() => {
      focusManager.setFocused(false);
    });
    act(() => {
      focusManager.setFocused(true);
    });

    await waitFor(() => {
      expect(calls("/api/vehicles/u9")).toBe(2);
      expect(calls("/api/exceptions?vehicle=u9")).toBe(2);
    });
    act(() => {
      focusManager.setFocused(undefined);
    });
  });

  it("takes the colours off the plan when they cannot be read again, and says so", async () => {
    let failing = false;
    const row = exceptionRow({
      subjectId: "t1",
      vehicleId: "u9",
      positionCode: "POS2",
      severity: "CRITICAL",
      inspectionId: "i1",
    });
    stubFetch([], {
      ...readAtPos2([row]),
      exceptions: () =>
        Promise.resolve(failing ? respond(500, {}) : respond(200, exceptionsBody([row]))),
    });
    renderScreen(["ViewFleet"]);
    await screen.findByRole("button", { name: "Position POS2: TY100, Critical" });

    failing = true;
    act(() => {
      focusManager.setFocused(false);
    });
    act(() => {
      focusManager.setFocused(true);
    });

    expect(await screen.findByText("We could not check its colours.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Position POS2: TY100" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Critical/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    act(() => {
      focusManager.setFocused(undefined);
    });
  });

  describe("when the unit cannot be read again", () => {
    const NOT_CHECKED = "We could not check this truck.";
    const theNotice = () =>
      screen.getAllByRole("alert").find((line) => line.textContent.startsWith(NOT_CHECKED));

    async function typeThenRefresh(answer: Response) {
      const user = userEvent.setup();
      const unitReads = vi.fn<() => Response | Promise<Response>>(() => respond(200, UNIT));
      const server = vi.mocked(fetch).getMockImplementation()!;
      vi.mocked(fetch).mockImplementation((input, init) =>
        requestedUrl(input) === "/api/vehicles/u9"
          ? Promise.resolve(unitReads())
          : server(input, init),
      );
      const { client } = renderScreen();
      const box = await screen.findByRole("textbox", { name: "Description" });
      await user.type(box, "Bull bar");
      unitReads.mockReturnValue(answer);
      await act(() => client.refetchQueries({ queryKey: unitKey("u9") }));
      return { user, box, unitReads };
    }

    it("keeps the page and what was typed, says so, and reads it again on Check again", async () => {
      const { user, box, unitReads } = await typeThenRefresh(respond(500, {}));

      await screen.findByText(NOT_CHECKED);
      expect(theNotice()).toHaveTextContent(
        /^We could not check this truck\.The server could not be reached\. What you see was read at \d\d:\d\d\./,
      );
      expect(screen.getByRole("heading", { name: "HORSE-1" })).toBeInTheDocument();
      await waitFor(() => expect(document.title).toBe(`Unit HORSE-1, ${TEST_TENANT}`));
      expect(box).toBeInTheDocument();
      expect(box).toHaveValue("Bull bar");

      unitReads.mockReturnValue(respond(200, UNIT));
      await user.click(screen.getByRole("button", { name: "Check again" }));
      await waitFor(() => expect(screen.queryByText(NOT_CHECKED)).toBeNull());
      expect(screen.getByRole("heading", { name: "HORSE-1" })).toHaveFocus();
      expect(box).toHaveValue("Bull bar");
    });

    it("leaves the cursor where somebody types while the unit is read again", async () => {
      const { user, box, unitReads } = await typeThenRefresh(respond(500, {}));
      let land!: (answer: Response) => void;
      unitReads.mockReturnValue(new Promise<Response>((resolve) => (land = resolve)));
      await user.click(await screen.findByRole("button", { name: "Check again" }));
      await user.type(box, " fitted");
      land(respond(200, UNIT));

      await waitFor(() => expect(screen.queryByText(NOT_CHECKED)).toBeNull());
      expect(box).toHaveFocus();
      expect(box).toHaveValue("Bull bar fitted");
    });

    it.each([
      [403, "You are not allowed to see this truck. Ask a controller if you need it."],
      [
        404,
        "We could not find this truck. It may have been removed, or it may be outside your depots.",
      ],
    ])("shows nothing of a unit that is refused with %d", async (status, words) => {
      await typeThenRefresh(respond(status, { code: "not_found" }));

      const [lead, rest] = words.split(/(?<=\.) (?=Ask|It may)/);
      expect(await screen.findByRole("heading", { level: 1, name: lead })).toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent(rest);
      expect(screen.getByRole("link", { name: "Back to Units" })).toHaveAttribute("href", "/fleet");
      expect(screen.queryByRole("heading", { name: "HORSE-1" })).toBeNull();
      await waitFor(() => expect(document.title).toBe(`Unit, ${TEST_TENANT}`));
    });
  });

  it("offers a status again when the unit is read back without it", async () => {
    const user = userEvent.setup();
    const { client } = renderScreen();
    const status = () => screen.getByRole("combobox", { name: "Status" });
    const button = () => screen.getByRole("button", { name: "Set status" });
    await screen.findByRole("heading", { name: "HORSE-1" });
    const reads = vi.mocked(fetch).getMockImplementation();
    vi.mocked(fetch).mockImplementation((input, init) => {
      if (requestedUrl(input) === "/api/vehicles/u9/status")
        return Promise.resolve(respondNoContent());
      return reads?.(input, init) ?? Promise.reject(new Error("no reads"));
    });

    await user.selectOptions(status(), "PARKED");
    await user.click(button());
    await screen.findByText("The status was changed.");
    await waitFor(() => expect(client.isFetching()).toBe(0));

    expect(status()).toHaveValue("ACTIVE");
    await user.selectOptions(status(), "PARKED");
    expect(button()).toBeEnabled();
  });

  describe("the Inspections card", () => {
    const LIST: UnitInspectionPage = {
      inspections: [
        unitInspection({
          inspectionId: "i2",
          latest: true,
          submittedAt: "2026-11-20T08:03:00Z",
          odometerKm: 412300,
          positionsRead: 10,
          warningCount: 2,
          driver: { id: "d1", displayName: "Melusi" },
        }),
        unitInspection({
          inspectionId: "i1",
          latest: false,
          state: "VOIDED",
          voidedBy: "Nomsa",
          voidReason: "wrong rig",
          voidedAt: "2026-11-21T10:05:00Z",
          submittedAt: "2026-11-19T08:03:00Z",
          odometerKm: 412000,
          positionsRead: 8,
          warningCount: 0,
        }),
      ],
      nextAfter: null,
      latestInspectionId: "i2",
    };

    const listOf = (page: UnitInspectionPage): InspectionReads => ({
      page: () => Promise.resolve(respond(200, page)),
      detail: () => Promise.resolve(respond(200, inspectionDetail())),
    });

    const region = () => screen.findByRole("region", { name: "Inspections" });

    it("lists the unit's inspections newest first with their marks, odometer and counts", async () => {
      stubFetch([], listOf(LIST));
      renderScreen(["ViewFleet"]);

      const card = await region();
      const rows = await within(card).findAllByRole("row");
      expect(rows).toHaveLength(3);
      expect(screen.getAllByRole("region", { name: "Inspections" })).toHaveLength(1);
      const [newest, voided] = rows.slice(1);
      expect(newest).toHaveTextContent("Melusi");
      expect(newest).toHaveTextContent("Latest");
      expect(newest).toHaveTextContent("412,300 km");
      expect(
        within(newest)
          .getAllByRole("cell")
          .map((c) => c.textContent),
      ).toEqual(expect.arrayContaining(["10", "2"]));
      expect(voided).toHaveTextContent("Voided by Nomsa on 21 Nov 2026 12:05. Reason: wrong rig.");
      expect(voided).not.toHaveTextContent("Latest");

      const link = within(newest).getByRole("link", {
        name: "20 Nov 2026 10:03",
      });
      expect(link.getAttribute("href")).toBe("/fleet/units/u9/inspections/i2");
      expect(newest.getAttribute("tabindex")).toBeNull();
    });

    it("says it is loading while the list is pending", async () => {
      stubFetch([], { page: () => new Promise<Response>(() => undefined) });
      renderScreen(["ViewFleet"]);

      expect(await within(await region()).findByText("Loading the past inspections…")).toBeTruthy();
    });

    it("says when the unit has no inspections", async () => {
      renderScreen(["ViewFleet"]);

      expect(await within(await region()).findByText("No inspections yet.")).toBeTruthy();
    });

    it("says the list failed and asks again on Try again", async () => {
      let failing = true;
      stubFetch([], {
        page: () => Promise.resolve(failing ? respond(500, {}) : respond(200, LIST)),
        detail: () => Promise.resolve(respond(200, inspectionDetail())),
      });
      const user = userEvent.setup();
      renderScreen(["ViewFleet"]);

      const card = await region();
      expect(await within(card).findByRole("status")).toHaveTextContent(
        "We could not load the past inspections.",
      );
      failing = false;
      await user.click(within(card).getByRole("button", { name: "Try again" }));
      expect(await within(card).findByText("412,300 km")).toBeTruthy();
    });

    it("draws a card per inspection on a phone", async () => {
      const restore = forceNarrow();
      try {
        stubFetch([], listOf(LIST));
        renderScreen(["ViewFleet"]);

        const card = await region();
        const list = await within(card).findByRole("list", {
          name: "Inspections, newest first",
        });
        expect(within(list).getAllByRole("listitem")).toHaveLength(2);
        expect(within(card).queryByRole("table")).toBeNull();
      } finally {
        restore();
      }
    });

    it("keeps the loaded rows when an older page fails, and says so", async () => {
      stubFetch([], {
        ...listOf({ ...LIST, nextAfter: "i1" }),
        older: () => Promise.resolve(respond(500, {})),
      });
      const user = userEvent.setup();
      renderScreen(["ViewFleet"]);

      const card = await region();
      await user.click(await within(card).findByRole("button", { name: "Show older inspections" }));

      expect(
        await within(card).findByText("We could not load the older inspections."),
      ).toBeTruthy();
      expect(within(card).getAllByRole("row")).toHaveLength(3);
      expect(within(card).queryByText("The inspections could not be loaded.")).toBeNull();
    });

    it("loads older inspections on request and appends them", async () => {
      stubFetch([], {
        ...listOf({ ...LIST, nextAfter: "i1" }),
        older: () =>
          Promise.resolve(
            respond(200, {
              inspections: [
                unitInspection({
                  inspectionId: "i0",
                  latest: false,
                  submittedAt: "2026-11-01T08:03:00Z",
                  driver: { id: "d2", displayName: "Sipho" },
                }),
              ],
              nextAfter: null,
              latestInspectionId: "i2",
            }),
          ),
      });
      const user = userEvent.setup();
      renderScreen(["ViewFleet"]);

      const card = await region();
      await user.click(
        await within(card).findByRole("button", {
          name: "Show older inspections",
        }),
      );

      expect(await within(card).findByText("Sipho")).toBeTruthy();
      expect(
        vi
          .mocked(fetch)
          .mock.calls.some(
            ([input]) => requestedUrl(input) === "/api/vehicles/u9/inspections?after=i1",
          ),
      ).toBe(true);
      expect(within(card).getAllByRole("row")).toHaveLength(4);
      expect(within(card).queryByRole("button", { name: "Show older inspections" })).toBeNull();
    });
  });
});
