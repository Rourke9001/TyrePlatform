import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Trip } from "@web/api/trips";
import {
  exceptionRow,
  inspectionDetail,
  inspectionReading,
  openFitment,
  renderWithActor,
  respond,
  unit,
  unitInspection,
  unitPosition,
} from "@web/test/fixtures";
import {
  held,
  noContent,
  officeClient,
  ok,
  refuse,
  server,
} from "../testServer";
import { TruckPage } from "./TruckPage";

const TRUCK = "GET /api/vehicles/u1";
const TRIP = "GET /api/vehicles/u1/trip";
const INSPECTIONS = "GET /api/vehicles/u1/inspections";
const PROBLEMS = "GET /api/exceptions?vehicle=u1";
const TAKE_OFF = "POST /api/fitments/f1/remove";
const END_TRIP = "POST /api/trips/trip1/end";

const fitted = unit({
  positions: [unitPosition({ id: "p1", fitment: openFitment() })],
});
const empty = unit({ positions: [unitPosition({ id: "p1" })] });
const trip: Trip = {
  id: "trip1",
  motive: { vehicleId: "u1", fleetNumber: "HORSE-1" },
  driver: { userId: "d1", displayName: "Sipho" },
  startedAt: "2026-12-22T06:00:00Z",
  startedBy: null,
  endedAt: null,
  trailers: [],
};

const yard = (overrides: Parameters<typeof server>[0] = {}) =>
  server({
    [TRUCK]: ok(fitted),
    [TRIP]: ok({ trip: null, pulledBy: null }),
    [INSPECTIONS]: ok({
      inspections: [],
      nextAfter: null,
      latestInspectionId: null,
    }),
    [PROBLEMS]: ok({ scope: "UNIT", judgedAt: "SUBMITTED_AT", exceptions: [] }),
    ...overrides,
  });

function open(capabilities = ["ManageAssets", "ManageAssignments"]) {
  return renderWithActor(
    <StrictMode>
      <TruckPage id="u1" />
    </StrictMode>,
    { capabilities, client: officeClient() },
  );
}

const press = (name: string | RegExp) =>
  userEvent.click(screen.getByRole("button", { name }));

