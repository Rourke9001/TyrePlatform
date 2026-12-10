import { describe, expect, it } from "vitest";

import type { MyTask, MyTrip } from "./driver.data";
import type { HeldDraft } from "../capture/outbox";
import { greeting, homeView, openOnPhone } from "./driver.view";

function task(id: string, vehicleId: string): MyTask {
  return {
    id,
    vehicleId,
    fleetNumber: vehicleId.toUpperCase(),
    dueAt: "2026-10-23T06:00:00Z",
    state: "OPEN",
    overdue: false,
  };
}

const H1 = { vehicleId: "h1", fleetNumber: "H1" };
const T1 = { vehicleId: "t1", fleetNumber: "T1" };
const T2 = { vehicleId: "t2", fleetNumber: "T2" };
const onTrip: MyTrip = { trip: { motive: H1, trailers: [T1, T2] } };
const noTrip: MyTrip = { trip: null };

// FR-DSH-012 as amended. undefined is a read that has not answered, or
// failed: the screen passes data only once its query has succeeded.
describe("the driver's home view", () => {
  it("rows the truck then each trailer, each with what is due on it", () => {
    const view = homeView([task("k2", "t2"), task("k1", "h1")], onTrip);
    expect(view.trip?.map((u) => [u.fleetNumber, u.due.map((t) => t.id)])).toEqual([
      ["H1", ["k1"]],
      ["T1", []],
      ["T2", ["k2"]],
    ]);
    expect(view.nothingDue).toBe(false);
    expect(view.ungrouped).toBeNull();
  });

  it("says nothing is due only for a trip with no task on it", () => {
    expect(homeView([task("k9", "x9")], onTrip).nothingDue).toBe(true);
    expect(homeView([], noTrip).nothingDue).toBe(false);
  });

  // Nothing is known to be due when the tasks have not loaded.
  it("rows the trip with nothing due and says nothing when the tasks are missing", () => {
    const view = homeView(undefined, onTrip);
    expect(view.trip?.map((u) => u.due)).toEqual([[], [], []]);
    expect(view.nothingDue).toBe(false);
    expect(view.nominated).toEqual([]);
  });

  it("puts a task on no unit of the trip under nominated", () => {
    const view = homeView([task("k1", "h1"), task("k9", "x9")], onTrip);
    expect(view.nominated.map((t) => t.id)).toEqual(["k9"]);
  });

  // The one tap to a task never waits on the trip read.
  it("leaves the tasks ungrouped until the trip has answered", () => {
    const tasks = [task("k1", "h1")];
    const view = homeView(tasks, undefined);
    expect(view.ungrouped).toEqual(tasks);
    expect(view.trip).toBeNull();
    expect(view.nominated).toEqual([]);
    expect(view.notOnTrip).toBe(false);
  });

  it("says the driver is not on a trip only when both reads found nothing", () => {
    expect(homeView([], noTrip).notOnTrip).toBe(true);
    expect(homeView([task("k9", "x9")], noTrip).notOnTrip).toBe(false);
    expect(homeView(undefined, noTrip).notOnTrip).toBe(false);
  });
});

// TYRE-448 (spec D7): Today's greeting and what is open on this phone.
describe("greeting", () => {
  it("greets by the tenant's hour and the first name", () => {
    expect(greeting(11, "Sipho Ndlovu")).toBe("Morning, Sipho");
    expect(greeting(12, "Sipho Ndlovu")).toBe("Afternoon, Sipho");
    expect(greeting(17, "Sipho Ndlovu")).toBe("Afternoon, Sipho");
    expect(greeting(18, "Sipho Ndlovu")).toBe("Evening, Sipho");
  });

  it("greets with no name when there is none", () => {
    expect(greeting(8, null)).toBe("Morning");
    expect(greeting(8, "  ")).toBe("Morning");
    expect(greeting(8, undefined)).toBe("Morning");
  });
});

describe("openOnPhone", () => {
  const held = (tally: HeldDraft["tally"], fleetNumber: string | null = "H14"): HeldDraft => ({
    vehicleId: "v1",
    taskId: null,
    fleetNumber,
    startedAt: "2026-12-10T06:00:00Z",
    driverSubject: "d1",
    legacy: false,
    tally,
  });

  it("lists each unit of the rig with what is read of it", () => {
    const view = openOnPhone(
      held({
        kind: "units",
        units: [
          { vehicleId: "v1", fleetNumber: "H14", read: 12, total: 22 },
          { vehicleId: "v2", fleetNumber: "LINK-A", read: 0, total: 8 },
          { vehicleId: "v3", fleetNumber: "LINK-B", read: 0, total: 8 },
        ],
      }),
    );
    expect(view.rows.map((r) => [r.fleetNumber, r.read])).toEqual([
      ["H14", "12 of 22 tyres read"],
      ["LINK-A", "0 of 8 tyres read"],
      ["LINK-B", "0 of 8 tyres read"],
    ]);
    expect(view.continueLabel).toBe("Continue H14 + 2");
  });

  it("names the one unit alone", () => {
    const view = openOnPhone(
      held({ kind: "units", units: [{ vehicleId: "v1", fleetNumber: "H14", read: 3, total: 10 }] }),
    );
    expect(view.continueLabel).toBe("Continue H14");
  });

  it("counts what a draft from before the slice holds", () => {
    const view = openOnPhone(held({ kind: "count", fleetNumber: "H14", read: 12 }));
    expect(view.rows.map((r) => [r.fleetNumber, r.read])).toEqual([["H14", "12 tyres read"]]);
    expect(view.continueLabel).toBe("Continue H14");
    expect(openOnPhone(held({ kind: "count", fleetNumber: "H14", read: 1 })).rows[0].read).toBe(
      "1 tyre read",
    );
  });

  it("calls a draft with no fleet number your inspection", () => {
    const view = openOnPhone(held({ kind: "count", fleetNumber: null, read: 0 }, null));
    expect(view.rows[0].fleetNumber).toBe("Your inspection");
    expect(view.continueLabel).toBe("Continue your inspection");
  });
});
