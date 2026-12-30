import { StrictMode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type MockInstance,
} from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";

import type { CaptureContext, CapturePosition } from "./captureContext";
import type { DraftPosition } from "./draft";
import { cellKey } from "./draft";
import { PRESSURE_FINISH_DELAY_MS } from "./keypadHolds";
import type { RigPosition } from "./rig";
import { expectNothingForbiddenSpoken } from "../test/spoken";
import { PositionSheet } from "./PositionSheet";
import { ActorContext } from "../auth/actorContext";
import { heldPhoto, signedInAs, stubObjectUrls } from "../test/fixtures";
import * as queue from "./photoQueue";

const position: CapturePosition = {
  id: "p1",
  vehicleId: "v1",
  code: "1",
  sequence: 1,
  axleClass: "STEER",
  axleType: "FIXED",
  side: "LEFT",
  axleNumber: 1,
  isSpare: false,
  unitLabel: null,
  tyreId: null,
  tyreCode: null,
  previousGoverningMm: null,
  previousReadingAt: null,
  fitmentSincePrevious: false,
  targetKpa: 800,
  warnUnderPct: 10,
  criticalUnderPct: 20,
  warnOverPct: 10,
  criticalOverPct: 20,
};

const ctx: CaptureContext = {
  vehicleId: "v1",
  fleetNumber: "BAC039SP",
  registration: null,
  unitKind: "HORSE",
  lastOdometerKm: null,
  lastOdometerAt: null,
  positions: [position],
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

const rig: RigPosition = {
  position,
  key: cellKey(ctx.vehicleId, position.id),
  unit: ctx,
  rigNumber: 1,
};

function props(overrides: {
  onChange?: (p: DraftPosition) => void;
  onDone?: (p: DraftPosition) => void;
  onClose?: () => void;
}) {
  return {
    rig,
    ctx,
    onChange: overrides.onChange ?? vi.fn(),
    onDone: overrides.onDone ?? vi.fn(),
    onClose: overrides.onClose ?? vi.fn(),
    inspection: "insp-1",
    onEnded: vi.fn(),
  };
}

const acknowledged: DraftPosition = {
  positionId: "p1",
  vehicleId: "v1",
  tyreId: null,
  treads: [3, 3, 4],
  pressureKpa: 800,
  pressureTemperature: "UNKNOWN",
  damageType: null,
  tyreDiffers: false,
  note: null,
  seconds: 6,
  warnings: [{ code: "FR-INS-036", enteredValue: "3", response: "ACKNOWLEDGED" }],
};

const PAST_PRESSURE_FINISH_MS = PRESSURE_FINISH_DELAY_MS + 150;

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function enter(user: UserEvent, treads: string[], pressure: string) {
  for (let i = 0; i < treads.length; i++) {
    await user.click(screen.getByRole("button", { name: treads[i] }));
    await advance(250);
    const stillOnField = screen.getByLabelText(`Tread reading ${i + 1} of ${treads.length}`);
    if (stillOnField.getAttribute("aria-current") === "true") {
      await user.click(screen.getByRole("button", { name: /next ›/i }));
    }
  }
  for (const d of pressure.split("")) {
    await user.click(screen.getByRole("button", { name: d }));
  }
  await advance(250);
}

describe("PositionSheet", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("enters three readings and a pressure with no native keyboard", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onDone = vi.fn<(p: DraftPosition) => void>();
    render(<PositionSheet {...props({ onDone })} />);

    expect(document.querySelector("input")).toBeNull();

    await user.click(screen.getByRole("button", { name: "1" }));
    await user.click(screen.getByRole("button", { name: "3" }));
    expect(within(screen.getByLabelText(/Tread reading 1 of 3/)).getByText("13")).toBeVisible();
  });

  it("at 0.5 mm, 1 3 then half reads 13.5", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const halves: CaptureContext = { ...ctx, config: { ...ctx.config, treadGranularityMm: 0.5 } };
    render(<PositionSheet {...props({})} rig={{ ...rig, unit: halves }} ctx={halves} />);
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "1" }));
    await user.click(screen.getByRole("button", { name: "3" }));
    await user.click(screen.getByRole("button", { name: "½" }));

    expect(within(screen.getByLabelText("Tread reading 1 of 3")).getByText("13.5")).toBeVisible();
  });

  it("at 0.5 mm, a half straight after the keypad moves on lands on the cell it left", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const halves: CaptureContext = { ...ctx, config: { ...ctx.config, treadGranularityMm: 0.5 } };
    render(<PositionSheet {...props({})} rig={{ ...rig, unit: halves }} ctx={halves} />);

    await user.click(screen.getByRole("button", { name: "1" }));
    await user.click(screen.getByRole("button", { name: "3" }));
    await advance(250);
    expect(screen.getByLabelText("Tread reading 2 of 3")).toHaveAttribute("aria-current", "true");

    await user.click(screen.getByRole("button", { name: "½" }));
    await advance(250);

    expect(within(screen.getByLabelText("Tread reading 1 of 3")).getByText("13.5")).toBeVisible();
    const second = screen.getByLabelText("Tread reading 2 of 3");
    expect(second).toHaveAttribute("aria-current", "true");
    expect(second).toHaveAttribute("data-empty", "true");
    expect(screen.getByLabelText("Tread reading 3 of 3")).not.toHaveAttribute("aria-current");
  });

  it("at 0.5 mm, a half inside the hold gives 13.5 and one advance", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const halves: CaptureContext = { ...ctx, config: { ...ctx.config, treadGranularityMm: 0.5 } };
    render(<PositionSheet {...props({})} rig={{ ...rig, unit: halves }} ctx={halves} />);

    await user.click(screen.getByRole("button", { name: "1" }));
    await user.click(screen.getByRole("button", { name: "3" }));
    await user.click(screen.getByRole("button", { name: "½" }));
    await advance(250);
    await advance(250);

    expect(within(screen.getByLabelText("Tread reading 1 of 3")).getByText("13.5")).toBeVisible();
    const second = screen.getByLabelText("Tread reading 2 of 3");
    expect(second).toHaveAttribute("aria-current", "true");
    expect(second).toHaveAttribute("data-empty", "true");
    expect(screen.getByLabelText("Tread reading 3 of 3")).not.toHaveAttribute("aria-current");
  });

  it("at 0.5 mm, a half after the advance reaches back over a filled cell", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const halves: CaptureContext = { ...ctx, config: { ...ctx.config, treadGranularityMm: 0.5 } };
    render(
      <PositionSheet
        {...props({})}
        rig={{ ...rig, unit: halves }}
        ctx={halves}
        savedEntry={{ ...acknowledged, treads: [12, 12, 12], warnings: [] }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "1" }));
    await user.click(screen.getByRole("button", { name: "3" }));
    await advance(250);
    await user.click(screen.getByRole("button", { name: "½" }));
    await advance(250);

    expect(within(screen.getByLabelText("Tread reading 1 of 3")).getByText("13.5")).toBeVisible();
    const second = screen.getByLabelText("Tread reading 2 of 3");
    expect(within(second).getByText("12")).toBeVisible();
    expect(second).toHaveAttribute("aria-current", "true");
    expect(screen.getByLabelText("Tread reading 3 of 3")).not.toHaveAttribute("aria-current");
  });

  it("at 0.5 mm, a double half after the advance stays on the cell it left", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const halves: CaptureContext = { ...ctx, config: { ...ctx.config, treadGranularityMm: 0.5 } };
    render(
      <PositionSheet
        {...props({})}
        rig={{ ...rig, unit: halves }}
        ctx={halves}
        savedEntry={{ ...acknowledged, treads: [12, 12, 12], warnings: [] }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "1" }));
    await user.click(screen.getByRole("button", { name: "3" }));
    await advance(250);
    await user.click(screen.getByRole("button", { name: "½" }));
    await user.click(screen.getByRole("button", { name: "½" }));
    await advance(250);

    expect(within(screen.getByLabelText("Tread reading 1 of 3")).getByText("13.5")).toBeVisible();
    const second = screen.getByLabelText("Tread reading 2 of 3");
    expect(within(second).getByText("12")).toBeVisible();
    expect(second).toHaveAttribute("aria-current", "true");
    expect(screen.getByLabelText("Tread reading 3 of 3")).not.toHaveAttribute("aria-current");
  });

  it("at 0.5 mm, a half after a tap on a filled cell adds it there", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const halves: CaptureContext = { ...ctx, config: { ...ctx.config, treadGranularityMm: 0.5 } };
    render(
      <PositionSheet
        {...props({})}
        rig={{ ...rig, unit: halves }}
        ctx={halves}
        savedEntry={{ ...acknowledged, treads: [12, 12, 12], warnings: [] }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "1" }));
    await user.click(screen.getByRole("button", { name: "3" }));
    await advance(250);
    await user.click(screen.getByLabelText("Tread reading 2 of 3"));
    await user.click(screen.getByRole("button", { name: "½" }));

    expect(within(screen.getByLabelText("Tread reading 1 of 3")).getByText("13")).toBeVisible();
    expect(within(screen.getByLabelText("Tread reading 2 of 3")).getByText("12.5")).toBeVisible();
  });

  it("at 0.5 mm, saves the half a reach-back adds", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onChange = vi.fn<(p: DraftPosition) => void>();
    const halves: CaptureContext = { ...ctx, config: { ...ctx.config, treadGranularityMm: 0.5 } };
    render(<PositionSheet {...props({ onChange })} rig={{ ...rig, unit: halves }} ctx={halves} />);

    await user.click(screen.getByRole("button", { name: "1" }));
    await user.click(screen.getByRole("button", { name: "3" }));
    await advance(250);
    await user.click(screen.getByRole("button", { name: "½" }));

    expect(onChange.mock.lastCall?.[0].treads).toEqual([13.5, null, null]);
  });

  it("at 0.5 mm, a half at 35 inside the hold leaves 35 and advances once", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const halves: CaptureContext = { ...ctx, config: { ...ctx.config, treadGranularityMm: 0.5 } };
    render(<PositionSheet {...props({})} rig={{ ...rig, unit: halves }} ctx={halves} />);

    await user.click(screen.getByRole("button", { name: "3" }));
    await user.click(screen.getByRole("button", { name: "5" }));
    await user.click(screen.getByRole("button", { name: "½" }));
    await advance(250);
    await advance(250);

    expect(within(screen.getByLabelText("Tread reading 1 of 3")).getByText("35")).toBeVisible();
    expect(screen.getByLabelText("Tread reading 2 of 3")).toHaveAttribute("aria-current", "true");
    expect(screen.getByLabelText("Tread reading 3 of 3")).not.toHaveAttribute("aria-current");
  });

  it("at 0.5 mm, a half after the go key reaches back and nothing skips", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const halves: CaptureContext = { ...ctx, config: { ...ctx.config, treadGranularityMm: 0.5 } };
    render(<PositionSheet {...props({})} rig={{ ...rig, unit: halves }} ctx={halves} />);

    await user.click(screen.getByRole("button", { name: "3" }));
    await user.click(screen.getByRole("button", { name: /next ›/i }));
    await user.click(screen.getByRole("button", { name: "½" }));
    await advance(250);

    expect(within(screen.getByLabelText("Tread reading 1 of 3")).getByText("3.5")).toBeVisible();
    const second = screen.getByLabelText("Tread reading 2 of 3");
    expect(second).toHaveAttribute("aria-current", "true");
    expect(second).toHaveAttribute("data-empty", "true");
    expect(screen.getByLabelText("Tread reading 3 of 3")).not.toHaveAttribute("aria-current");
  });

  it("never speaks a forbidden word on an untouched sheet", () => {
    const { container } = render(<PositionSheet {...props({})} />);
    expectNothingForbiddenSpoken(container, /tread reading 1 of 3/);
  });

  it("warns below the threshold without calling it a legal limit", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { container } = render(<PositionSheet {...props({})} />);
    await enter(user, ["3", "3", "4"], "800");

    expect(screen.getByRole("alert")).toHaveTextContent(/replacement point/i);
    expectNothingForbiddenSpoken(container, /replacement point/);
  });

  it("holds a warned position until the driver acknowledges", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onDone = vi.fn<(p: DraftPosition) => void>();
    render(<PositionSheet {...props({ onDone })} />);
    await enter(user, ["3", "3", "4"], "800");

    expect(onDone).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /seen it/i }));

    expect(onDone).toHaveBeenCalledOnce();
    expect(onDone.mock.calls[0][0].warnings[0]).toMatchObject({
      code: "FR-INS-036",
      response: "ACKNOWLEDGED",
    });
  });

  it("finishes a position with nothing to flag without a further tap", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onDone = vi.fn<(p: DraftPosition) => void>();
    render(<PositionSheet {...props({ onDone })} />);
    await enter(user, ["9", "9", "9"], "800");

    expect(onDone).not.toHaveBeenCalled();
    await advance(PAST_PRESSURE_FINISH_MS);

    expect(onDone).toHaveBeenCalledOnce();
    expect(onDone.mock.calls[0][0].pressureKpa).toBe(800);
    expect(onDone.mock.calls[0][0].warnings).toEqual([]);
  });

  it("does not finish a position whose pressure moved inside the hold", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onDone = vi.fn<(p: DraftPosition) => void>();
    render(<PositionSheet {...props({ onDone })} />);
    await enter(user, ["9", "9", "9"], "800");
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await advance(PAST_PRESSURE_FINISH_MS);

    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Pressure")).toHaveTextContent("–");
  });

  it("records how long the position took", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onDone = vi.fn<(p: DraftPosition) => void>();
    render(<PositionSheet {...props({ onDone })} />);
    await enter(user, ["9", "9", "9"], "800");
    await user.click(screen.getByRole("button", { name: /done ›/i }));

    expect(onDone.mock.calls[0][0].seconds).toBe(1);
  });

  it("adds elapsed time to what was already carried on a reopened position", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onDone = vi.fn<(p: DraftPosition) => void>();
    render(
      <PositionSheet
        {...props({ onDone })}
        savedEntry={{
          positionId: "p1",
          vehicleId: "v1",
          tyreId: null,
          treads: [13, 13, 14],
          pressureKpa: 800,
          pressureTemperature: "UNKNOWN",
          damageType: null,
          tyreDiffers: false,
          note: null,
          seconds: 6,
          warnings: [],
        }}
      />,
    );
    await advance(2000);
    await user.click(screen.getByRole("button", { name: /done ›/i }));

    expect(onDone.mock.calls[0][0].seconds).toBe(8);
  });

  it("auto-advances once a digit settles the field", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<PositionSheet {...props({})} />);

    await user.click(screen.getByRole("button", { name: "4" }));
    await advance(250);

    expect(screen.getByLabelText(/Tread reading 1 of 3/)).not.toHaveAttribute("aria-current");
    expect(screen.getByLabelText(/Tread reading 2 of 3/)).toHaveAttribute("aria-current", "true");
  });

  it("does not auto-advance a digit that leaves the field unsettled", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<PositionSheet {...props({})} />);

    await user.click(screen.getByRole("button", { name: "3" }));
    await advance(250);

    expect(screen.getByLabelText(/Tread reading 1 of 3/)).toHaveAttribute("aria-current", "true");
  });

  it("records an unanswered warning when the position is closed rather than finished", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onChange = vi.fn<(p: DraftPosition) => void>();
    const onDone = vi.fn<(p: DraftPosition) => void>();
    const onClose = vi.fn();
    render(<PositionSheet {...props({ onChange, onDone, onClose })} />);
    await enter(user, ["3", "3", "4"], "800");

    await user.click(screen.getByRole("button", { name: "Close" }));

    expect(onDone).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
    expect(onChange.mock.lastCall?.[0].warnings).toEqual([
      { code: "FR-INS-036", enteredValue: "3", response: null },
    ]);
  });

  it("does not record a warning the driver corrected before closing", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onChange = vi.fn<(p: DraftPosition) => void>();
    render(<PositionSheet {...props({ onChange })} />);
    await enter(user, ["3", "5", "6"], "800");
    expect(screen.getByRole("alert")).toBeTruthy();

    await user.click(screen.getByLabelText("Tread reading 1 of 3"));
    await user.click(screen.getByRole("button", { name: "7" }));
    await advance(250);
    await user.click(screen.getByRole("button", { name: "Close" }));

    expect(screen.queryByRole("alert")).toBeNull();
    expect(onChange.mock.lastCall?.[0].warnings).toEqual([]);
  });

  it("leaves a finished position's recorded response alone when it is only reopened", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onChange = vi.fn<(p: DraftPosition) => void>();
    const onClose = vi.fn();
    render(<PositionSheet {...props({ onChange, onClose })} savedEntry={acknowledged} />);

    await user.click(screen.getByRole("button", { name: "Close" }));

    expect(onChange).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("saves nothing when a driver taps a field and changes nothing", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onChange = vi.fn<(p: DraftPosition) => void>();
    render(<PositionSheet {...props({ onChange })} savedEntry={acknowledged} />);

    await user.click(screen.getByLabelText("Tread reading 1 of 3"));
    await advance(250);
    await user.click(screen.getByRole("button", { name: "Close" }));

    expect(onChange).not.toHaveBeenCalled();
  });

  it("saves each digit once, with the warnings of the entry it completes", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onChange = vi.fn<(p: DraftPosition) => void>();
    render(<PositionSheet {...props({ onChange })} />);
    for (const digit of ["3", "9", "9"]) {
      await user.click(screen.getByRole("button", { name: digit }));
      await user.click(screen.getByRole("button", { name: /next ›/i }));
    }

    expect(onChange.mock.calls.map(([p]) => p.treads)).toEqual([
      [3, null, null],
      [3, 9, null],
      [3, 9, 9],
    ]);
    expect(onChange.mock.calls.map(([p]) => p.warnings.map((w) => w.code))).toEqual([
      [],
      [],
      ["FR-INS-036", "FR-INS-041"],
    ]);
  });

  it("records an unanswered warning when a reopened position is edited and closed", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onChange = vi.fn<(p: DraftPosition) => void>();
    render(<PositionSheet {...props({ onChange })} savedEntry={acknowledged} />);

    await user.click(screen.getByLabelText("Tread reading 1 of 3"));
    await user.click(screen.getByRole("button", { name: "4" }));
    await advance(250);
    await user.click(screen.getByRole("button", { name: "Close" }));

    expect(onChange.mock.lastCall?.[0].treads).toEqual([4, 3, 4]);
    expect(onChange.mock.lastCall?.[0].warnings).toEqual([
      { code: "FR-INS-036", enteredValue: "3", response: null },
    ]);
  });

  it("warns on the treads before a pressure has been entered", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<PositionSheet {...props({})} />);

    for (const [i, d] of ["3", "3", "4"].entries()) {
      await user.click(screen.getByRole("button", { name: d }));
      await advance(250);
      const field = screen.getByLabelText(`Tread reading ${i + 1} of 3`);
      if (field.getAttribute("aria-current") === "true") {
        await user.click(screen.getByRole("button", { name: /next ›/i }));
      }
    }

    expect(screen.getByLabelText("Pressure")).toHaveTextContent("–");
    expect(screen.getByRole("alert")).toHaveTextContent(/replacement point/i);
  });

  it("bands against the clock the sheet opened with, not the clock at entry", async () => {
    const lastRead = "2026-07-28T06:00:00Z";
    const openedAMonthLater = new Date("2026-08-27T06:00:00Z");
    const typedThreeMonthsLater = new Date("2026-10-26T06:00:00Z");
    vi.setSystemTime(openedAMonthLater);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onDone = vi.fn<(p: DraftPosition) => void>();
    const lastReadAt14Mm = { ...position, previousGoverningMm: 14, previousReadingAt: lastRead };
    const slowWearingFleet: CaptureContext = {
      ...ctx,
      positions: [lastReadAt14Mm],
      cohortWearRateMmPerMonth: { "STEER:FIXED": 0.8 },
    };
    render(
      <PositionSheet
        {...props({ onDone })}
        rig={{ ...rig, position: lastReadAt14Mm, unit: slowWearingFleet }}
        ctx={slowWearingFleet}
      />,
    );

    vi.setSystemTime(typedThreeMonthsLater);
    await enter(user, ["9", "9", "9"], "800");
    await advance(PAST_PRESSURE_FINISH_MS);

    expect(screen.getByRole("alert")).toHaveTextContent(/wearing far faster/i);
    expect(onDone).not.toHaveBeenCalled();
  });

  it("names a spare's sheet for the unit that owns it", () => {
    const spare = { ...position, isSpare: true };
    render(<PositionSheet {...props({})} rig={{ ...rig, position: spare, rigNumber: null }} />);
    expect(screen.getByRole("region", { name: "Spare, BAC039SP" })).toBeInTheDocument();
  });

  it("names the unit, the axle and the side in the header", () => {
    const { rerender } = render(
      <PositionSheet {...props({})} rig={{ ...rig, position: { ...position, side: "RIGHT" } }} />,
    );
    expect(screen.getByText("BAC039SP · steer · axle 1, right")).toBeInTheDocument();

    const spare = { ...position, isSpare: true, axleClass: "SPARE", axleNumber: null, side: null };
    rerender(<PositionSheet {...props({})} rig={{ ...rig, position: spare, rigNumber: null }} />);
    expect(screen.getByText("BAC039SP · spare")).toBeInTheDocument();
  });

  it("names a dual position inner or outer in the header, never in the tread fields", () => {
    const dual = { ...position, axleClass: "DRIVE", axleNumber: 2, slot: "INNER" as const };
    const { container, rerender } = render(
      <PositionSheet {...props({})} rig={{ ...rig, position: dual }} />,
    );
    expect(screen.getByText("BAC039SP · drive · axle 2, left inner")).toBeInTheDocument();
    expectNothingForbiddenSpoken(container, /tread reading 1 of 3/);

    rerender(
      <PositionSheet
        {...props({})}
        rig={{ ...rig, position: { ...dual, slot: "SINGLE" as const } }}
      />,
    );
    expect(screen.getByText("BAC039SP · drive · axle 2, left")).toBeInTheDocument();
  });

  it("shows the saved readings when a position is reopened", () => {
    render(
      <PositionSheet
        {...props({})}
        savedEntry={{
          positionId: "p1",
          vehicleId: "v1",
          tyreId: null,
          treads: [13, 13, 14],
          pressureKpa: 800,
          pressureTemperature: "UNKNOWN",
          damageType: null,
          tyreDiffers: false,
          note: null,
          seconds: 6,
          warnings: [],
        }}
      />,
    );
    expect(within(screen.getByLabelText(/Tread reading 1 of 3/)).getByText("13")).toBeVisible();
    expect(screen.getByLabelText(/Pressure/)).toHaveTextContent("800");
  });

  it("persists on the first digit, not on completion", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onChange = vi.fn<(p: DraftPosition) => void>();
    render(<PositionSheet {...props({ onChange })} />);

    await user.click(screen.getByRole("button", { name: "1" }));

    expect(onChange).toHaveBeenCalled();
    expect(onChange.mock.calls[0][0].treads[0]).toBe(1);
  });

  it("does not fire onChange for the untouched position on a StrictMode mount", () => {
    const onChange = vi.fn<(p: DraftPosition) => void>();
    render(
      <StrictMode>
        <PositionSheet {...props({ onChange })} />
      </StrictMode>,
    );
    expect(onChange).not.toHaveBeenCalled();
  });

  it("reopens a half-entered position on its first empty field", () => {
    render(
      <PositionSheet
        {...props({})}
        savedEntry={{
          positionId: "p1",
          vehicleId: "v1",
          tyreId: null,
          treads: [12, 13, null],
          pressureKpa: null,
          pressureTemperature: "UNKNOWN",
          damageType: null,
          tyreDiffers: false,
          note: null,
          seconds: 4,
          warnings: [],
        }}
      />,
    );
    expect(screen.getByLabelText(/Tread reading 3 of 3/)).toHaveAttribute("aria-current", "true");
    expect(screen.getByLabelText(/Tread reading 1 of 3/)).not.toHaveAttribute("aria-current");
  });

  it("reopens a tread-complete position on the pressure field", () => {
    render(
      <PositionSheet
        {...props({})}
        savedEntry={{
          positionId: "p1",
          vehicleId: "v1",
          tyreId: null,
          treads: [12, 13, 14],
          pressureKpa: null,
          pressureTemperature: "UNKNOWN",
          damageType: null,
          tyreDiffers: false,
          note: null,
          seconds: 4,
          warnings: [],
        }}
      />,
    );
    expect(screen.getByLabelText(/Pressure/)).toHaveAttribute("aria-current", "true");
  });

  it("reopens a complete position on the first field", () => {
    render(
      <PositionSheet
        {...props({})}
        savedEntry={{
          positionId: "p1",
          vehicleId: "v1",
          tyreId: null,
          treads: [12, 13, 14],
          pressureKpa: 800,
          pressureTemperature: "UNKNOWN",
          damageType: null,
          tyreDiffers: false,
          note: null,
          seconds: 4,
          warnings: [],
        }}
      />,
    );
    expect(screen.getByLabelText(/Tread reading 1 of 3/)).toHaveAttribute("aria-current", "true");
  });

  it("offers 'No spare on this unit' on a spare sheet and nowhere else", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onAbsent = vi.fn();
    const spare = { ...position, id: "s1", isSpare: true, axleClass: "SPARE", axleNumber: null };
    const { container } = render(
      <PositionSheet
        {...props({})}
        rig={{ ...rig, position: spare, key: cellKey("v1", "s1"), rigNumber: null }}
        onAbsent={onAbsent}
      />,
    );
    await user.click(screen.getByRole("button", { name: /no spare on this unit/i }));
    expect(onAbsent).toHaveBeenCalledWith(spare, true);
    expectNothingForbiddenSpoken(container, /no spare on this unit/i);
  });

  it("shows no spare action on a running position", () => {
    const { container } = render(<PositionSheet {...props({})} onAbsent={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /no spare/i })).toBeNull();
    expectNothingForbiddenSpoken(container, /tread reading 1 of 3/);
  });

  it("lets the driver take back an absent mark from the same sheet", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onAbsent = vi.fn();
    const spare = { ...position, id: "s1", isSpare: true, axleClass: "SPARE", axleNumber: null };
    const { container } = render(
      <PositionSheet
        {...props({})}
        rig={{ ...rig, position: spare, key: cellKey("v1", "s1"), rigNumber: null }}
        absent
        onAbsent={onAbsent}
      />,
    );
    await user.click(screen.getByRole("button", { name: /spare is here/i }));
    expect(onAbsent).toHaveBeenCalledWith(spare, false);
    expectNothingForbiddenSpoken(container, /spare is here/i);
  });

  it("clears the needs-a-reading mark when the driver taps 'Spare is here'", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const spare = { ...position, id: "s1", isSpare: true, axleClass: "SPARE", axleNumber: null };
    render(
      <PositionSheet
        {...props({})}
        rig={{ ...rig, position: spare, key: cellKey("v1", "s1"), rigNumber: null }}
        absent
        onAbsent={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: /next ›/i }));
    expect(screen.getByLabelText("Tread reading 1 of 3")).toHaveAttribute("data-needs");
    expect(screen.getByText("Tread reading 1 of 3 is empty.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /spare is here/i }));

    expect(document.querySelector("[data-needs]")).toBeNull();
    expect(screen.queryByText(/ is empty\.$/)).toBeNull();
  });

  it("shows the plan-view glyph for the tyre's side and the one-line hint", () => {
    const { container } = render(
      <PositionSheet {...props({})} rig={{ ...rig, position: { ...position, side: "RIGHT" } }} />,
    );
    expect(screen.getByRole("img", { name: /right side of the vehicle/i })).toBeInTheDocument();
    expect(screen.getByText(/left to right, as seen from above/i)).toBeInTheDocument();
    expectNothingForbiddenSpoken(container, /as seen from above/i);
  });

  it("shows no glyph on a spare", () => {
    const spare = { ...position, isSpare: true, axleClass: "SPARE", axleNumber: null, side: null };
    render(<PositionSheet {...props({})} rig={{ ...rig, position: spare, rigNumber: null }} />);
    expect(screen.queryByRole("img")).toBeNull();
  });
});

