import { describe, expect, it } from "vitest";

import {
  positionStates as statesOf,
  severityCondition,
  unitLevelExceptions,
  type PositionState,
} from "./condition.view";
import type { ExceptionRow } from "../../api/dashboard";
import type { UnitCondition } from "../../api/inspections";
import type { LastReading, OpenFitment, ReadingFinding, Unit } from "../../api/units";
import {
  exceptionRow,
  inspectionDetail,
  inspectionReading,
  lastReading,
  openFitment,
  readingFinding,
  unit,
  unitPosition,
} from "../../test/fixtures";

const UNIT = unit({
  id: "u9",
  positions: [unitPosition({ id: "p1", code: "1", fitment: openFitment({ tyreId: "t1" }) })],
});

const READ = inspectionReading({ positionId: "p1", positionCode: "1", tyreId: "t1" });
const SKIPPED = inspectionDetail();
const ANOTHER = inspectionDetail({ readings: [{ ...READ, tyreId: "t9" }] });
const UNNAMED = inspectionDetail({ readings: [{ ...READ, tyreId: null }] });
const MISSING = inspectionDetail({ absentSpares: [{ positionId: "p1", positionCode: "1" }] });
const CRITICAL = exceptionRow({ subjectId: "t1", vehicleId: "u9", positionCode: "1" });
const WARNING = { ...CRITICAL, severity: "WARNING" };

function condition(overrides: Partial<UnitCondition> = {}): UnitCondition {
  return {
    latest: inspectionDetail({ readings: [READ] }),
    exceptions: [],
    ...overrides,
  };
}

function at(state: Map<string, PositionState>, id: string): PositionState {
  const s = state.get(id);
  if (s === undefined) throw new Error(`no state for ${id}`);
  return s;
}

const positionStates = (of: Unit, is: UnitCondition) =>
  statesOf(
    of,
    is,
    (moment) => String(moment).slice(0, 10),
    (moment) => String(moment).slice(0, 16),
  );

describe("severityCondition", () => {
  it("maps a severity to a tile's condition, and nothing else", () => {
    expect(severityCondition("CRITICAL")).toBe("limit");
    expect(severityCondition("WARNING")).toBe("near");
    expect(severityCondition("INFO")).toBeNull();
    expect(severityCondition(null)).toBeNull();
  });
});

