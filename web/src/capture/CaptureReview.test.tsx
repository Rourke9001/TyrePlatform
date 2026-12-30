import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { renderWithActor } from "../test/fixtures";
import { expectNothingForbiddenSpoken } from "../test/spoken";
import { formatTenantInstant } from "../time/tenantTime";
import type { CaptureContext, CapturePosition } from "./captureContext";
import { CaptureReview } from "./CaptureReview";
import type { Draft, DraftPosition, RecordedWarning } from "./draft";
import { cellKey } from "./draft";
import * as queue from "./photoQueue";
import { photoTable, type PhotoRow } from "./photoQueue";
import type { WarningCode } from "./warnings";

function spare(vehicleId: string): CapturePosition {
  return {
    id: "spare",
    vehicleId,
    code: "S1",
    sequence: 90,
    axleClass: "SPARE",
    axleType: "FIXED",
    side: null,
    axleNumber: null,
    isSpare: true,
    unitLabel: null,
    tyreId: null,
    tyreCode: null,
    previousGoverningMm: null,
    previousReadingAt: null,
    fitmentSincePrevious: false,
    targetKpa: null,
    warnUnderPct: null,
    criticalUnderPct: null,
    warnOverPct: null,
    criticalOverPct: null,
  };
}

function unit(vehicleId: string, fleetNumber: string): CaptureContext {
  return {
    vehicleId,
    fleetNumber,
    registration: null,
    unitKind: "TRAILER",
    lastOdometerKm: null,
    lastOdometerAt: null,
    positions: [spare(vehicleId)],
    combination: null,
    config: {
      treadReadingCount: 3,
      treadGranularityMm: 1.0,
      widthSpreadWarnMm: 4,
      wearRateAlertMultiple: 3,
      removalThresholdMm: 4,
      captureSpares: true,
    },
    cohortWearRateMmPerMonth: {},
  };
}

function flaggedSpare(vehicleId: string): DraftPosition {
  return {
    positionId: "spare",
    vehicleId,
    tyreId: null,
    treads: [3, 3, 3],
    pressureKpa: null,
    pressureTemperature: "UNKNOWN",
    damageType: null,
    tyreDiffers: false,
    note: null,
    seconds: 20,
    warnings: [{ code: "FR-INS-036", enteredValue: "3", response: "ACKNOWLEDGED" }],
  };
}