describe("the pressure field's unit", () => {
  it("shows the tenant's pressure unit beside the field", () => {
    render(
      <ActorContext.Provider value={signedInAs({ pressureUnit: "XKPA" })}>
        <PositionSheet {...props({})} />
      </ActorContext.Provider>,
    );
    expect(screen.getByText("XKPA")).toBeInTheDocument();
  });
});

describe("the pressure field's grouping", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows a four-digit pressure with a comma while it is typed", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<PositionSheet {...props({})} />);

    await user.click(screen.getByLabelText("Pressure"));
    for (const d of "1100") {
      await user.click(screen.getByRole("button", { name: d }));
    }

    expect(within(screen.getByLabelText("Pressure")).getByText("1,100")).toBeVisible();
  });
});

describe("Next on an empty box (TYRE-491)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const nextKey = () => screen.getByRole("button", { name: /next ›/i });
  const spoken = (name: string) => `${name} is empty.`;

  it("the ticket's sequence: 8, the auto-advance, then Next leaves reading 2 focused, empty, marked and said", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onChange = vi.fn<(p: DraftPosition) => void>();
    render(<PositionSheet {...props({ onChange })} />);
    await user.click(screen.getByRole("button", { name: "8" }));
    await advance(250);
    const second = screen.getByLabelText("Tread reading 2 of 3");
    expect(second).toHaveAttribute("aria-current", "true");
    const writes = onChange.mock.calls.length;

    await user.click(nextKey());

    expect(second).toHaveAttribute("aria-current", "true");
    expect(second).toHaveAttribute("data-empty", "true");
    expect(second).toHaveAttribute("data-needs");
    expect(screen.getByText(spoken("Tread reading 2 of 3"))).toBeInTheDocument();
    const third = screen.getByLabelText("Tread reading 3 of 3");
    expect(third).not.toHaveAttribute("aria-current");
    expect(third).toHaveAttribute("data-empty", "true");
    expect(third).not.toHaveAttribute("data-needs");
    expect(onChange).toHaveBeenCalledTimes(writes);

    await user.click(screen.getByRole("button", { name: "5" }));
    expect(second).not.toHaveAttribute("data-needs");
    expect(screen.queryByText(/ is empty\.$/)).toBeNull();
  });

  it("an empty pressure with every tread filled stays, marked and said", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<PositionSheet {...props({})} />);
    for (let i = 0; i < 3; i++) {
      await user.click(screen.getByRole("button", { name: "9" }));
      await advance(250);
    }
    expect(screen.getByLabelText("Pressure")).toHaveAttribute("aria-current", "true");

    await user.click(nextKey());

    expect(screen.getByLabelText("Pressure")).toHaveAttribute("data-needs");
    expect(screen.getByText(spoken("Pressure"))).toBeInTheDocument();
  });

  it("a second Next stays again, shakes again and is said again", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onChange = vi.fn<(p: DraftPosition) => void>();
    render(<PositionSheet {...props({ onChange })} />);
    await user.click(screen.getByRole("button", { name: "8" }));
    await advance(250);
    const writes = onChange.mock.calls.length;
    const second = screen.getByLabelText("Tread reading 2 of 3");

    await user.click(nextKey());
    const shake = second.getAttribute("data-needs");
    const words = screen.getByText(spoken("Tread reading 2 of 3"));
    await user.click(nextKey());

    expect(second.getAttribute("data-needs")).not.toBe(shake);
    expect(screen.getByText(spoken("Tread reading 2 of 3"))).not.toBe(words);
    expect(second).toHaveAttribute("aria-current", "true");
    expect(onChange).toHaveBeenCalledTimes(writes);
  });

  it("a tap on another box clears the mark, which does not follow focus", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<PositionSheet {...props({})} />);
    await user.click(screen.getByRole("button", { name: "8" }));
    await advance(250);
    await user.click(nextKey());
    expect(screen.getByLabelText("Tread reading 2 of 3")).toHaveAttribute("data-needs");
    expect(screen.getByText(spoken("Tread reading 2 of 3"))).toBeInTheDocument();

    await user.click(screen.getByLabelText("Tread reading 3 of 3"));

    expect(document.querySelector("[data-needs]")).toBeNull();
    expect(screen.queryByText(/ is empty\.$/)).toBeNull();
  });

  it("at 0.5 mm a half after the auto-advance and a stayed Next reaches back", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const halves: CaptureContext = { ...ctx, config: { ...ctx.config, treadGranularityMm: 0.5 } };
    render(<PositionSheet {...props({})} rig={{ ...rig, unit: halves }} ctx={halves} />);
    await user.click(screen.getByRole("button", { name: "1" }));
    await user.click(screen.getByRole("button", { name: "3" }));
    await advance(250);
    await user.click(nextKey());
    expect(screen.getByLabelText("Tread reading 2 of 3")).toHaveAttribute("data-needs");

    await user.click(screen.getByRole("button", { name: "½" }));
    await advance(250);

    expect(within(screen.getByLabelText("Tread reading 1 of 3")).getByText("13.5")).toBeVisible();
    const second = screen.getByLabelText("Tread reading 2 of 3");
    expect(second).toHaveAttribute("aria-current", "true");
    expect(second).toHaveAttribute("data-empty", "true");
    expect(second).not.toHaveAttribute("data-needs");
  });

  it("a normal position shows no mark and costs no extra tap", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onDone = vi.fn<(p: DraftPosition) => void>();
    render(<PositionSheet {...props({ onDone })} />);

    await enter(user, ["9", "9", "9"], "800");
    await advance(PAST_PRESSURE_FINISH_MS);

    expect(onDone).toHaveBeenCalledOnce();
    expect(document.querySelector("[data-needs]")).toBeNull();
  });
});

