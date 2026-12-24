import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";

import type { CaptureContext, CapturePosition } from "./captureContext";
import type { DraftPosition } from "./draft";
import { cellKey } from "./draft";
import type { RigPosition } from "./rig";
import { expectNothingForbiddenSpoken } from "../test/spoken";
import { PositionSheet } from "./PositionSheet";
import { ActorContext } from "../auth/actorContext";
import { heldPhoto, me, stubObjectUrls } from "../test/fixtures";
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
  averageDailyKm: null,
  positions: [position],
  combination: null,
  config: {
    treadReadingCount: 3,
    treadGranularityMm: 1.0,
    widthSpreadWarnMm: 4,
    odometerMaxDailyKm: 1600,
    wearRateAlertMultiple: 3,
    removalThresholdMm: 4,
    captureSpares: true,
  },
  cohortWearRateMmPerMonth: {},
};

const rig: RigPosition = {
  position,
  key: cellKey(ctx.vehicleId, position.id),
  context: ctx,
  displayNumber: 1,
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
  damageFlag: false,
  damageType: null,
  tyreDiffers: false,
  note: null,
  seconds: 6,
  warnings: [{ code: "FR-INS-036", enteredValue: "3", response: "ACKNOWLEDGED" }],
};

// Fake timers, advanced inside act(): this fires PositionSheet's own
// setTimeout directly, outside any testing-library API. An unwrapped
// advance leaves the DOM stale and would click Next regardless of whether
// the timer fired.
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function enter(user: UserEvent, treads: string[], pressure: string) {
  for (let i = 0; i < treads.length; i++) {
    await user.click(screen.getByRole("button", { name: treads[i] }));
    await advance(250);
    // A settling digit (0 or 4-9 empty) auto-advances on the timer; a
    // non-settling one (1-3) needs the Next click. aria-current says which
    // case ran.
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

    // No input element anywhere: the OS keyboard costs a driver seconds per
    // field and covers half the screen (web/CLAUDE.md).
    expect(document.querySelector("input")).toBeNull();

    await user.click(screen.getByRole("button", { name: "1" }));
    await user.click(screen.getByRole("button", { name: "3" }));
    expect(within(screen.getByLabelText(/Tread reading 1 of 3/)).getByText("13")).toBeVisible();
  });

  // U145: no decimal key. A 0.5 mm tenant gets the half key in Delete's
  // slot, and it adds the half to the whole millimetres typed. The value is
  // matched on its own, apart from the cell's number and unit.
  it("at 0.5 mm, 1 3 then half reads 13.5", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const halves: CaptureContext = { ...ctx, config: { ...ctx.config, treadGranularityMm: 0.5 } };
    render(<PositionSheet {...props({})} rig={{ ...rig, context: halves }} ctx={halves} />);
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "1" }));
    await user.click(screen.getByRole("button", { name: "3" }));
    await user.click(screen.getByRole("button", { name: "½" }));

    expect(within(screen.getByLabelText("Tread reading 1 of 3")).getByText("13.5")).toBeVisible();
  });

  // U160: 13 settles, so the keypad moves on after the hold, and a half
  // pressed straight after lands on the cell it left with no tap back. The
  // clock advance after the half is what tells one advance from two.
  it("at 0.5 mm, a half straight after the keypad moves on lands on the cell it left", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const halves: CaptureContext = { ...ctx, config: { ...ctx.config, treadGranularityMm: 0.5 } };
    render(<PositionSheet {...props({})} rig={{ ...rig, context: halves }} ctx={halves} />);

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

  // U160: a half inside the hold re-settles the same cell and re-arms its
  // one advance, so the driver still moves on exactly once.
  it("at 0.5 mm, a half inside the hold gives 13.5 and one advance", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const halves: CaptureContext = { ...ctx, config: { ...ctx.config, treadGranularityMm: 0.5 } };
    render(<PositionSheet {...props({})} rig={{ ...rig, context: halves }} ctx={halves} />);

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

  // U160: the reach-back holds when the keypad moves on onto a cell that
  // already holds a reading, since the driver has not touched that cell yet.
  it("at 0.5 mm, a half after the advance reaches back over a filled cell", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const halves: CaptureContext = { ...ctx, config: { ...ctx.config, treadGranularityMm: 0.5 } };
    render(
      <PositionSheet
        {...props({})}
        rig={{ ...rig, context: halves }}
        ctx={halves}
        initial={{ ...acknowledged, treads: [12, 12, 12], warnings: [] }}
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

  // U160: a gloved double tap on the half key stays on the cell left, so the
  // untouched reading keeps its value and the sheet does not move on again.
  it("at 0.5 mm, a double half after the advance stays on the cell it left", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const halves: CaptureContext = { ...ctx, config: { ...ctx.config, treadGranularityMm: 0.5 } };
    render(
      <PositionSheet
        {...props({})}
        rig={{ ...rig, context: halves }}
        ctx={halves}
        initial={{ ...acknowledged, treads: [12, 12, 12], warnings: [] }}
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

  // A tap on the filled cell first makes the half that cell's.
  it("at 0.5 mm, a half after a tap on a filled cell adds it there", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const halves: CaptureContext = { ...ctx, config: { ...ctx.config, treadGranularityMm: 0.5 } };
    render(
      <PositionSheet
        {...props({})}
        rig={{ ...rig, context: halves }}
        ctx={halves}
        initial={{ ...acknowledged, treads: [12, 12, 12], warnings: [] }}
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

  // FR-OFF-005: the half a reach-back adds is written to the draft like any
  // keystroke, or a restart would lose it.
  it("at 0.5 mm, saves the half a reach-back adds", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onChange = vi.fn<(p: DraftPosition) => void>();
    const halves: CaptureContext = { ...ctx, config: { ...ctx.config, treadGranularityMm: 0.5 } };
    render(
      <PositionSheet {...props({ onChange })} rig={{ ...rig, context: halves }} ctx={halves} />,
    );

    await user.click(screen.getByRole("button", { name: "1" }));
    await user.click(screen.getByRole("button", { name: "3" }));
    await advance(250);
    await user.click(screen.getByRole("button", { name: "½" }));

    expect(onChange.mock.lastCall?.[0].treads).toEqual([13.5, null, null]);
  });

  // FR-INS-030: a half at the 35mm ceiling changes nothing, and the hold
  // 35 armed still moves the keypad on exactly once.
  it("at 0.5 mm, a half at 35 inside the hold leaves 35 and advances once", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const halves: CaptureContext = { ...ctx, config: { ...ctx.config, treadGranularityMm: 0.5 } };
    render(<PositionSheet {...props({})} rig={{ ...rig, context: halves }} ctx={halves} />);

    await user.click(screen.getByRole("button", { name: "3" }));
    await user.click(screen.getByRole("button", { name: "5" }));
    await user.click(screen.getByRole("button", { name: "½" }));
    await advance(250);
    await advance(250);

    expect(within(screen.getByLabelText("Tread reading 1 of 3")).getByText("35")).toBeVisible();
    expect(screen.getByLabelText("Tread reading 2 of 3")).toHaveAttribute("aria-current", "true");
    expect(screen.getByLabelText("Tread reading 3 of 3")).not.toHaveAttribute("aria-current");
  });

  // U160: 3mm never settles, so the driver moves on with the go key, and a
  // half straight after still reaches back without skipping a cell.
  it("at 0.5 mm, a half after the go key reaches back and nothing skips", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const halves: CaptureContext = { ...ctx, config: { ...ctx.config, treadGranularityMm: 0.5 } };
    render(<PositionSheet {...props({})} rig={{ ...rig, context: halves }} ctx={halves} />);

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

  // FR-INS-029a: the tread fields never carry the words inner, outer or
  // centre. The prototype's Outer/Centre/Inner labels are not carried over
  // (decision D-A). Swept with test/spoken.ts, which checks CR-010's
  // compliance words across the whole sheet.
  it("never speaks a forbidden word on an untouched sheet", () => {
    const { container } = render(<PositionSheet {...props({})} />);
    expectNothingForbiddenSpoken(container, /tread reading 1 of 3/);
  });

  // FR-INS-036, and CR-010 / OR-LEG-001: the tenant's configured policy, never
  // described as a legal limit.
  it("warns below the threshold without calling it a legal limit", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { container } = render(<PositionSheet {...props({})} />);
    await enter(user, ["3", "3", "4"], "800");

    expect(screen.getByRole("alert")).toHaveTextContent(/replacement point/i);
    expectNothingForbiddenSpoken(container, /replacement point/);
  });

  // FR-INS-040: the acknowledgement is recorded, so the driver has to see it
  // before the position closes. This is the one place the flow deliberately
  // does not auto-advance.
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

  // The hold must be CONDITIONAL, not unconditional: NFR-USE-001 makes an
  // unnecessary Done tap on 27 positions costly. Either assertion alone is
  // satisfied by holding always or never.
  it("finishes a position with nothing to flag without a further tap", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onDone = vi.fn<(p: DraftPosition) => void>();
    render(<PositionSheet {...props({ onDone })} />);
    await enter(user, ["9", "9", "9"], "800");

    // enter() ends 250ms after the last pressure digit, inside the beat that
    // lets a fourth digit or a correction land, so this is the hold being
    // real, not the sheet having no opinion.
    expect(onDone).not.toHaveBeenCalled();
    await advance(300);

    expect(onDone).toHaveBeenCalledOnce();
    expect(onDone.mock.calls[0][0].pressureKpa).toBe(800);
    expect(onDone.mock.calls[0][0].warnings).toEqual([]);
  });

  // The hold may only act on the entry it was armed against. A
  // driver correcting a mis-read gauge inside the beat is entitled to an open
  // sheet and an incomplete position.
  it("does not finish a position whose pressure moved inside the hold", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onDone = vi.fn<(p: DraftPosition) => void>();
    render(<PositionSheet {...props({ onDone })} />);
    await enter(user, ["9", "9", "9"], "800");
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await advance(600);

    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Pressure")).toHaveTextContent("–");
  });

  // NFR-OBS-007: measured, not assumed, feeding NFR-USE-001's median, so a
  // hardcoded or sign-only-checked value must fail here. enter()'s settle
  // ticks are exactly 1000ms of fake clock.
  it("records how long the position took", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onDone = vi.fn<(p: DraftPosition) => void>();
    render(<PositionSheet {...props({ onDone })} />);
    await enter(user, ["9", "9", "9"], "800");
    await user.click(screen.getByRole("button", { name: /done ›/i }));

    expect(onDone.mock.calls[0][0].seconds).toBe(1);
  });

  // NFR-PRO-003: reopening a position must not credit time not spent
  // re-entering. Pins the carried.current + elapsed term alone against a
  // fresh-mount (0) baseline.
  it("adds elapsed time to what was already carried on a reopened position", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onDone = vi.fn<(p: DraftPosition) => void>();
    render(
      <PositionSheet
        {...props({ onDone })}
        initial={{
          positionId: "p1",
          vehicleId: "v1",
          tyreId: null,
          treads: [13, 13, 14],
          pressureKpa: 800,
          pressureTemperature: "UNKNOWN",
          damageFlag: false,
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

  // entry.ts's settle rule pinned at both edges of the 35mm ceiling
  // directly against aria-current, with no Next press as a fallback if
  // auto-advance itself is broken.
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

  // FR-INS-040 asks what the driver DID; closing is not acknowledging.
  // Without this write the warning never reaches the draft, and the audit
  // record loses the one fact it exists to hold (000022_inspection_warning).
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

  // The state at exit, not every warning typed through on the way. A reading
  // the driver corrected before leaving must not leave an unanswered record
  // behind. That would put a warning on the review screen for a value that no
  // longer exists.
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

  // The guard on the exit write: a driver who reopens a finished position to
  // look at it and closes again must not have their recorded ACKNOWLEDGED
  // downgraded to an unanswered one.
  it("leaves a finished position's recorded response alone when it is only reopened", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onChange = vi.fn<(p: DraftPosition) => void>();
    const onClose = vi.fn();
    render(<PositionSheet {...props({ onChange, onClose })} initial={acknowledged} />);

    await user.click(screen.getByRole("button", { name: "Close" }));

    expect(onChange).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  // The same guard against the tap that actually happens. Reading a value off
  // a field on a phone means tapping it, and a focus tap builds a fresh entry
  // state holding identical readings, so identity alone cannot tell looking
  // from editing. Both exits are covered here because both write: the
  // incremental save fires on the tap, and close() fires on the way out.
  it("keeps the recorded response when a driver taps a field and changes nothing", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onChange = vi.fn<(p: DraftPosition) => void>();
    render(<PositionSheet {...props({ onChange })} initial={acknowledged} />);

    await user.click(screen.getByLabelText("Tread reading 1 of 3"));
    await advance(250);
    await user.click(screen.getByRole("button", { name: "Close" }));

    for (const call of onChange.mock.calls) {
      expect(call[0].warnings).toEqual([
        { code: "FR-INS-036", enteredValue: "3", response: "ACKNOWLEDGED" },
      ]);
    }
  });

  // And the other half of the same rule: a visit that moves a reading answers
  // for the entry it leaves behind. The code and the entered value here are
  // the ones the previous visit acknowledged, so only the changed reading
  // separates this from the case above.
  it("records an unanswered warning when a reopened position is edited and closed", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onChange = vi.fn<(p: DraftPosition) => void>();
    render(<PositionSheet {...props({ onChange })} initial={acknowledged} />);

    // 4, not a deeper reading: this position's governing value has to stay
    // the 3 the previous visit acknowledged, and the change has to stay
    // inside BR-ANL-007's spread, so the recorded list differs from the
    // previous visit's in the response alone.
    await user.click(screen.getByLabelText("Tread reading 1 of 3"));
    await user.click(screen.getByRole("button", { name: "4" }));
    await advance(250);
    await user.click(screen.getByRole("button", { name: "Close" }));

    expect(onChange.mock.lastCall?.[0].treads).toEqual([4, 3, 4]);
    expect(onChange.mock.lastCall?.[0].warnings).toEqual([
      { code: "FR-INS-036", enteredValue: "3", response: null },
    ]);
  });

  // The tread bands are final the moment the last reading is in, and a
  // pressure may never be taken (000023 accepts NULL). Holding the warning
  // back until then hides it on the diagram as well as here.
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

  // Clock frozen at the sheet's own openedAt, like CaptureFlow/CaptureStart/
  // CaptureReview: FR-INS-035's rate has elapsed time as its denominator,
  // and a render-time clock would drift from the diagram's.
  it("bands against the clock the sheet opened with, not the clock at entry", async () => {
    vi.setSystemTime(new Date("2026-08-27T06:00:00Z"));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onDone = vi.fn<(p: DraftPosition) => void>();
    // 5mm in 30 days is 5.07mm/month (over the 2.4 trigger); the same 5mm
    // at 90 days is 1.69 (under it), so a clock read at entry vs at open
    // answers opposite questions.
    const wearing = {
      ...position,
      previousGoverningMm: 14,
      previousReadingAt: "2026-07-28T06:00:00Z",
    };
    const wearingCtx: CaptureContext = {
      ...ctx,
      positions: [wearing],
      cohortWearRateMmPerMonth: { "STEER:FIXED": 0.8 },
    };
    render(
      <PositionSheet
        {...props({ onDone })}
        rig={{ ...rig, position: wearing, context: wearingCtx }}
        ctx={wearingCtx}
      />,
    );

    vi.setSystemTime(new Date("2026-10-26T06:00:00Z"));
    await enter(user, ["9", "9", "9"], "800");
    await advance(600);

    expect(screen.getByRole("alert")).toHaveTextContent(/wearing far faster/i);
    // And the hold held, so the response FR-INS-040 asks for is still to come.
    expect(onDone).not.toHaveBeenCalled();
  });

  // A spare has no walk-around number to be named by, and every configuration
  // in the register carries a spare count, so a rig opens one spare sheet per
  // unit, and only the unit's own identity tells them apart (BR-VEH-003).
  it("names a spare's sheet for the unit that owns it", () => {
    const spare = { ...position, isSpare: true };
    render(<PositionSheet {...props({})} rig={{ ...rig, position: spare, displayNumber: null }} />);
    expect(screen.getByRole("region", { name: "Spare, BAC039SP" })).toBeInTheDocument();
  });

  // FR-INS-060, FR-VEH-034 (U156): the header names the per-unit place the
  // tile has no room for, from the wire's axle and side alone. A spare has
  // neither, so its header is the unit and the class.
  it("names the unit, the axle and the side in the header", () => {
    const { rerender } = render(
      <PositionSheet {...props({})} rig={{ ...rig, position: { ...position, side: "RIGHT" } }} />,
    );
    expect(screen.getByText("BAC039SP · steer · axle 1, right")).toBeInTheDocument();

    const spare = { ...position, isSpare: true, axleClass: "SPARE", axleNumber: null, side: null };
    rerender(
      <PositionSheet {...props({})} rig={{ ...rig, position: spare, displayNumber: null }} />,
    );
    expect(screen.getByText("BAC039SP · spare")).toBeInTheDocument();
  });

  // TYRE-458: the header says which of a dual's two tyres this is, from the
  // wire's slot. The tread fields keep their numbers (FR-INS-029a, CHG-010).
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

  // FR-OFF-006: reopening a captured position shows what was entered.
  // Without this the draft survives a restart and the screen does not,
  // which from the driver's side is the same as having lost it.
  it("shows the saved readings when a position is reopened", () => {
    render(
      <PositionSheet
        {...props({})}
        initial={{
          positionId: "p1",
          vehicleId: "v1",
          tyreId: null,
          treads: [13, 13, 14],
          pressureKpa: 800,
          pressureTemperature: "UNKNOWN",
          damageFlag: false,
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

  // FR-OFF-005 verbatim: EVERY entry, incrementally, not on completion.
  // The flat-battery case happens mid-position, which is exactly the state
  // a per-position save does not cover.
  it("persists on the first digit, not on completion", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onChange = vi.fn<(p: DraftPosition) => void>();
    render(<PositionSheet {...props({ onChange })} />);

    await user.click(screen.getByRole("button", { name: "1" }));

    expect(onChange).toHaveBeenCalled();
    expect(onChange.mock.calls[0][0].treads[0]).toBe(1);
  });

  // FR-OFF-005 again: "every entry" means what the driver typed, not the
  // sheet opening. main.tsx renders under StrictMode, which double-invokes
  // this effect for one commit. An invocation-count guard lets the second
  // firing through and reports an untouched position as an edited one.
  it("does not fire onChange for the untouched position on a StrictMode mount", () => {
    const onChange = vi.fn<(p: DraftPosition) => void>();
    render(
      <StrictMode>
        <PositionSheet {...props({ onChange })} />
      </StrictMode>,
    );
    expect(onChange).not.toHaveBeenCalled();
  });

  // TYRE-148/NFR-USE-011: a driver back from a phone call with 2 of 3
  // readings expects the next digit to fill the empty box, not restart
  // tread 1.
  it("reopens a half-entered position on its first empty field", () => {
    render(
      <PositionSheet
        {...props({})}
        initial={{
          positionId: "p1",
          vehicleId: "v1",
          tyreId: null,
          treads: [12, 13, null],
          pressureKpa: null,
          pressureTemperature: "UNKNOWN",
          damageFlag: false,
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

  // Treads done, pressure not: the pressure field is the empty one.
  it("reopens a tread-complete position on the pressure field", () => {
    render(
      <PositionSheet
        {...props({})}
        initial={{
          positionId: "p1",
          vehicleId: "v1",
          tyreId: null,
          treads: [12, 13, 14],
          pressureKpa: null,
          pressureTemperature: "UNKNOWN",
          damageFlag: false,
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

  // A finished position reopened to LOOK at is seeded on field 1: there is
  // nothing empty to resume into, and a digit there is an edit the driver
  // chose (the look-and-leave guard still applies).
  it("reopens a complete position on the first field", () => {
    render(
      <PositionSheet
        {...props({})}
        initial={{
          positionId: "p1",
          vehicleId: "v1",
          tyreId: null,
          treads: [12, 13, 14],
          pressureKpa: 800,
          pressureTemperature: "UNKNOWN",
          damageFlag: false,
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

  // TYRE-155: one tap, on the spare sheet only. A running position never
  // shows it. A running wheel with no tyre is a fitment fact, not this.
  it("offers 'No spare on this unit' on a spare sheet and nowhere else", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onAbsent = vi.fn();
    const spare = { ...position, id: "s1", isSpare: true, axleClass: "SPARE", axleNumber: null };
    const { container } = render(
      <PositionSheet
        {...props({})}
        rig={{ ...rig, position: spare, key: cellKey("v1", "s1"), displayNumber: null }}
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
        rig={{ ...rig, position: spare, key: cellKey("v1", "s1"), displayNumber: null }}
        absent
        onAbsent={onAbsent}
      />,
    );
    await user.click(screen.getByRole("button", { name: /spare is here/i }));
    expect(onAbsent).toHaveBeenCalledWith(spare, false);
    expectNothingForbiddenSpoken(container, /spare is here/i);
  });

  // TYRE-491: the spare toggle is a tap on the sheet, so it clears the
  // needs-a-reading mark, and "Spare is here" leaves the sheet open to show it.
  it("clears the needs-a-reading mark when the driver taps 'Spare is here'", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const spare = { ...position, id: "s1", isSpare: true, axleClass: "SPARE", axleNumber: null };
    render(
      <PositionSheet
        {...props({})}
        rig={{ ...rig, position: spare, key: cellKey("v1", "s1"), displayNumber: null }}
        absent
        onAbsent={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: /next ›/i }));
    // The control: the mark is up before the tap.
    expect(screen.getByLabelText("Tread reading 1 of 3")).toHaveAttribute("data-needs");
    expect(screen.getByText("Tread reading 1 of 3 is empty.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /spare is here/i }));

    expect(document.querySelector("[data-needs]")).toBeNull();
    expect(screen.queryByText(/ is empty\.$/)).toBeNull();
  });

  // TYRE-147: the sheet hides the diagram (capture.css), so the frame the
  // server maps by has to be ON the sheet. A spare has no side and no glyph.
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
    render(<PositionSheet {...props({})} rig={{ ...rig, position: spare, displayNumber: null }} />);
    expect(screen.queryByRole("img")).toBeNull();
  });
});

// FR-CFG-021: the pressure field is captioned with the tenant's unit.
describe("the pressure field's unit", () => {
  it("shows the tenant's pressure unit beside the field", () => {
    render(
      <ActorContext.Provider value={{ actor: me({ pressureUnit: "XKPA" }), settled: true }}>
        <PositionSheet {...props({})} />
      </ActorContext.Provider>,
    );
    expect(screen.getByText("XKPA")).toBeInTheDocument();
  });
});

// U55 with owner ruling B8 (TYRE-342): the pressure cell is also the live
// keypad display, and it groups thousands as the driver types.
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

// TYRE-491, the owner's answer 2: a Next on an empty box stays, marks it and
// says so, and the mark holds until the next key or tap (U178: no timer).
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

  it("Review Focus 1: a second Next stays again, shakes again and is said again", async () => {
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

  it("Review Focus 2: a tap on another box clears the mark, which does not follow focus", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<PositionSheet {...props({})} />);
    await user.click(screen.getByRole("button", { name: "8" }));
    await advance(250);
    await user.click(nextKey());
    // The control: the mark is up before the tap.
    expect(screen.getByLabelText("Tread reading 2 of 3")).toHaveAttribute("data-needs");
    expect(screen.getByText(spoken("Tread reading 2 of 3"))).toBeInTheDocument();

    await user.click(screen.getByLabelText("Tread reading 3 of 3"));

    expect(document.querySelector("[data-needs]")).toBeNull();
    expect(screen.queryByText(/ is empty\.$/)).toBeNull();
  });

  it("Review Focus 3: at 0.5 mm a half after the auto-advance and a stayed Next reaches back (U160)", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const halves: CaptureContext = { ...ctx, config: { ...ctx.config, treadGranularityMm: 0.5 } };
    render(<PositionSheet {...props({})} rig={{ ...rig, context: halves }} ctx={halves} />);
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
    await advance(300);

    expect(onDone).toHaveBeenCalledOnce();
    expect(document.querySelector("[data-needs]")).toBeNull();
  });
});

// TYRE-448 (spec D3, D4): the toggle, Photo and Damage, and the photo step.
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
      initial?: DraftPosition;
      pos?: CapturePosition;
    } = {},
  ) {
    const pos = over.pos ?? fitted;
    return (
      <PositionSheet
        rig={{ position: pos, key: cellKey(c.vehicleId, pos.id), context: c, displayNumber: 1 }}
        ctx={c}
        initial={over.initial}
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
  const onePhoto = () => {
    const row = heldPhoto({ clientUuid: "ph-1" });
    return [{ clientUuid: row.clientUuid, bytes: row.bytes }];
  };

  it("1. closes a clean tyre by itself, at no added tap", async () => {
    const user = userFor();
    const onDone = vi.fn<(p: DraftPosition) => void>();
    render(sheet(sheetCtx(), { onDone }));
    await enter(user, ["9", "9", "9"], "800");
    await advance(300);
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
    expect(onChange.mock.lastCall?.[0]).toMatchObject({ damageType: "Cut", damageFlag: true });
    expect(screen.getByRole("button", { name: "Damage: Cut" })).toBeInTheDocument();
    const calls = onChange.mock.calls.length;
    await user.type(screen.getByRole("textbox", { name: "Note (optional)" }), "deep");
    expect(onChange.mock.calls.length).toBe(calls + 4);
    expect(onChange.mock.lastCall?.[0].note).toBe("deep");
    await user.click(screen.getByRole("radio", { name: "Cut" }));
    expect(onChange.mock.lastCall?.[0]).toMatchObject({
      damageType: null,
      damageFlag: false,
      note: null,
    });
    expect(screen.queryByRole("textbox", { name: "Note (optional)" })).toBeNull();

    await enter(user, ["9", "9", "9"], "800");
    await advance(300);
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
      "v1",
      "p1",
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
    // Shown by the notice and spoken by the sheet's status line (5d).
    expect(screen.getAllByText("Not enough space for photos")).toHaveLength(2);
    expect(
      screen.getByText("Keep reading. The office will ask for this photo later."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "9" }));
    expect(screen.getByLabelText("Tread reading 1 of 3")).toHaveTextContent("9");
  });

  // A live region added with its words is often not read out, so the one
  // that carries a refusal is there, empty, before any photograph is taken.
  it("5c. says a refusal in a status line that was already there", async () => {
    vi.spyOn(queue, "addPhoto").mockResolvedValue({ ok: false, reason: "limit" });
    const { container } = render(sheet(sheetCtx()));
    const line = container.querySelector<HTMLElement>('.cap-tools-status[role="status"]');
    expect(line).not.toBeNull();
    expect(line).toBeEmptyDOMElement();
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("no camera input");
    fireEvent.change(input, { target: { files: [new File(["x"], "a.jpg")] } });
    await advance(0);
    expect(line).toHaveTextContent("This tyre has all the photos it can take.");
  });

  // TYRE-448, FR-OFF-008: on a tyre with no photograph the short-of-space
  // notice mounts with its words, so the sheet's own line, already there,
  // is the one that says it, and nothing says it twice.
  it.each(["optional", "mandatory"])(
    "5d. under %s says short of space in the status line that was already there",
    async (photoRequirement) => {
      const user = userFor();
      vi.spyOn(queue, "addPhoto").mockResolvedValue({ ok: false, reason: "no_room" });
      const { container } = render(sheet(sheetCtx({ photoRequirement })));
      const line = container.querySelector<HTMLElement>('.cap-tools-status[role="status"]');
      if (!line) throw new Error("no status line");
      if (photoRequirement === "mandatory") {
        await enter(user, ["9", "9", "9"], "800");
        await advance(300);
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
    await advance(300);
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
    await advance(300);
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
    const initial: DraftPosition = {
      positionId: "p1",
      vehicleId: "v1",
      tyreId: "t1",
      treads: [9, 9, 9],
      pressureKpa: 800,
      pressureTemperature: "UNKNOWN",
      damageFlag: true,
      damageType: "Bulge",
      tyreDiffers: true,
      note: null,
      seconds: 3,
      warnings: [],
    };
    render(sheet(sheetCtx(), { initial }));
    expect(screen.getByRole("button", { name: "Damage: Bulge" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Not the tyre I expected" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("12. speaks no forbidden word with the step and the damage panel open", async () => {
    const user = userFor();
    const { container } = render(sheet(sheetCtx({ photoRequirement: "on_exception" })));
    await user.click(screen.getByRole("button", { name: "Damage" }));
    await enter(user, ["3", "3", "4"], "800");
    await user.click(screen.getByRole("button", { name: "Next: photo ›" }));
    expectNothingForbiddenSpoken(container, /photo of this tyre/);
  });

  // CR-2: the camera is open over the sheet, so a hold that closes the sheet
  // or swaps in the step would detach the input the photograph comes back to.
  it.each(["optional", "mandatory"])(
    "14. under %s a Photo tapped inside the pressure hold keeps the sheet as it was",
    async (photoRequirement) => {
      const user = userFor();
      const onDone = vi.fn<(p: DraftPosition) => void>();
      const { container } = render(sheet(sheetCtx({ photoRequirement }), { onDone }));
      await enter(user, ["9", "9", "9"], "800");
      await user.click(screen.getByRole("button", { name: "Photo" }));
      await advance(500);
      expect(onDone).not.toHaveBeenCalled();
      expect(screen.queryByText("Photo needed")).toBeNull();
      expect(container.querySelector('input[type="file"]')).not.toBeNull();
    },
  );

  // TYRE-448: the strip's own camera button opens the same camera, so it
  // holds the sheet as the Photo button does.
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
      await advance(500);
      expect(onDone).not.toHaveBeenCalled();
      expect(input.isConnected).toBe(true);
    },
  );

  // TYRE-448, FR-INS-039: "Next: photo" inside the pressure hold answers the
  // ask, and the hold firing after it leaves that answer standing.
  it("14c. under mandatory a Next: photo inside the pressure hold keeps the ask answered", async () => {
    const user = userFor();
    const onChange = vi.fn<(p: DraftPosition) => void>();
    const onDone = vi.fn<(p: DraftPosition) => void>();
    render(sheet(sheetCtx({ photoRequirement: "mandatory" }), { onChange, onDone }));
    await enter(user, ["9", "9", "9"], "800");
    await user.click(screen.getByRole("button", { name: "Next: photo ›" }));
    await advance(500);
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
    await advance(500);
    expect(onDone).not.toHaveBeenCalled();
    settle({ ok: false, reason: "undecodable" });
    await advance(0);
    expect(
      screen.getByText("The phone could not read that photo. Take it again."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /done ›/i }));
    expect(onDone).toHaveBeenCalledOnce();
  });

  // TYRE-448: the ways on to the next tyre wait for a photograph being kept,
  // so what came of it is shown on the sheet it was taken from.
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
    await advance(500);
    const done = screen.getByRole("button", { name: /done ›/i });
    expect(done).toBeDisabled();
    settle({ ok: false, reason: "limit" });
    await advance(0);
    expect(done).toBeEnabled();
    await user.click(done);
    expect(onDone).toHaveBeenCalledOnce();
  });

  // TYRE-448: a button greyed while a photograph is kept says why, in the
  // status line already on the sheet.
  it("15c. says a photograph is being kept while the ways on wait for it", async () => {
    const user = userFor();
    let settle: (r: Awaited<ReturnType<typeof queue.addPhoto>>) => void = () => undefined;
    vi.spyOn(queue, "addPhoto").mockImplementation(
      () => new Promise((resolve) => (settle = resolve)),
    );
    const { container } = render(sheet(sheetCtx({ photoRequirement: "mandatory" })));
    const line = container.querySelector<HTMLElement>('.cap-tools-status[role="status"]');
    if (!line) throw new Error("no status line");
    expect(line).toBeEmptyDOMElement();
    await enter(user, ["9", "9", "9"], "800");
    await advance(300);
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

  // TYRE-448: "No spare on this unit" moves the walk on as Done does, so it
  // waits for a photograph being kept on the spare.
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
        rig={{ position: spare, key: cellKey(c.vehicleId, "s1"), context: c, displayNumber: null }}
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
    await advance(300);
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(codes(onChange.mock.lastCall?.[0])).toEqual([["FR-INS-039", "ACKNOWLEDGED"]]);
    expect(onClose).toHaveBeenCalledOnce();
  });
});