describe("CaptureReview", () => {
  it("names the unit a flagged spare belongs to", () => {
    const contexts = [unit("v1", "BAC039SP"), unit("v2", "LINK6")];
    const positions = {
      [cellKey("v1", "spare")]: flaggedSpare("v1"),
      [cellKey("v2", "spare")]: flaggedSpare("v2"),
    };
    const draft: Draft = {
      clientUuid: "c1",
      vehicleId: "v1",
      fleetNumber: "BAC039SP",
      combinationId: "comb1",
      observedMemberVehicleIds: ["v1", "v2"],
      taskId: null,
      startedAt: new Date().toISOString(),
      odometerKm: null,
      comment: null,
      defectReport: null,
      positions,
      warnings: [],
      absentSpares: [],
      driverSubject: "oid-driver-1",
      legacy: false,
      units: null,
    };

    render(
      <CaptureReview
        contexts={contexts}
        draft={draft}
        doneCells={new Set(Object.values(positions).map((p) => cellKey(p.vehicleId, p.positionId)))}
        absentCells={new Set()}
        resumedStartedAt={null}
        onBack={vi.fn()}
        onOpen={vi.fn()}
        onText={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );

    const rows = screen.getAllByText(/^Spare, /);
    expect(rows.map((r) => r.textContent)).toEqual(["Spare, BAC039SP", "Spare, LINK6"]);
  });

  it("lists no flag for a recorded photograph ask, and sends with the photograph still owed", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const contexts = [unit("v1", "BAC039SP")];
    const asked: DraftPosition = {
      ...flaggedSpare("v1"),
      warnings: [{ code: "FR-INS-039", enteredValue: null, response: "ACKNOWLEDGED" }],
    };
    const positions = { [cellKey("v1", "spare")]: asked };
    const draft: Draft = {
      clientUuid: "c1",
      vehicleId: "v1",
      fleetNumber: "BAC039SP",
      combinationId: null,
      observedMemberVehicleIds: ["v1"],
      taskId: null,
      startedAt: new Date().toISOString(),
      odometerKm: null,
      comment: null,
      defectReport: null,
      positions,
      warnings: [{ code: "FR-INS-039", enteredValue: null, response: null }],
      absentSpares: [],
      driverSubject: "oid-driver-1",
      legacy: false,
      units: null,
    };
    render(
      <CaptureReview
        contexts={contexts}
        draft={draft}
        doneCells={new Set(Object.values(positions).map((p) => cellKey(p.vehicleId, p.positionId)))}
        absentCells={new Set()}
        resumedStartedAt={null}
        onBack={vi.fn()}
        onOpen={vi.fn()}
        onText={vi.fn()}
        onSubmit={onSubmit}
      />,
    );
    expect(document.querySelector('[data-warning-code="FR-INS-039"]')).toBeNull();
    expect(
      await screen.findByRole("button", { name: /photo asked for, none taken/ }),
    ).toBeInTheDocument();
    const submit = screen.getByRole("button", { name: "Submit inspection" });
    expect(submit).toBeEnabled();
    await user.click(submit);
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("lists damage as a row that opens its tyre", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn<(cell: string) => void>();
    const contexts = [unit("v1", "BAC039SP")];
    const damaged: DraftPosition = { ...flaggedSpare("v1"), damageType: "Cut" };
    const positions = { [cellKey("v1", "spare")]: damaged };
    const draft: Draft = {
      clientUuid: "c1",
      vehicleId: "v1",
      fleetNumber: "BAC039SP",
      combinationId: null,
      observedMemberVehicleIds: ["v1"],
      taskId: null,
      startedAt: new Date().toISOString(),
      odometerKm: null,
      comment: null,
      defectReport: null,
      positions,
      warnings: [],
      absentSpares: [],
      driverSubject: "oid-driver-1",
      legacy: false,
      units: null,
    };
    render(
      <CaptureReview
        contexts={contexts}
        draft={draft}
        doneCells={new Set(Object.values(positions).map((p) => cellKey(p.vehicleId, p.positionId)))}
        absentCells={new Set()}
        resumedStartedAt={null}
        onBack={vi.fn()}
        onOpen={onOpen}
        onText={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    const row = screen.getByRole("button", { name: /damage, Cut/ });
    expect(row).toHaveTextContent("Spare, BAC039SP");
    await user.click(row);
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(cellKey("v1", "spare"));
    expect(screen.getByRole("button", { name: /submit inspection/i })).toBeEnabled();
  });

  it("opens no tyre while a submit is under way", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn<(cell: string) => void>();
    const onBack = vi.fn();
    const contexts = [unit("v1", "BAC039SP")];
    const damaged: DraftPosition = { ...flaggedSpare("v1"), damageType: "Cut" };
    const positions = { [cellKey("v1", "spare")]: damaged };
    const draft: Draft = {
      clientUuid: "c1",
      vehicleId: "v1",
      fleetNumber: "BAC039SP",
      combinationId: null,
      observedMemberVehicleIds: ["v1"],
      taskId: null,
      startedAt: new Date().toISOString(),
      odometerKm: null,
      comment: null,
      defectReport: null,
      positions,
      warnings: [],
      absentSpares: [],
      driverSubject: "oid-driver-1",
      legacy: false,
      units: null,
    };
    render(
      <CaptureReview
        contexts={contexts}
        draft={draft}
        doneCells={new Set(Object.values(positions).map((p) => cellKey(p.vehicleId, p.positionId)))}
        absentCells={new Set()}
        resumedStartedAt={null}
        onBack={onBack}
        onOpen={onOpen}
        onText={vi.fn()}
        onSubmit={vi.fn()}
        submitting
      />,
    );
    const row = screen.getByRole("button", { name: /damage, Cut/ });
    expect(row).toBeDisabled();
    await user.click(row);
    expect(onOpen).not.toHaveBeenCalled();
    const back = screen.getByRole("button", { name: /back to the vehicle/i });
    expect(back).toBeDisabled();
    await user.click(back);
    expect(onBack).not.toHaveBeenCalled();
  });

  it("names everything it found without a forbidden word", () => {
    const foundOn: Record<WarningCode, "tyre" | "vehicle"> = {
      "FR-INS-031a": "tyre",
      "FR-INS-033": "vehicle",
      "FR-INS-034": "tyre",
      "FR-INS-035": "tyre",
      "FR-INS-036": "tyre",
      "FR-INS-037": "tyre",
      "FR-INS-041": "tyre",
    };
    const recorded = (on: "tyre" | "vehicle"): RecordedWarning[] =>
      (Object.keys(foundOn) as WarningCode[])
        .filter((code) => foundOn[code] === on)
        .map((code) => ({ code, enteredValue: "3", response: "ACKNOWLEDGED" }));
    const flagged: DraftPosition = {
      ...flaggedSpare("v1"),
      warnings: recorded("tyre"),
    };
    const draft: Draft = {
      clientUuid: "c1",
      vehicleId: "v1",
      fleetNumber: "BAC039SP",
      combinationId: null,
      observedMemberVehicleIds: ["v1"],
      taskId: null,
      startedAt: new Date().toISOString(),
      odometerKm: 999999,
      comment: null,
      defectReport: null,
      positions: { [cellKey("v1", "spare")]: flagged },
      warnings: recorded("vehicle"),
      absentSpares: [],
      driverSubject: "oid-driver-1",
      legacy: false,
      units: null,
    };

    const { container } = render(
      <CaptureReview
        contexts={[unit("v1", "BAC039SP")]}
        draft={draft}
        doneCells={new Set([cellKey("v1", "spare")])}
        absentCells={new Set()}
        resumedStartedAt={null}
        onBack={vi.fn()}
        onOpen={vi.fn()}
        onText={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );

    expect(container.querySelectorAll("[data-warning-code]")).toHaveLength(7);
    expectNothingForbiddenSpoken(container, /replacement point/);
  });

  function figuresOf(cell: Draft["warnings"], vehicle: Draft["warnings"] = []) {
    const { container } = render(
      <CaptureReview
        contexts={[unit("v1", "BAC039SP")]}
        draft={{
          clientUuid: "c1",
          vehicleId: "v1",
          fleetNumber: "BAC039SP",
          combinationId: null,
          observedMemberVehicleIds: ["v1"],
          taskId: null,
          startedAt: new Date().toISOString(),
          odometerKm: 999999,
          comment: null,
          defectReport: null,
          positions: { [cellKey("v1", "spare")]: { ...flaggedSpare("v1"), warnings: cell } },
          warnings: vehicle,
          absentSpares: [],
          driverSubject: "oid-driver-1",
          legacy: false,
          units: null,
        }}
        doneCells={new Set([cellKey("v1", "spare")])}
        absentCells={new Set()}
        resumedStartedAt={null}
        onBack={vi.fn()}
        onOpen={vi.fn()}
        onText={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    return (code: string) =>
      container.querySelector(`[data-warning-code="${code}"] .cap-flag-val`)?.textContent;
  }

  it("groups the figure each flag carries", () => {
    const figure = figuresOf(
      [{ code: "FR-INS-031a", enteredValue: "1100", response: "CONFIRMED" }],
      [{ code: "FR-INS-033", enteredValue: "999999", response: "CONFIRMED" }],
    );
    expect(figure("FR-INS-031a")).toBe("1,100");
    expect(figure("FR-INS-033")).toBe("999,999");
  });

  it("shows a fractional figure as stored", () => {
    const figure = figuresOf([
      { code: "FR-INS-041", enteredValue: "3.3000000000000007", response: "ACKNOWLEDGED" },
    ]);
    expect(figure("FR-INS-041")).toBe("3.3000000000000007");
  });
});

describe("CaptureReview's elapsed time", () => {
  const NOW = new Date("2026-08-27T06:00:00Z");

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function subtitleAfter(seconds: number): string | null {
    render(
      <CaptureReview
        contexts={[unit("v1", "BAC039SP")]}
        draft={{
          clientUuid: "c1",
          vehicleId: "v1",
          fleetNumber: "BAC039SP",
          combinationId: null,
          observedMemberVehicleIds: ["v1"],
          taskId: null,
          startedAt: new Date(NOW.getTime() - seconds * 1000).toISOString(),
          odometerKm: null,
          comment: null,
          defectReport: null,
          positions: {},
          warnings: [],
          absentSpares: [],
          driverSubject: "oid-driver-1",
          legacy: false,
          units: null,
        }}
        doneCells={new Set()}
        absentCells={new Set()}
        resumedStartedAt={null}
        onBack={vi.fn()}
        onOpen={vi.fn()}
        onText={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    return screen.getByText(/positions? done/).textContent;
  }

  it.each([
    [42, "42 sec"],
    [59 * 60 + 59, "59 min 59 sec"],
    [60 * 60, "1 hr 0 min"],
    [3 * 3600 + 12 * 60 + 30, "3 hr 12 min"],
    [3 * 86_400, "72 hr 0 min"],
    [1000 * 3600, "1,000 hr 0 min"],
  ])("reads %i seconds as %s", (seconds, words) => {
    expect(subtitleAfter(seconds)).toBe(`0 of 1 position done · ${words}`);
  });
});

describe("the review screen's start line", () => {
  const AT = "2026-11-20T06:00:00.000Z";
  const draft: Draft = {
    clientUuid: "c1",
    vehicleId: "v1",
    fleetNumber: "BAC039SP",
    combinationId: null,
    observedMemberVehicleIds: ["v1"],
    taskId: "k1",
    startedAt: AT,
    odometerKm: null,
    comment: null,
    defectReport: null,
    positions: {},
    warnings: [],
    absentSpares: [],
    driverSubject: "oid-driver-1",
    legacy: false,
    units: null,
  };
  const review = (resumedStartedAt: string | null) =>
    renderWithActor(
      <CaptureReview
        contexts={[unit("v1", "BAC039SP")]}
        draft={draft}
        doneCells={new Set()}
        absentCells={new Set()}
        resumedStartedAt={resumedStartedAt}
        onBack={vi.fn()}
        onOpen={vi.fn()}
        onText={vi.fn()}
        onSubmit={vi.fn()}
      />,
      { actor: { timezone: "Asia/Kolkata" } },
    );

  it("says when a resumed inspection started, in the fleet's time", () => {
    review(AT);
    expect(
      screen.getByText(`Started ${formatTenantInstant(AT, "Asia/Kolkata")}`),
    ).toBeInTheDocument();
  });

  it("says nothing of the start for an inspection begun in this visit", () => {
    review(null);
    expect(screen.queryByText(/^Started /)).toBeNull();
  });
});

describe("the photographs on the phone", () => {
  const DIFFERENT = /a photo and the reading are of different tyres/;
  const NONE = "photo asked for, none taken";
  const positions = {
    [cellKey("v1", "spare")]: {
      ...flaggedSpare("v1"),
      tyreId: "t0",
      warnings: [{ code: "FR-INS-039" as const, enteredValue: null, response: null }],
    },
  };
  const photo = (tyreId: string): PhotoRow => ({
    clientUuid: `ph-${tyreId}`,
    inspectionClientUuid: "c1",
    vehicleId: "v1",
    positionId: "spare",
    tyreId,
    capturedAt: "2026-09-01T08:00:00Z",
    bytes: new ArrayBuffer(4),
    sizeBytes: 4,
    fleetNumber: "FT-01",
    driverSubject: "oid-driver-1",
    legacy: false,
    state: "held",
    addedAt: 1,
    attempts: 0,
    nextAttemptAt: 0,
    lastStatus: null,
    lastCode: null,
  });
  const review = (submitting = false) => (
    <CaptureReview
      contexts={[unit("v1", "FT-01")]}
      draft={{
        clientUuid: "c1",
        vehicleId: "v1",
        fleetNumber: "FT-01",
        combinationId: null,
        observedMemberVehicleIds: ["v1"],
        taskId: null,
        startedAt: "2026-09-01T07:00:00Z",
        odometerKm: null,
        comment: null,
        defectReport: null,
        positions,
        warnings: [],
        absentSpares: [],
        driverSubject: "oid-driver-1",
        legacy: false,
        units: null,
      }}
      doneCells={new Set([cellKey("v1", "spare")])}
      absentCells={new Set()}
      resumedStartedAt={null}
      onBack={vi.fn()}
      onOpen={vi.fn()}
      onText={vi.fn()}
      onSubmit={vi.fn()}
      submitting={submitting}
    />
  );
  beforeEach(() => photoTable().clear());
  afterEach(async () => {
    vi.restoreAllMocks();
    await photoTable().clear();
  });

  it("names one of another tyre that lands after the page has opened", async () => {
    render(review());
    await screen.findByText(NONE);
    await photoTable().add(photo("t1"));
    expect(await screen.findByRole("button", { name: DIFFERENT })).toBeEnabled();
    await photoTable().add(photo("t0"));
    await vi.waitFor(() => expect(screen.queryByText(NONE)).not.toBeInTheDocument());
    await photoTable().delete("ph-t1");
    expect(await screen.findByText("Nothing to flag.")).toBeInTheDocument();
  });

  it("says nothing about them until they are read", () => {
    let read: Parameters<typeof queue.watchPhotoTyres>[1] = () => undefined;
    vi.spyOn(queue, "watchPhotoTyres").mockImplementation((_, onRead) => {
      read = onRead;
      return () => undefined;
    });
    render(review());
    act(() => read(null));
    expect(screen.queryByText(NONE)).not.toBeInTheDocument();
    expect(screen.queryByText("Nothing to flag.")).not.toBeInTheDocument();
    act(() => read(new Map()));
    expect(screen.getByText(NONE)).toBeInTheDocument();
  });

  it("keeps what it said of them while the inspection is sent", async () => {
    await photoTable().add(photo("t1"));
    const { rerender } = render(review());
    await screen.findByRole("button", { name: DIFFERENT });
    rerender(review(true));
    await photoTable().clear();
    await act(() => new Promise((done) => setTimeout(done, 50)));
    expect(screen.getByRole("button", { name: DIFFERENT })).toBeDisabled();
    rerender(review());
    await vi.waitFor(() => expect(screen.queryByText(DIFFERENT)).not.toBeInTheDocument());
  });
});