describe("the tyre sheet's damage, tyre flag and photographs", () => {
  function sheetCtx(
    over: {
      photoRequirement?: string;
      photoMaxPerPosition?: number;
      damageTypes?: string[] | null;
    } = {},
  ): CaptureContext {
    return {
      ...ctx,
      config: {
        ...ctx.config,
        photoRequirement: over.photoRequirement ?? "optional",
        photoMaxPerPosition: over.photoMaxPerPosition ?? 2,
        photoMaxDimensionPx: 1600,
        photoJpegQualityPct: 70,
        ...(over.damageTypes === null ? {} : { damageTypes: over.damageTypes ?? ["Cut", "Bulge"] }),
      },
    };
  }

  const fitted: CapturePosition = { ...position, tyreId: "t1", tyreCode: "T-0001" };

  function sheet(
    c: CaptureContext,
    over: {
      onChange?: (p: DraftPosition) => void;
      onDone?: (p: DraftPosition) => void;
      onClose?: () => void;
      savedEntry?: DraftPosition;
      pos?: CapturePosition;
    } = {},
  ) {
    const pos = over.pos ?? fitted;
    return (
      <PositionSheet
        rig={{ position: pos, key: cellKey(c.vehicleId, pos.id), unit: c, rigNumber: 1 }}
        ctx={c}
        savedEntry={over.savedEntry}
        onChange={over.onChange ?? vi.fn()}
        onDone={over.onDone ?? vi.fn()}
        onClose={over.onClose ?? vi.fn()}
        inspection="insp-1"
        onEnded={vi.fn()}
      />
    );
  }

  const codes = (p: DraftPosition | undefined) =>
    p?.warnings.map((w) => [w.code, w.response]) ?? [];

  let reads: MockInstance<typeof queue.heldPhotosAt>;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    stubObjectUrls();
    reads = vi.spyOn(queue, "heldPhotosAt").mockResolvedValue([]);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const userFor = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const onePhoto = (tyreId?: string | null) => {
    const row = heldPhoto({ clientUuid: "ph-1" });
    return [{ clientUuid: row.clientUuid, tyreId, bytes: row.bytes }];
  };

  it("1. closes a clean tyre by itself, at no added tap", async () => {
    const user = userFor();
    const onDone = vi.fn<(p: DraftPosition) => void>();
    render(sheet(sheetCtx(), { onDone }));
    await enter(user, ["9", "9", "9"], "800");
    await advance(PAST_PRESSURE_FINISH_MS);
    expect(onDone).toHaveBeenCalledOnce();
    expect(onDone.mock.calls[0][0]).toMatchObject({ damageType: null, tyreDiffers: false });
  });

  it("2. flags a tyre that is not the one expected, and a second tap clears it", async () => {
    const user = userFor();
    const { unmount } = render(sheet(sheetCtx(), { pos: position }));
    expect(screen.queryByRole("button", { name: "Not the tyre I expected" })).toBeNull();
    unmount();

    const onChange = vi.fn<(p: DraftPosition) => void>();
    render(sheet(sheetCtx(), { onChange }));
    const toggle = screen.getByRole("button", { name: "Not the tyre I expected" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(onChange.mock.lastCall?.[0].tyreDiffers).toBe(true);
    expect(screen.getByLabelText("Tread reading 1 of 3")).toHaveAttribute("aria-current", "true");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(onChange.mock.lastCall?.[0].tyreDiffers).toBe(false);
  });

  it("3. records damage in two taps, keeps the note with its type, and removes both", async () => {
    const user = userFor();
    const onChange = vi.fn<(p: DraftPosition) => void>();
    const onDone = vi.fn<(p: DraftPosition) => void>();
    render(sheet(sheetCtx(), { onChange, onDone }));
    await user.click(screen.getByRole("button", { name: "Damage" }));
    await user.click(screen.getByRole("radio", { name: "Cut" }));
    expect(onChange.mock.lastCall?.[0]).toMatchObject({ damageType: "Cut" });
    expect(screen.getByRole("button", { name: "Damage: Cut" })).toBeInTheDocument();
    const calls = onChange.mock.calls.length;
    await user.type(screen.getByRole("textbox", { name: "Note (optional)" }), "deep");
    expect(onChange.mock.calls.length).toBe(calls + 4);
    expect(onChange.mock.lastCall?.[0].note).toBe("deep");
    await user.click(screen.getByRole("radio", { name: "Cut" }));
    expect(onChange.mock.lastCall?.[0]).toMatchObject({
      damageType: null,
      note: null,
    });
    expect(screen.queryByRole("textbox", { name: "Note (optional)" })).toBeNull();

    await enter(user, ["9", "9", "9"], "800");
    await advance(PAST_PRESSURE_FINISH_MS);
    expect(onDone).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /done ›/i }));
    expect(onDone).toHaveBeenCalledOnce();
  });

  it("4. offers no Damage where the fleet has no damage types", async () => {
    const user = userFor();
    for (const damageTypes of [[], null]) {
      const { unmount } = render(
        sheet(sheetCtx({ damageTypes, photoRequirement: "on_exception" })),
      );
      expect(screen.queryByRole("button", { name: /^Damage/ })).toBeNull();
      await enter(user, ["3", "3", "4"], "800");
      await user.click(screen.getByRole("button", { name: /next: photo/i }));
      expect(screen.queryByRole("radiogroup", { name: "Damage type" })).toBeNull();
      unmount();
    }
  });

  it("5. takes a photograph in one tap and shows it held on the phone", async () => {
    const user = userFor();
    const add = vi.spyOn(queue, "addPhoto").mockResolvedValue({ ok: true, clientUuid: "ph-1" });
    const c = sheetCtx({ photoMaxPerPosition: 1 });
    const { container } = render(sheet(c));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("no camera input");
    const click = vi.spyOn(input, "click");
    await user.click(screen.getByRole("button", { name: "Photo" }));
    expect(click).toHaveBeenCalledOnce();
    reads.mockResolvedValue(onePhoto());
    const file = new File(["x"], "a.jpg", { type: "image/jpeg" });
    fireEvent.change(input, { target: { files: [file] } });
    await advance(0);
    expect(add).toHaveBeenCalledWith(
      "insp-1",
      file,
      { vehicleId: "v1", positionId: "p1", tyreId: "t1" },
      expect.objectContaining({ maxPerPosition: 1 }),
    );
    expect(screen.getByText("On phone")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove photo 1" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Photo" })).toBeNull();
  });

  it("5b. says the phone is short of space and keeps the readings enterable", async () => {
    const user = userFor();
    vi.spyOn(queue, "addPhoto").mockResolvedValue({ ok: false, reason: "no_room" });
    const { container } = render(sheet(sheetCtx()));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("no camera input");
    fireEvent.change(input, { target: { files: [new File(["x"], "a.jpg")] } });
    await advance(0);
    const notice = screen.getByText(
      "Keep reading. The office will ask for this photo later.",
    ).parentElement!;
    expect(within(notice).getByText("Not enough space for photos")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "9" }));
    expect(screen.getByLabelText("Tread reading 1 of 3")).toHaveTextContent("9");
  });

  it("5c. says a refusal in a status line that was already there", async () => {
    vi.spyOn(queue, "addPhoto").mockResolvedValue({ ok: false, reason: "limit" });
    const { container } = render(sheet(sheetCtx()));
    const line = screen.getByRole("status");
    expect(line).toBeEmptyDOMElement();
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("no camera input");
    fireEvent.change(input, { target: { files: [new File(["x"], "a.jpg")] } });
    await advance(0);
    expect(line).toHaveTextContent("This tyre has all the photos it can take.");
  });

  it.each(["optional", "mandatory"])(
    "5d. under %s says short of space in the status line that was already there",
    async (photoRequirement) => {
      const user = userFor();
      vi.spyOn(queue, "addPhoto").mockResolvedValue({ ok: false, reason: "no_room" });
      const { container } = render(sheet(sheetCtx({ photoRequirement })));
      const line = screen.getByRole("status");
      if (photoRequirement === "mandatory") {
        await enter(user, ["9", "9", "9"], "800");
        await advance(PAST_PRESSURE_FINISH_MS);
        expect(screen.getByText("Photo needed")).toBeInTheDocument();
      }
      expect(line).toBeEmptyDOMElement();
      const input = container.querySelector<HTMLInputElement>('input[type="file"]');
      if (!input) throw new Error("no camera input");
      fireEvent.change(input, { target: { files: [new File(["x"], "a.jpg")] } });
      await advance(0);
      expect(line).toHaveTextContent("Not enough space for photos");
      const saying = screen
        .getAllByRole("status")
        .filter((s) => s.textContent?.includes("Not enough space for photos"));
      expect(saying).toEqual([line]);
    },
  );

  it("6. under on_exception a worn tyre gets the photo step, and the record keeps its answers", async () => {
    const user = userFor();
    const onChange = vi.fn<(p: DraftPosition) => void>();
    const onDone = vi.fn<(p: DraftPosition) => void>();
    render(sheet(sheetCtx({ photoRequirement: "on_exception" }), { onChange, onDone }));
    await enter(user, ["3", "3", "4"], "800");
    await user.click(screen.getByRole("button", { name: "Next: photo ›" }));
    expect(screen.getByText("Photo needed")).toBeInTheDocument();
    expect(screen.getByText("This fleet asks for a photo of this tyre.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "1" })).toBeNull();
    const answered = [
      ["FR-INS-036", "ACKNOWLEDGED"],
      ["FR-INS-039", "ACKNOWLEDGED"],
    ];
    expect(codes(onChange.mock.lastCall?.[0])).toEqual(answered);
    await user.click(screen.getByRole("radio", { name: "Cut" }));
    expect(onChange.mock.lastCall?.[0].damageType).toBe("Cut");
    expect(codes(onChange.mock.lastCall?.[0])).toEqual(answered);
    await user.click(screen.getByRole("button", { name: "Next tyre, photo later" }));
    expect(codes(onDone.mock.calls[0][0])).toEqual(answered);
  });

  it("7. under on_exception a clean tyre closes itself and nothing is asked", async () => {
    const user = userFor();
    const onDone = vi.fn<(p: DraftPosition) => void>();
    render(sheet(sheetCtx({ photoRequirement: "on_exception" }), { onDone }));
    await enter(user, ["9", "9", "9"], "800");
    await advance(PAST_PRESSURE_FINISH_MS);
    expect(onDone).toHaveBeenCalledOnce();
    expect(codes(onDone.mock.calls[0][0])).toEqual([]);
  });

  it("8. under mandatory a clean tyre goes to the step, asked from that moment", async () => {
    const user = userFor();
    reads.mockResolvedValue(onePhoto());
    const onChange = vi.fn<(p: DraftPosition) => void>();
    const onDone = vi.fn<(p: DraftPosition) => void>();
    render(sheet(sheetCtx({ photoRequirement: "mandatory" }), { onChange, onDone }));
    await enter(user, ["9", "9", "9"], "800");
    await advance(PAST_PRESSURE_FINISH_MS);
    expect(onDone).not.toHaveBeenCalled();
    expect(codes(onChange.mock.lastCall?.[0])).toEqual([["FR-INS-039", null]]);
    await user.click(screen.getByRole("button", { name: "Next tyre" }));
    expect(codes(onDone.mock.calls[0][0])).toEqual([["FR-INS-039", "ACKNOWLEDGED"]]);
  });

  it("9. records the ask unanswered when a worn tyre's sheet closes before the pressure", async () => {
    const user = userFor();
    const onChange = vi.fn<(p: DraftPosition) => void>();
    render(sheet(sheetCtx({ photoRequirement: "on_exception" }), { onChange }));
    await enter(user, ["3", "3", "4"], "");
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(codes(onChange.mock.lastCall?.[0])).toEqual([
      ["FR-INS-036", null],
      ["FR-INS-039", null],
    ]);
  });

  it("10. a corrected reading leaves the step, and the ask goes with the warning", async () => {
    const user = userFor();
    const onDone = vi.fn<(p: DraftPosition) => void>();
    render(sheet(sheetCtx({ photoRequirement: "on_exception" }), { onDone }));
    await enter(user, ["3", "5", "5"], "800");
    await user.click(screen.getByRole("button", { name: "Next: photo ›" }));
    await user.click(screen.getByLabelText("Tread reading 1 of 3"));
    expect(screen.getByRole("button", { name: "5" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "5" }));
    await advance(250);
    await user.click(screen.getByRole("button", { name: /done ›/i }));
    expect(codes(onDone.mock.calls[0][0])).toEqual([]);
  });

  it("11. shows a reopened tyre's damage and flag as they were saved", () => {
    const savedEntry: DraftPosition = {
      positionId: "p1",
      vehicleId: "v1",
      tyreId: "t1",
      treads: [9, 9, 9],
      pressureKpa: 800,
      pressureTemperature: "UNKNOWN",
      damageType: "Bulge",
      tyreDiffers: true,
      note: null,
      seconds: 3,
      warnings: [],
    };
    render(sheet(sheetCtx(), { savedEntry }));
    expect(screen.getByRole("button", { name: "Damage: Bulge" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Not the tyre I expected" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("starts the new tyre with nothing of the old one's entry", async () => {
    const user = userFor();
    const onChange = vi.fn<(p: DraftPosition) => void>();
    const savedEntry: DraftPosition = {
      ...acknowledged,
      tyreId: "t0",
      damageType: "Bulge",
      note: "outer wall",
      tyreDiffers: true,
      seconds: 40,
    };
    render(sheet(sheetCtx(), { savedEntry, onChange }));
    await user.click(screen.getByRole("button", { name: "8" }));
    expect(onChange.mock.lastCall?.[0]).toEqual({
      positionId: "p1",
      vehicleId: "v1",
      tyreId: "t1",
      treads: [8, null, null],
      pressureKpa: null,
      pressureTemperature: "UNKNOWN",
      damageType: null,
      note: null,
      tyreDiffers: false,
      seconds: 0,
      warnings: [],
    });
  });

  it("carries no warning or note of the old tyre into damage on the new one", async () => {
    const user = userFor();
    const onChange = vi.fn<(p: DraftPosition) => void>();
    const savedEntry = { ...acknowledged, tyreId: "t0", damageType: "Bulge", note: "outer wall" };
    expect(savedEntry.warnings).not.toEqual([]);
    render(sheet(sheetCtx(), { savedEntry, onChange }));
    await user.click(screen.getByRole("button", { name: "Damage" }));
    await user.click(screen.getByText("Cut"));
    expect(screen.getByRole("textbox", { name: /^Note/ })).toHaveValue("");
    expect(onChange.mock.lastCall?.[0]).toMatchObject({ damageType: "Cut", warnings: [] });
  });

  it("leaves the old tyre's entry as it was when the sheet is only looked at", async () => {
    const user = userFor();
    const onChange = vi.fn<(p: DraftPosition) => void>();
    render(sheet(sheetCtx(), { savedEntry: { ...acknowledged, tyreId: "t0" }, onChange }));
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("brings the sentence into the sheet when it opens and when no photo is left, right above the readings", async () => {
    const brought: (string | null)[] = [];
    const shown = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
      this: Element,
    ) {
      brought.push(this.textContent);
    });
    onTestFinished(() => shown.mockRestore());
    const user = userFor();
    const { unmount } = render(
      sheet(sheetCtx(), { savedEntry: { ...acknowledged, tyreId: "t1" } }),
    );
    await advance(0);
    expect(brought).toEqual([]);
    unmount();

    reads.mockResolvedValue(onePhoto("t0"));
    render(sheet(sheetCtx(), { savedEntry: { ...acknowledged, tyreId: "t0" } }));
    const said = "The tyre here has changed since you read it. Read it again.";
    await waitFor(() =>
      expect(brought).toEqual([
        said,
        "The tyre here has changed since you read it. Remove the old tyre's photos below, then read it again.",
      ]),
    );
    await user.click(screen.getByRole("button", { name: "8" }));
    vi.spyOn(queue, "addPhoto").mockResolvedValue({ ok: true, clientUuid: "ph-2" });
    reads.mockResolvedValue([...onePhoto("t0"), { ...onePhoto("t1")[0], clientUuid: "ph-2" }]);
    const input = document.querySelector('input[type="file"]');
    if (!input) throw new Error("no camera input");
    fireEvent.change(input, { target: { files: [new File(["x"], "a.jpg")] } });
    await screen.findByRole("button", { name: "Remove photo 2" });
    vi.spyOn(queue, "removeHeldPhoto").mockResolvedValue();
    reads.mockResolvedValue(onePhoto("t1"));
    await user.click(screen.getByRole("button", { name: "Remove photo 1" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(said));
    expect(brought).toHaveLength(2);
    reads.mockResolvedValue([]);
    await user.click(screen.getByRole("button", { name: "Remove photo 1" }));
    await waitFor(() => expect(brought).toHaveLength(3));
    expect(screen.getByRole("alert").nextElementSibling).toContainElement(
      screen.getByLabelText("Tread reading 1 of 3"),
    );
  });

  const READ_AGAIN = "The tyre here has changed since you read it. Read it again.";
  const REMOVE_THEN_READ =
    "The tyre here has changed since you read it. Remove the old tyre's photos below, then read it again.";
  const REMOVE = "The tyre here has changed. Remove the old tyre's photos below.";
  it.each([
    ["the old tyre was read, and there is no photo", "t0", "none", READ_AGAIN],
    ["the only photo is of the new tyre", "t0", "t1", READ_AGAIN],
    ["the old tyre was read and photographed", "t0", "t0", REMOVE_THEN_READ],
    ["the new tyre is read, and a photo is of the old one", "t1", "t0", REMOVE],
    ["the old tyre was only photographed", null, "t0", REMOVE],
    ["the same tyre was read and photographed", "t1", "t1", null],
    ["the photo was stored before photos named their tyre", "t1", undefined, null],
    ["the photo is of a tyre that nobody had recorded yet", "t1", null, null],
  ])("says what is left of another tyre when %s", async (_, readFor, photoOf, said) => {
    reads.mockResolvedValue(photoOf === "none" ? [] : onePhoto(photoOf));
    const half = { ...acknowledged, treads: [8, null, null], pressureKpa: null, warnings: [] };
    render(
      sheet(sheetCtx(), {
        savedEntry: readFor === null ? undefined : { ...half, tyreId: readFor },
      }),
    );
    if (photoOf !== "none") await screen.findByRole("img");
    await advance(0);
    expect(screen.queryByText(/^The tyre here has changed/)?.textContent ?? null).toBe(said);
    expect(screen.queryByText("Old tyre") !== null).toBe(photoOf === "t0");
  });

  it("still asks for a photo of the new tyre while only the old one's is there", async () => {
    const user = userFor();
    reads.mockResolvedValue(onePhoto("t0"));
    render(sheet(sheetCtx({ photoRequirement: "on_exception" })));
    await screen.findByText("Old tyre");
    await enter(user, ["3", "3", "4"], "800");
    await user.click(screen.getByRole("button", { name: "Next: photo ›" }));
    expect(screen.getByRole("button", { name: "Next tyre, photo later" })).toBeInTheDocument();
  });

  it("12. speaks no forbidden word with the step and the damage panel open", async () => {
    const user = userFor();
    const { container } = render(sheet(sheetCtx({ photoRequirement: "on_exception" })));
    await user.click(screen.getByRole("button", { name: "Damage" }));
    await enter(user, ["3", "3", "4"], "800");
    await user.click(screen.getByRole("button", { name: "Next: photo ›" }));
    expectNothingForbiddenSpoken(container, /photo of this tyre/);
  });

  it.each(["optional", "mandatory"])(
    "14. under %s a Photo tapped inside the pressure hold keeps the sheet as it was",
    async (photoRequirement) => {
      const user = userFor();
      const onDone = vi.fn<(p: DraftPosition) => void>();
      const { container } = render(sheet(sheetCtx({ photoRequirement }), { onDone }));
      await enter(user, ["9", "9", "9"], "800");
      await user.click(screen.getByRole("button", { name: "Photo" }));
      await advance(PAST_PRESSURE_FINISH_MS);
      expect(onDone).not.toHaveBeenCalled();
      expect(screen.queryByText("Photo needed")).toBeNull();
      expect(container.querySelector('input[type="file"]')).not.toBeNull();
    },
  );

  it.each(["optional", "on_exception", "mandatory"])(
    "14b. under %s the strip's Another tapped inside the pressure hold keeps the sheet",
    async (photoRequirement) => {
      const user = userFor();
      reads.mockResolvedValue(onePhoto());
      const onDone = vi.fn<(p: DraftPosition) => void>();
      const { container } = render(sheet(sheetCtx({ photoRequirement }), { onDone }));
      await enter(user, ["9", "9", "9"], "800");
      const strip = container.querySelector<HTMLElement>(".tr-photos");
      if (!strip) throw new Error("no photo strip");
      const another = within(strip).getByRole("button", { name: /another/i });
      const input = strip.querySelector<HTMLInputElement>('input[type="file"]');
      if (!input) throw new Error("no strip camera input");
      await user.click(another);
      await advance(PAST_PRESSURE_FINISH_MS);
      expect(onDone).not.toHaveBeenCalled();
      expect(input.isConnected).toBe(true);
    },
  );

  it("14c. under mandatory a Next: photo inside the pressure hold keeps the ask answered", async () => {
    const user = userFor();
    const onChange = vi.fn<(p: DraftPosition) => void>();
    const onDone = vi.fn<(p: DraftPosition) => void>();
    render(sheet(sheetCtx({ photoRequirement: "mandatory" }), { onChange, onDone }));
    await enter(user, ["9", "9", "9"], "800");
    await user.click(screen.getByRole("button", { name: "Next: photo ›" }));
    await advance(PAST_PRESSURE_FINISH_MS);
    expect(codes(onChange.mock.lastCall?.[0])).toEqual([["FR-INS-039", "ACKNOWLEDGED"]]);
    expect(screen.getByText("Photo needed")).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
  });

  it("15. a photograph still being kept holds the sheet open past the pressure hold", async () => {
    const user = userFor();
    const onDone = vi.fn<(p: DraftPosition) => void>();
    let settle: (r: Awaited<ReturnType<typeof queue.addPhoto>>) => void = () => undefined;
    vi.spyOn(queue, "addPhoto").mockReturnValue(new Promise((resolve) => (settle = resolve)));
    const { container } = render(sheet(sheetCtx(), { onDone }));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("no camera input");
    fireEvent.change(input, { target: { files: [new File(["x"], "a.jpg")] } });
    await enter(user, ["9", "9", "9"], "800");
    await advance(PAST_PRESSURE_FINISH_MS);
    expect(onDone).not.toHaveBeenCalled();
    settle({ ok: false, reason: "undecodable" });
    await advance(0);
    expect(
      screen.getByText("The phone could not read that photo. Take it again."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /done ›/i }));
    expect(onDone).toHaveBeenCalledOnce();
  });

  it("15b. the step's Next tyre and the keypad's Done wait for a photograph being kept", async () => {
    const user = userFor();
    let settle: (r: Awaited<ReturnType<typeof queue.addPhoto>>) => void = () => undefined;
    vi.spyOn(queue, "addPhoto").mockImplementation(
      () => new Promise((resolve) => (settle = resolve)),
    );
    const onDone = vi.fn<(p: DraftPosition) => void>();
    const { container, unmount } = render(
      sheet(sheetCtx({ photoRequirement: "on_exception" }), { onDone }),
    );
    await enter(user, ["3", "3", "4"], "800");
    await user.click(screen.getByRole("button", { name: "Next: photo ›" }));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("no camera input");
    fireEvent.change(input, { target: { files: [new File(["x"], "a.jpg")] } });
    await advance(0);
    const next = screen.getByRole("button", { name: /^Next tyre/ });
    expect(next).toBeDisabled();
    settle({ ok: false, reason: "undecodable" });
    await advance(0);
    expect(
      screen.getByText("The phone could not read that photo. Take it again."),
    ).toBeInTheDocument();
    expect(next).toBeEnabled();
    unmount();

    const { container: plain } = render(sheet(sheetCtx(), { onDone }));
    const camera = plain.querySelector<HTMLInputElement>('input[type="file"]');
    if (!camera) throw new Error("no camera input");
    fireEvent.change(camera, { target: { files: [new File(["x"], "b.jpg")] } });
    await enter(user, ["9", "9", "9"], "800");
    await advance(PAST_PRESSURE_FINISH_MS);
    const done = screen.getByRole("button", { name: /done ›/i });
    expect(done).toBeDisabled();
    settle({ ok: false, reason: "limit" });
    await advance(0);
    expect(done).toBeEnabled();
    await user.click(done);
    expect(onDone).toHaveBeenCalledOnce();
  });

  it("15c. says a photograph is being kept while the ways on wait for it", async () => {
    const user = userFor();
    let settle: (r: Awaited<ReturnType<typeof queue.addPhoto>>) => void = () => undefined;
    vi.spyOn(queue, "addPhoto").mockImplementation(
      () => new Promise((resolve) => (settle = resolve)),
    );
    const { container } = render(sheet(sheetCtx({ photoRequirement: "mandatory" })));
    const line = screen.getByRole("status");
    expect(line).toBeEmptyDOMElement();
    await enter(user, ["9", "9", "9"], "800");
    await advance(PAST_PRESSURE_FINISH_MS);
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("no camera input");
    fireEvent.change(input, { target: { files: [new File(["x"], "a.jpg")] } });
    await advance(0);
    expect(line).toHaveTextContent("Keeping the photo…");
    const next = screen.getByRole("button", { name: /^Next tyre/ });
    expect(next).toBeDisabled();
    expect(next).toHaveTextContent(/^Next tyre$/);
    settle({ ok: false, reason: "undecodable" });
    await advance(0);
    expect(line).toHaveTextContent("The phone could not read that photo. Take it again.");
    expect(next).toHaveTextContent("Next tyre, photo later");
  });

  it("15d. the spare sheet's No spare waits for a photograph being kept", async () => {
    const user = userFor();
    let settle: (r: Awaited<ReturnType<typeof queue.addPhoto>>) => void = () => undefined;
    vi.spyOn(queue, "addPhoto").mockImplementation(
      () => new Promise((resolve) => (settle = resolve)),
    );
    const onAbsent = vi.fn();
    const c = sheetCtx();
    const spare = { ...fitted, id: "s1", isSpare: true, axleClass: "SPARE", axleNumber: null };
    const { container } = render(
      <PositionSheet
        rig={{ position: spare, key: cellKey(c.vehicleId, "s1"), unit: c, rigNumber: null }}
        ctx={c}
        onChange={vi.fn()}
        onDone={vi.fn()}
        onClose={vi.fn()}
        onAbsent={onAbsent}
        inspection="insp-1"
        onEnded={vi.fn()}
      />,
    );
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("no camera input");
    fireEvent.change(input, { target: { files: [new File(["x"], "a.jpg")] } });
    await advance(0);
    const noSpare = screen.getByRole("button", { name: /no spare on this unit/i });
    expect(noSpare).toBeDisabled();
    settle({ ok: false, reason: "undecodable" });
    await advance(0);
    expect(noSpare).toBeEnabled();
    await user.click(noSpare);
    expect(onAbsent).toHaveBeenCalledWith(spare, true);
  });

  it("13. closing the step a clean tyre reached by itself answers the ask", async () => {
    const user = userFor();
    const onChange = vi.fn<(p: DraftPosition) => void>();
    const onClose = vi.fn();
    render(sheet(sheetCtx({ photoRequirement: "mandatory" }), { onChange, onClose }));
    await enter(user, ["9", "9", "9"], "800");
    await advance(PAST_PRESSURE_FINISH_MS);
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(codes(onChange.mock.lastCall?.[0])).toEqual([["FR-INS-039", "ACKNOWLEDGED"]]);
    expect(onClose).toHaveBeenCalledOnce();
  });
});