async function fillIn() {
  await userEvent.click(await screen.findByRole("button", { name: /^POS1/ }));
  await userEvent.selectOptions(screen.getByLabelText("Reason"), "Worn out");
  await userEvent.type(screen.getByLabelText("Tread (mm)"), "4.5");
  await userEvent.type(screen.getByLabelText("Odometer"), "125000");
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("TruckPage", () => {
  it("takes a tyre off, says so with the way back, and shows the empty place", async () => {
    const office = yard({ [TAKE_OFF]: noContent });
    open();
    await fillIn();
    office.now(TRUCK, ok(empty));
    await press("Take this tyre off");

    expect(await screen.findByText("No tyre is fitted here.")).toBeVisible();
    expect(
      screen.getAllByText(
        "TY001 is off HORSE-1, position POS1. If that was a mistake, fit it again at the same position.",
      ),
    ).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Take this tyre off" }),
    ).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(office.sent(TAKE_OFF)).toEqual({
      reason: "Worn out",
      treadMm: "4.5",
      odometer: 125000,
    });
  });

  it("two people act on the same tyre, and the second is told it is already off and sees the empty place without another press", async () => {
    const office = yard({
      [TAKE_OFF]: refuse(422, "TY012", "this fitment is already closed"),
    });
    open();
    await fillIn();
    // The other person takes it off. This page has not been told.
    office.now(TRUCK, ok(empty));
    expect(screen.getByText("Tyre TY001")).toBeVisible();
    await press("Take this tyre off");

    expect(await screen.findByText("No tyre is fitted here.")).toBeVisible();
    expect(
      screen.getAllByText("TY001 is already off this truck."),
    ).toHaveLength(1);
    expect(screen.getByRole("button", { name: "POS1, empty" })).toBeVisible();
    expect(office.times(TAKE_OFF)).toBe(1);
  });

  it("a day before the tyre was fitted is a fault at the day, and the tyre is still there", async () => {
    const said =
      "this tyre's last recorded movement is 01 Aug 2026; this one cannot predate it";
    yard({ [TAKE_OFF]: refuse(422, "TY012", said) });
    open();
    await fillIn();
    await userEvent.type(screen.getByLabelText("Occurred on"), "2026-07-01");
    await userEvent.type(
      screen.getByLabelText("Why it is recorded late"),
      "sheet was lost",
    );
    await press("Take this tyre off");

    const day = screen.getByLabelText("Occurred on");
    await waitFor(() =>
      expect(day).toHaveAccessibleDescription(`Leave empty for today. ${said}`),
    );
    expect(day).toHaveFocus();
    expect(screen.getByLabelText("Tread (mm)")).toHaveValue("4.5");
    expect(screen.queryByText(/already off/)).toBeNull();
  });

  it("asks why when the server's day is ahead of this computer's", async () => {
    const office = yard({
      [TAKE_OFF]: refuse(
        422,
        "TY014",
        "a movement recorded for an earlier day records why",
      ),
    });
    open();
    await fillIn();
    expect(screen.queryByLabelText("Why it is recorded late")).toBeNull();
    await press("Take this tyre off");
    const why = await screen.findByLabelText("Why it is recorded late");
    await waitFor(() => expect(why).toHaveFocus());

    await userEvent.type(why, "sheet was lost");
    office.now(TAKE_OFF, noContent);
    office.now(TRUCK, ok(empty));
    await press("Take this tyre off");
    expect(await screen.findByText("No tyre is fitted here.")).toBeVisible();
  });

  it("draws the wheels at once and adds their condition when it lands", async () => {
    const answer = held();
    yard({
      [INSPECTIONS]: answer.reply,
      [PROBLEMS]: ok({
        scope: "UNIT",
        judgedAt: "SUBMITTED_AT",
        exceptions: [
          exceptionRow({
            subjectId: "t1",
            vehicleId: "u1",
            positionCode: "POS1",
          }),
        ],
      }),
      "GET /api/vehicles/u1/inspections/i1": ok(
        inspectionDetail({
          readings: [inspectionReading({ positionId: "p1" })],
        }),
      ),
    });
    open();
    const wheel = await screen.findByRole("button", { name: "POS1, TY001" });
    await userEvent.click(wheel);
    await userEvent.type(screen.getByLabelText("Tread (mm)"), "4.5");

    answer.settle(
      respond(200, {
        inspections: [unitInspection({ inspectionId: "i1" })],
        nextAfter: null,
        latestInspectionId: "i1",
      }),
    );
    expect(
      await screen.findByRole("button", { name: "POS1, TY001, urgent" }),
    ).toBe(wheel);
    expect(screen.getByLabelText("Tread (mm)")).toHaveValue("4.5");
  });

  it("a trip is not ended on one press, and the words stay when it has gone", async () => {
    const office = yard({
      [TRIP]: ok({ trip, pulledBy: null }),
      [END_TRIP]: ok({ ...trip, endedAt: "2026-12-22T09:00:00Z" }),
    });
    open();
    await screen.findByText("Sipho is on this truck.");
    await press("End trip");
    const question = screen.getByRole("dialog", { name: "End Sipho's trip?" });
    expect(office.times(END_TRIP)).toBe(0);

    office.now(TRIP, ok({ trip: null, pulledBy: null }));
    await userEvent.click(
      within(question).getByRole("button", { name: "End the trip" }),
    );
    expect(
      await screen.findByText("No trip is open on this truck."),
    ).toBeVisible();
    expect(
      screen.getAllByText("Sipho's trip on HORSE-1 has ended."),
    ).toHaveLength(1);
    expect(document.activeElement).toHaveTextContent(
      "Sipho's trip on HORSE-1 has ended.",
    );
  });

  it("a trip someone else has ended says so, though the question has gone with it", async () => {
    const said =
      "this trip has already ended; refresh to see who is on the truck now";
    const office = yard({
      [TRIP]: ok({ trip, pulledBy: null }),
      [END_TRIP]: refuse(422, "TY028", said),
    });
    open();
    await screen.findByText("Sipho is on this truck.");
    await press("End trip");
    office.now(TRIP, ok({ trip: null, pulledBy: null }));
    await press("End the trip");
    expect(
      await screen.findByText("No trip is open on this truck."),
    ).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getAllByText(said)).toHaveLength(1);
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(document.activeElement).toHaveTextContent(said);
  });

  it("a reader is shown the truck and no buttons that would refuse them", async () => {
    yard({ [TRIP]: ok({ trip, pulledBy: null }) });
    open([]);
    await screen.findByText("Sipho is on this truck.");
    await press(/^POS1/);
    expect(screen.getByText("Tyre TY001")).toBeVisible();
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });
});
