import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { CaptureStart } from "./CaptureStart";
import { ActorContext } from "../auth/actorContext";
import { captureContext, signedInAs } from "../test/fixtures";
import { expectNothingForbiddenSpoken } from "../test/spoken";
import type { CaptureContext } from "./captureContext";

const motive: CaptureContext = {
  vehicleId: "v1",
  fleetNumber: "BAC039SP",
  registration: "BAC039SP",
  unitKind: "HORSE",
  lastOdometerKm: 412180,
  lastOdometerAt: "2026-08-19T06:00:00Z",
  lastOdometerAgeDays: 8,
  odometerBaseKm: 412180,
  odometerBaseAgeDays: 8,
  odometerCeilingKm: 424980,
  odometerProjectedKm: 416180,
  combination: null,
  positions: [],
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

type Init = Parameters<typeof CaptureStart>[0]["onStart"];

function start(
  onStart: Init,
  over: Partial<CaptureContext> = {},
  untickedTaskUnit: string | null = null,
) {
  return (
    <CaptureStart
      motive={{ ...motive, ...over }}
      storageBlocked={false}
      readingAgain={false}
      untickedTaskUnit={untickedTaskUnit}
      attachedIds={["v1"]}
      onToggleAttached={vi.fn()}
      onStart={onStart}
    />
  );
}

const renderStart = (...args: Parameters<typeof start>) => render(start(...args));

const setup = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

const type = async (digits: string) => {
  const user = setup();
  for (const d of digits) {
    await user.click(screen.getByRole("button", { name: d }));
  }
  return user;
};

describe("CaptureStart's odometer", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date("2026-08-27T06:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("offers a projection from the last reading rather than the reading itself", () => {
    const { container } = renderStart(vi.fn());
    expect(screen.getByText(/416,180/, { selector: "p" })).toBeInTheDocument();
    expect(screen.getByText(/412,180 km/)).toBeInTheDocument();
    expectNothingForbiddenSpoken(container, /start inspection/);
  });

  it("flags an implausible reading without a forbidden word", async () => {
    const { container } = renderStart(vi.fn());
    await type("999999");

    expect(screen.getByText(/a day since the 412,180 km reading 8 days ago/)).toBeInTheDocument();
    expectNothingForbiddenSpoken(container, /check the digits/);
  });

  it("asks for a new tick after a Delete that keeps the warning up", async () => {
    renderStart(vi.fn());
    const user = await type("5121801");
    await user.click(screen.getByRole("checkbox", { name: /tick to confirm/i }));
    expect(screen.getByRole("button", { name: /start inspection/i })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "Delete" }));

    expect(screen.getByRole("checkbox", { name: /tick to confirm/i })).not.toBeChecked();
    expect(screen.getByRole("button", { name: /start inspection/i })).toBeDisabled();
  });

  it("asks for a new tick after a digit that keeps the warning up", async () => {
    renderStart(vi.fn());
    const user = await type("512180");
    await user.click(screen.getByRole("checkbox", { name: /tick to confirm/i }));

    await type("0");

    expect(screen.getByRole("checkbox", { name: /tick to confirm/i })).not.toBeChecked();
    expect(screen.getByRole("button", { name: /start inspection/i })).toBeDisabled();
  });

  it("keeps the tick on a digit past the seventh", async () => {
    renderStart(vi.fn());
    const user = await type("5121801");
    await user.click(screen.getByRole("checkbox", { name: /tick to confirm/i }));

    await type("9");

    expect(screen.getByRole("checkbox", { name: /tick to confirm/i })).toBeChecked();
  });

  it("records nothing when the driver never confirms the projection", async () => {
    const onStart = vi.fn<Init>();
    renderStart(onStart);
    const user = setup();

    await user.click(screen.getByRole("button", { name: /start inspection/i }));

    expect(onStart).toHaveBeenCalledOnce();
    expect(onStart.mock.calls[0][0].odometerKm).toBeNull();
  });

  it("records the projection once the driver confirms it", async () => {
    const onStart = vi.fn<Init>();
    renderStart(onStart);
    const user = setup();

    await user.click(screen.getByRole("button", { name: /confirm 416,180 km/i }));
    await user.click(screen.getByRole("button", { name: /start inspection/i }));

    expect(onStart.mock.calls[0][0].odometerKm).toBe(416180);
  });

  it("asks again when a new read changes the projection the driver confirmed", async () => {
    const onStart = vi.fn<Init>();
    const { rerender } = renderStart(onStart);
    const user = setup();
    await user.click(screen.getByRole("button", { name: /confirm 416,180 km/i }));

    rerender(start(onStart, { odometerProjectedKm: 417000 }));

    expect(screen.getByRole("button", { name: /confirm 417,000 km/i })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /start inspection/i }));
    expect(onStart.mock.calls[0][0].odometerKm).toBeNull();
  });

  it("asks for a new tick when a new read changes the warning", async () => {
    const { rerender } = renderStart(vi.fn());
    const user = await type("512180");
    await user.click(screen.getByRole("checkbox", { name: /tick to confirm/i }));

    rerender(start(vi.fn(), { odometerBaseKm: 420000, odometerBaseAgeDays: 1 }));

    expect(screen.getByRole("checkbox", { name: /tick to confirm/i })).not.toBeChecked();
    expect(screen.getByRole("button", { name: /start inspection/i })).toBeDisabled();
  });

  it("lets the inspection start with the odometer left alone", () => {
    renderStart(vi.fn());
    expect(screen.getByRole("button", { name: /start inspection/i })).toBeEnabled();
  });

  it("records the digits the driver entered instead of the projection", async () => {
    const onStart = vi.fn<Init>();
    renderStart(onStart);
    const user = await type("413500");

    await user.click(screen.getByRole("button", { name: /start inspection/i }));

    expect(onStart.mock.calls[0][0].odometerKm).toBe(413500);
  });

  it("drops one digit on delete and keeps the rest", async () => {
    const onStart = vi.fn<Init>();
    renderStart(onStart);
    const user = await type("413509");

    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.getByText("41,350", { selector: "p" })).toBeInTheDocument();

    await type("7");
    await user.click(screen.getByRole("button", { name: /start inspection/i }));
    expect(onStart.mock.calls[0][0].odometerKm).toBe(413507);
  });

  it("asks for no plausibility tick on a confirmed projection under the served ceiling", async () => {
    vi.setSystemTime(new Date("2026-08-24T20:00:00Z"));
    renderStart(vi.fn(), {
      lastOdometerAt: "2026-08-23",
      lastOdometerAgeDays: 1,
      odometerBaseAgeDays: 1,
      odometerProjectedKm: 413080,
      odometerCeilingKm: 413780,
    });
    const user = setup();

    await user.click(screen.getByRole("button", { name: /confirm 413,080 km/i }));

    expect(screen.queryByText(/a day since/)).toBeNull();
  });

  it.each([
    ["the server projects nothing", null],
    ["an older API sends no projection", undefined],
  ])("starts empty when %s", (_, odometerProjectedKm) => {
    renderStart(vi.fn(), { odometerProjectedKm });
    expect(screen.getByText(/000,000/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /confirm/i })).toBeNull();
  });

  it("says the count starts from inspections when none has read the odometer", () => {
    renderStart(vi.fn(), {
      lastOdometerKm: null,
      lastOdometerAt: null,
      lastOdometerAgeDays: null,
      odometerProjectedKm: null,
    });
    expect(
      screen.getByText("No odometer reading from an inspection yet. This one starts the count."),
    ).toBeInTheDocument();
  });

  it("groups a four-digit day count beside the last reading", () => {
    renderStart(vi.fn(), { lastOdometerAgeDays: 1000 });
    expect(screen.getByText("Last reading 412,180 km, 1,000 days ago")).toBeInTheDocument();
  });

  it("says 1 day, not 1 days", () => {
    renderStart(vi.fn(), { lastOdometerAgeDays: 1 });
    expect(screen.getByText("Last reading 412,180 km, 1 day ago")).toBeInTheDocument();
  });

  it("says the served day count whatever the browser clock", () => {
    vi.setSystemTime(new Date("2026-08-27T13:00:00Z"));
    renderStart(vi.fn(), { lastOdometerAt: "2026-08-25T00:00:00Z", lastOdometerAgeDays: 2 });
    expect(screen.getByText("Last reading 412,180 km, 2 days ago")).toBeInTheDocument();
  });

  it("leaves the age off when the server sends no count", () => {
    renderStart(vi.fn(), { lastOdometerAgeDays: undefined });
    expect(screen.getByText("Last reading 412,180 km")).toBeInTheDocument();
  });

  it("explains the projection in straight-quoted words", () => {
    renderStart(vi.fn());
    expect(
      screen.getByText(
        "Worked out from that reading and this unit's usual daily distance. Check it against the dash. Confirm it, type the real number, or skip it.",
      ),
    ).toBeInTheDocument();
  });

  it("still refuses a reading below the last recorded one", async () => {
    const { container } = renderStart(vi.fn());
    await type("400000");

    expect(screen.getByRole("alert")).toHaveTextContent(/lower than the last recorded/i);
    expect(screen.getByRole("button", { name: /start inspection/i })).toBeDisabled();
    expectNothingForbiddenSpoken(container, /lower than the last recorded/);
  });

  it.each([
    [1, "1 position on this unit"],
    [2, "2 positions on this unit"],
  ])("counts %i on the unit in words", (n, words) => {
    const { positions } = captureContext();
    renderStart(vi.fn(), {
      positions: Array.from({ length: n }, (_, i) => ({ ...positions[0], id: `p${i}` })),
    });
    expect(screen.getByText(words)).toBeInTheDocument();
  });

  it("asks a trailer for nothing", () => {
    renderStart(vi.fn(), { unitKind: "TRAILER" });
    expect(screen.queryByText(/000,000/)).toBeNull();
    expect(screen.queryByText(/416,180/)).toBeNull();
    expect(screen.getByRole("button", { name: /start inspection/i })).toBeEnabled();
  });
});

