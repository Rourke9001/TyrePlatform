import { describe, expect, it } from "vitest";

import type { TimelineEntry } from "../api/exceptions";
import { exceptionRecord } from "../test/fixtures";
import {
  can,
  closureText,
  recordHeading,
  recordMeasureLine,
  recordSubject,
  timelineRows,
} from "./exceptionRecord.view";

const instant = (at: string) => `I(${at})`;

function entry(overrides: Partial<TimelineEntry>): TimelineEntry {
  return {
    at: "2026-12-06T10:20:00Z",
    actorId: "u1",
    actorName: "T. Mokoena",
    stateBefore: "RAISED",
    stateAfter: "RAISED",
    assigneeBeforeName: null,
    assigneeAfterId: null,
    assigneeAfterName: null,
    note: null,
    closedBecause: null,
    inspectionId: "i1",
    inspectionAt: "2026-07-23T05:46:30Z",
    ...overrides,
  };
}

describe("the record's heading and lines", () => {
  it("names the rule with its code, and where the subject was", () => {
    const r = exceptionRecord();
    expect(recordHeading(r)).toBe("Tread below removal threshold (FR-EXC-020)");
    expect(recordSubject(r)).toBe("HORSE, position 7, tyre 2102BAC7");
  });

  // Red team round 2 M1: the list's column header and cell words, one
  // wording.
  it("writes the measure in the list's words, with last seen and raised", () => {
    expect(recordMeasureLine(exceptionRecord(), instant)).toBe(
      "Measure against threshold: 1.0 mm of 4.0 mm. Last seen I(2026-07-23T05:46:30Z). Raised I(2026-07-23T05:47:00Z).",
    );
  });
});

describe("closureText", () => {
  it("says nothing for an open record", () => {
    expect(closureText(exceptionRecord(), instant)).toBeNull();
  });

  it("words each way a record closes", () => {
    const closed = (o: Parameters<typeof exceptionRecord>[0]) =>
      closureText(
        exceptionRecord({
          ...o,
          exception: { state: "CLOSED", open: false, closedAt: "2026-12-06T11:00:00Z" },
        }),
        instant,
      );
    expect(
      closed({ closedBecause: "BY_HAND", closedByName: "T. Mokoena", resolutionNote: "replaced" }),
    ).toEqual({ text: "Closed by T. Mokoena on I(2026-12-06T11:00:00Z): replaced" });
    expect(
      closed({
        closedBecause: "TYRE_LEFT",
        resolvingEventId: "e1",
        resolvingEventType: "REMOVED",
        resolvingEventAt: "2026-12-06T10:00:00Z",
      }),
    ).toEqual({
      text: "Closed by the system when the tyre was removed on I(2026-12-06T10:00:00Z)",
      link: "/fleet/units/v1",
    });
    expect(
      closed({
        closedBecause: "TYRE_LEFT",
        resolvingEventId: "e1",
        resolvingEventType: "ROTATED",
        resolvingEventAt: "2026-12-06T10:00:00Z",
      }),
    ).toEqual({
      text: "Closed by the system when the tyre was rotated on I(2026-12-06T10:00:00Z)",
      link: "/fleet/units/v1",
    });
    expect(closed({ closedBecause: "TYRE_LEFT" })).toEqual({
      text: "Closed by the system: the tyre is no longer at this position, and no removal or rotation is on record",
    });
    expect(
      closed({
        closedBecause: "CLEARED",
        resolvingInspectionId: "i2",
        resolvingInspectionAt: "2026-12-06T09:14:03Z",
      }),
    ).toEqual({
      text: "Closed by the system: no longer under this rule at the inspection of I(2026-12-06T09:14:03Z)",
      link: "/fleet/units/v1/inspections/i2",
    });
    expect(closed({ closedBecause: "RULE_DISABLED" })).toEqual({
      text: "Closed by the system when the rule was turned off",
    });
    expect(closed({ closedBecause: "INSPECTION_VOIDED" })).toEqual({
      text: "Closed by the system when the inspection it was last seen on was voided",
    });
  });
});