describe("positionStates", () => {
  it("a position with no tyre fitted carries no condition", () => {
    const empty = unit({ id: "u9", positions: [unitPosition({ id: "p1", code: "1" })] });
    const s = at(positionStates(empty, condition()), "p1");
    expect(s.condition).toBeNull();
    expect(s.why).toBe("empty");
  });

  describe("a tyre that the latest inspection did not read", () => {
    const last = (
      latest: UnitCondition["latest"],
      fitment: Partial<OpenFitment> | null,
      exceptions: UnitCondition["exceptions"] = [],
    ) => {
      const position = unitPosition({
        id: "p1",
        code: "1",
        fitment: fitment && openFitment({ tyreId: "t1", lastTreadMm: "5.0", ...fitment }),
      });
      const {
        condition,
        why,
        note,
        reading,
        exceptions: rows,
      } = at(
        positionStates(unit({ id: "u9", positions: [position] }), { latest, exceptions }),
        "p1",
      );
      expect(reading).toBeNull();
      expect(rows).toEqual(fitment === null ? [] : exceptions);
      return { condition, why, note };
    };

    const LAST = { lastReading: lastReading() };
    const NEVER_READ = { lastReading: null, lastTreadMm: null };
    const FITTED_SINCE = { ...NEVER_READ, fittedAt: "2026-11-21T06:00:00Z" };
    const ON = "2026-11-20";
    const LAST_READ = "Last read on 2026-11-16, 5.0\u00a0mm.";
    const SINCE_FITTED = "It has not been read since it was fitted.";

    it.each([
      ["left out", SKIPPED, "not-read", `Not read on ${ON}. ${LAST_READ}`],
      [
        "another tyre named there",
        ANOTHER,
        "other-tyre",
        `Not read on ${ON}: another tyre was read here. ${LAST_READ}`,
      ],
      [
        "no tyre named there",
        UNNAMED,
        "no-code",
        `Not read on ${ON}: the reading here has no tyre code. ${LAST_READ}`,
      ],
      ["a spare reported absent", MISSING, "absent", `Reported absent on ${ON}. ${LAST_READ}`],
    ])("keeps its open problem, and says both days: %s", (_, latest, why, note) => {
      expect(last(latest, LAST, [CRITICAL])).toEqual({ condition: "limit", why, note });
      expect(last(latest, LAST, [WARNING]).condition).toBe("near");
    });

    it("is ok when nothing is open and its last reading was fine", () => {
      const note = `Not read on ${ON}. ${LAST_READ}`;
      expect(last(SKIPPED, LAST)).toEqual({ condition: "ok", why: "not-read", note });
      expect(last(ANOTHER, LAST).condition).toBe("ok");
      expect(last(SKIPPED, LAST, [{ ...CRITICAL, severity: "INFO" }]).condition).toBe("ok");
    });

    it("has no colour when it was never read", () => {
      expect(last(SKIPPED, NEVER_READ)).toEqual({
        condition: "unread",
        why: "not-read",
        note: `Not read on ${ON}. ${SINCE_FITTED}`,
      });
    });

    it.each([
      ["another tyre read here", ANOTHER],
      ["read here without a code", UNNAMED],
      ["this wheel left out", SKIPPED],
    ])(
      "says that it was read at another wheel, with the colour of that reading: %s",
      (_, latest) => {
        const elsewhere = (severity: string | null) => ({
          lastReading: lastReading({ inspectionId: "i1", severity }),
        });
        const note = `Read at another position on ${ON}, 5.0\u00a0mm.`;
        expect(last(latest, elsewhere(null))).toEqual({
          condition: "ok",
          why: "read-elsewhere",
          note,
        });
        expect(last(latest, elsewhere("CRITICAL"))).toEqual({
          condition: "limit",
          why: "read-elsewhere",
          note,
        });
      },
    );

    it("is reported absent, even when that inspection read it at another wheel", () => {
      const elsewhere = { lastReading: lastReading({ inspectionId: "i1" }) };
      const absent = last(MISSING, elsewhere);
      expect(absent.why).toBe("absent");
      expect(absent.note).toMatch(/^Reported absent on /);
    });

    it("shows the times when both inspections were on one day", () => {
      const sameDay = { lastReading: lastReading({ submittedAt: "2026-11-20T05:00:00Z" }) };
      expect(last(SKIPPED, sameDay).note).toBe(
        "Not read on 2026-11-20T08:03. Last read on 2026-11-20T05:00, 5.0\u00a0mm.",
      );
    });

    it.each([
      ["left out", SKIPPED],
      ["the tyre before it read there", ANOTHER],
      ["the same tyre read before it came off", inspectionDetail({ readings: [READ] })],
      ["the spare before it reported absent", MISSING],
    ])("is unread when it went on after the inspection: %s", (_, latest) => {
      expect(last(latest, FITTED_SINCE)).toEqual({
        condition: "unread",
        why: "fitted-since",
        note: "This tyre has not been read since it was fitted.",
      });
    });

    it("is unread while no inspection stands, and still keeps an open problem", () => {
      expect(last(null, NEVER_READ)).toEqual({ condition: "unread", why: "never", note: null });
      expect(last(null, NEVER_READ, [CRITICAL]).condition).toBe("limit");
    });

    it("is a missing spare with nothing open, with or without a tyre on record", () => {
      expect(last(MISSING, LAST).condition).toBe("nospare");
      expect(last(MISSING, null)).toEqual({
        condition: "nospare",
        why: "absent",
        note: `Reported absent on ${ON}.`,
      });
    });
  });

  describe("a tyre whose last reading the rules have judged", () => {
    const wheel = (
      latest: UnitCondition["latest"],
      last: Partial<LastReading> | null,
      exceptions: UnitCondition["exceptions"] = [],
    ) => {
      const fitment = openFitment({ tyreId: "t1", lastReading: last && lastReading(last) });
      const position = unitPosition({ id: "p1", code: "1", fitment });
      return at(
        positionStates(unit({ id: "u9", positions: [position] }), { latest, exceptions }),
        "p1",
      );
    };
    const HERE = inspectionDetail({ readings: [READ] });

    it.each([
      ["read here", HERE, "ok"],
      ["left out", SKIPPED, "ok"],
      ["another tyre read here", ANOTHER, "ok"],
      ["read here without a code", UNNAMED, "ok"],
      ["reported absent", MISSING, "nospare"],
    ])("has the colour of that reading with nothing open: %s", (_, latest, fine) => {
      expect(wheel(latest, { severity: "CRITICAL" }).condition).toBe("limit");
      expect(wheel(latest, { severity: "WARNING" }).condition).toBe("near");
      expect(wheel(latest, { severity: "INFO" }).condition).toBe(fine);
      expect(wheel(latest, { severity: null }).condition).toBe(fine);
    });

    it("has the worse colour of that reading and of what is open", () => {
      expect(wheel(HERE, { severity: "CRITICAL" }, [WARNING]).condition).toBe("limit");
      expect(wheel(HERE, { severity: "WARNING" }, [CRITICAL]).condition).toBe("limit");
    });

    describe("names the findings that no open problem explains", () => {
      const TREAD = readingFinding();
      const PRESSURE = readingFinding({ ruleCode: "FR-EXC-022", ruleName: "Under-inflated" });
      const marks = (findings: ReadingFinding[], open: ExceptionRow[]) =>
        wheel(SKIPPED, { severity: "CRITICAL", findings }, open).marks;

      it("closed by hand, with nothing open", () => {
        const closed = { ...TREAD, closedByHand: true };
        expect(marks([closed], [])).toEqual([closed]);
      });

      it("one rule open and another closed", () => {
        const closed = { ...PRESSURE, closedByHand: true };
        expect(marks([TREAD, closed], [CRITICAL])).toEqual([closed]);
      });

      it("the same rule open with the same severity: none", () => {
        expect(marks([TREAD], [CRITICAL])).toEqual([]);
      });

      it("the same rule open as a warning, and critical now", () => {
        expect(marks([TREAD], [WARNING])).toEqual([TREAD]);
      });

      it("a finding that gives no colour: none", () => {
        expect(marks([{ ...TREAD, severity: "INFO" }], [])).toEqual([]);
      });
    });

    it("is ok when it was read here with no tread, so no reading counts as its last", () => {
      expect(wheel(HERE, null).condition).toBe("ok");
    });

    it("is not called fine when an older API sends no answer about that reading", () => {
      const older = { submittedAt: undefined, severity: undefined, findings: undefined };
      const skipped = wheel(SKIPPED, older);
      expect(skipped.condition).toBe("unread");
      expect(skipped.note).toBe("Not read on 2026-11-20.");
      const missing = wheel(MISSING, older);
      expect(missing.condition).toBe("nospare");
      expect(missing.note).toBe("Reported absent on 2026-11-20.");
      expect(wheel(HERE, older).condition).toBe("ok");
    });
  });

  it("an open CRITICAL row naming it is limit, with the row and the reading", () => {
    const row = exceptionRow({
      subjectId: "t1",
      vehicleId: "u9",
      positionCode: "1",
      severity: "CRITICAL",
    });
    const s = at(positionStates(UNIT, condition({ exceptions: [row] })), "p1");
    expect(s.condition).toBe("limit");
    expect(s.why).toBe("read");
    expect(s.exceptions).toEqual([row]);
    expect(s.reading).toEqual(READ);
  });

  it("only a WARNING row is near", () => {
    const row = exceptionRow({
      subjectId: "t1",
      vehicleId: "u9",
      positionCode: "1",
      severity: "WARNING",
    });
    expect(at(positionStates(UNIT, condition({ exceptions: [row] })), "p1").condition).toBe("near");
  });

  it("finds a position by its code when the unit's layout has a new version since the inspection", () => {
    const reading = { ...READ, positionId: "p1-before" };
    const read = positionStates(
      UNIT,
      condition({ latest: inspectionDetail({ readings: [reading] }) }),
    );
    expect(at(read, "p1")).toMatchObject({ why: "read", reading });

    const absentSpares = [{ positionId: "p1-before", positionCode: "1" }];
    const absent = positionStates(UNIT, condition({ latest: inspectionDetail({ absentSpares }) }));
    expect(at(absent, "p1").why).toBe("absent");
  });

  it("no row, or only an INFO row, is ok, the INFO row still listed", () => {
    expect(at(positionStates(UNIT, condition()), "p1").condition).toBe("ok");
    const info = exceptionRow({
      subjectId: "t1",
      vehicleId: "u9",
      positionCode: "1",
      severity: "INFO",
    });
    const s = at(positionStates(UNIT, condition({ exceptions: [info] })), "p1");
    expect(s.condition).toBe("ok");
    expect(s.exceptions).toEqual([info]);
  });

  describe("a dual-mate row", () => {
    const row = exceptionRow({
      subjectId: "t7",
      vehicleId: "u9",
      ruleCode: "FR-EXC-036",
      severity: "WARNING",
      positionCode: "7",
      positionCode2: "8",
      tyreId: "t7",
      tyreId2: "t8",
    });

    it("marks both positions it names", () => {
      const dual = unit({
        id: "u9",
        positions: [
          unitPosition({ id: "p7", code: "7", fitment: openFitment({ tyreId: "t7" }) }),
          unitPosition({ id: "p8", code: "8", fitment: openFitment({ tyreId: "t8" }) }),
        ],
      });
      const latest = inspectionDetail({
        readings: [
          inspectionReading({ positionId: "p7", positionCode: "7", tyreId: "t7" }),
          inspectionReading({ positionId: "p8", positionCode: "8", tyreId: "t8" }),
        ],
      });
      const states = positionStates(dual, { latest, exceptions: [row] });
      expect(at(states, "p7").condition).toBe("near");
      expect(at(states, "p8").condition).toBe("near");
    });

    it("marks neither position once the tyre it was raised on is replaced", () => {
      const replaced = unit({
        id: "u9",
        positions: [
          unitPosition({ id: "p7", code: "7", fitment: openFitment({ tyreId: "t9" }) }),
          unitPosition({ id: "p8", code: "8", fitment: openFitment({ tyreId: "t8" }) }),
        ],
      });
      const after = positionStates(replaced, { latest: null, exceptions: [row] });
      expect(at(after, "p7").exceptions).toEqual([]);
      expect(at(after, "p8").exceptions).toEqual([]);
    });

    it("leaves the inner position once the inner tyre is replaced", () => {
      const replaced = unit({
        id: "u9",
        positions: [
          unitPosition({ id: "p7", code: "7", fitment: openFitment({ tyreId: "t7" }) }),
          unitPosition({ id: "p8", code: "8", fitment: openFitment({ tyreId: "t9" }) }),
        ],
      });
      const after = positionStates(replaced, { latest: null, exceptions: [row] });
      expect(at(after, "p7").exceptions).toEqual([row]);
      expect(at(after, "p8").exceptions).toEqual([]);
    });
  });

  it("does not judge a replacement tyre by the departed tyre's open record", () => {
    const replaced = unit({
      id: "u9",
      positions: [unitPosition({ id: "p1", code: "1", fitment: openFitment({ tyreId: "t2" }) })],
    });
    const latest = inspectionDetail({ readings: [{ ...READ, tyreId: "t2" }] });
    const departed = exceptionRow({
      subjectId: "t1",
      tyreId: "t1",
      vehicleId: "u9",
      positionCode: "1",
      severity: "CRITICAL",
    });
    const s = at(positionStates(replaced, { latest, exceptions: [departed] }), "p1");
    expect(s.condition).toBe("ok");
    expect(s.why).toBe("read");
    expect(s.exceptions).toEqual([]);
  });

  it("does not carry a rotated tyre's open record to its new wheel, nor leave it at the old one", () => {
    const rotated = unit({
      id: "u9",
      positions: [
        unitPosition({ id: "p1", code: "1", fitment: openFitment({ tyreId: "t2" }) }),
        unitPosition({ id: "p2", code: "2", fitment: openFitment({ tyreId: "t1" }) }),
      ],
    });
    const row = exceptionRow({ subjectId: "t1", vehicleId: "u9", positionCode: "1" });
    const states = positionStates(rotated, { latest: inspectionDetail(), exceptions: [row] });
    expect(at(states, "p1").exceptions).toEqual([]);
    expect(at(states, "p2").exceptions).toEqual([]);
  });

  it("matches positions within the unit, so another unit's row at the same code never reaches it", () => {
    const elsewhere = exceptionRow({
      subjectId: "t5",
      vehicleId: "u5",
      positionCode: "1",
      severity: "CRITICAL",
    });
    const s = at(positionStates(UNIT, condition({ exceptions: [elsewhere] })), "p1");
    expect(s.condition).toBe("ok");
    expect(s.exceptions).toEqual([]);
  });
});

describe("unitLevelExceptions", () => {
  it("returns the rows that name no position", () => {
    const unitRow = exceptionRow({
      subjectId: "u9",
      vehicleId: "u9",
      ruleCode: "FR-EXC-039",
      subjectType: "VEHICLE",
      positionCode: null,
    });
    const positionRow = exceptionRow({ subjectId: "t1", vehicleId: "u9", positionCode: "1" });
    expect(unitLevelExceptions(condition({ exceptions: [unitRow, positionRow] }))).toEqual([
      unitRow,
    ]);
  });
});