describe("CaptureStart's rig", () => {
  it("names each coupled unit's box by its fleet number and descriptor", () => {
    const { container } = renderStart(vi.fn(), {
      combination: {
        id: "c1",
        members: [
          { vehicleId: "v1", fleetNumber: "BAC039SP", sequence: 1, descriptor: "Horse" },
          { vehicleId: "v2", fleetNumber: "BAC711TR", sequence: 2, descriptor: "Link 1" },
        ],
      },
    });
    const rig = screen.getByRole("group", { name: "Your rig" });
    const motive = within(rig).getByRole("checkbox", { name: /BAC039SP.*Horse/ });
    expect(motive).toBeChecked();
    expect(motive).toBeDisabled();
    expect(within(rig).getByRole("checkbox", { name: /BAC711TR.*Link 1/ })).not.toBeChecked();
    expectNothingForbiddenSpoken(container, /coupled up/);
  });
});

describe("CaptureStart's odometer unit", () => {
  it("shows the tenant's distance unit beside the field", () => {
    render(
      <ActorContext.Provider value={signedInAs({ distanceUnit: "XKM" })}>
        <CaptureStart
          motive={motive}
          storageBlocked={false}
          readingAgain={false}
          untickedTaskUnit={null}
          attachedIds={["v1"]}
          onToggleAttached={vi.fn()}
          onStart={vi.fn()}
        />
      </ActorContext.Provider>,
    );
    expect(screen.getAllByText(/XKM/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/\bkm\b/)).not.toBeInTheDocument();
  });
});

describe("a blocked Start", () => {
  it("offers no button and ignores the keypad's go key", async () => {
    const onStart = vi.fn();
    renderStart(onStart, { lastOdometerKm: null, odometerProjectedKm: null }, "BAC711TR");

    expect(
      screen.getByText(
        "This inspection is for BAC711TR. Tick it to inspect it, or tell your fleet office it is not attached.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /start inspection/i })).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: "Done ›" }));
    expect(onStart).not.toHaveBeenCalled();
  });
});