describe("timelineRows", () => {
  it("words each kind of entry, System for no actor, and links the raise to its inspection", () => {
    const rows = timelineRows(
      exceptionRecord({
        timeline: [
          entry({
            stateBefore: "ACTIONED",
            stateAfter: "CLOSED",
            note: "replaced",
            closedBecause: "BY_HAND",
          }),
          entry({ stateBefore: "ACKNOWLEDGED", stateAfter: "ACTIONED", note: "swapped" }),
          entry({
            stateBefore: "ACKNOWLEDGED",
            stateAfter: "ACKNOWLEDGED",
            assigneeBeforeName: "A. B",
            assigneeAfterName: null,
          }),
          entry({
            stateBefore: "ACKNOWLEDGED",
            stateAfter: "ACKNOWLEDGED",
            assigneeAfterId: "u1",
            assigneeAfterName: "T. Mokoena",
          }),
          entry({ stateBefore: "RAISED", stateAfter: "ACKNOWLEDGED" }),
          entry({ stateBefore: null, actorId: null, actorName: null, at: "2026-07-23T05:47:00Z" }),
        ],
      }),
      instant,
    );
    expect(rows.map((r) => [r.who, r.what, r.link])).toEqual([
      ["T. Mokoena", "Closed: replaced", undefined],
      ["T. Mokoena", "Marked actioned: swapped", undefined],
      ["T. Mokoena", "Unassigned", undefined],
      ["T. Mokoena", "Assigned to T. Mokoena", undefined],
      ["T. Mokoena", "Acknowledged", undefined],
      [
        "System",
        "Raised from the inspection of I(2026-07-23T05:46:30Z)",
        "/fleet/units/v1/inspections/i1",
      ],
    ]);
    expect(rows[5].at).toBe("I(2026-07-23T05:47:00Z)");
  });

  // Red team round 2 M11: entries of one transaction share their at; the
  // server's order is the write order and is never re-sorted here.
  it("keeps the server's order for entries that share one instant", () => {
    const rows = timelineRows(
      exceptionRecord({
        timeline: [
          entry({ stateBefore: "ACKNOWLEDGED", stateAfter: "ACTIONED" }),
          entry({
            stateAfter: "RAISED",
            stateBefore: "RAISED",
            assigneeAfterId: "u1",
            assigneeAfterName: "Z",
          }),
          entry({ stateBefore: "RAISED", stateAfter: "ACKNOWLEDGED" }),
        ],
      }),
      instant,
    );
    expect(rows.map((r) => r.what)).toEqual(["Marked actioned", "Assigned to Z", "Acknowledged"]);
    expect(new Set(rows.map((r) => r.key)).size).toBe(3);
  });

  it("words a system close by its reason", () => {
    const [row] = timelineRows(
      exceptionRecord({
        timeline: [
          entry({
            actorId: null,
            actorName: null,
            stateAfter: "CLOSED",
            closedBecause: "TYRE_LEFT",
          }),
        ],
      }),
      instant,
    );
    expect([row.who, row.what]).toEqual(["System", "Closed: the tyre left its position"]);
  });
});

describe("can", () => {
  it("reads the moves the server allows", () => {
    const r = exceptionRecord({ moves: ["action", "close", "assign"] });
    expect(can(r, "acknowledge")).toBe(false);
    expect(can(r, "close")).toBe(true);
  });
});

// TYRE-448 (U287 item 4(f)): a damage record says what the driver saw in
// place of a measure it never had.
describe("the damage record's line", () => {
  it("names the type and the note, then last seen and raised", () => {
    const r = exceptionRecord({
      exception: { ruleCode: "FR-EXC-028", detail: { damage_type: "Cut", note: "deep" } },
    });
    expect(recordMeasureLine(r, instant)).toBe(
      "Damage: Cut. Note: deep. Last seen I(2026-07-23T05:46:30Z). Raised I(2026-07-23T05:47:00Z).",
    );
  });

  it("says damage was noted where no type was recorded", () => {
    const r = exceptionRecord({ exception: { ruleCode: "FR-EXC-028", detail: { note: null } } });
    expect(recordMeasureLine(r, instant)).toMatch(/^Damage noted\. Last seen /);
  });
});
