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
import { formatTenantDate, formatTenantInstant } from "../../time/tenantTime";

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
const CRITICAL_LINE = "Tread below removal threshold: Critical";
const OBSERVED = "1.0\u00a0mm on 2026-07-23";
const DUAL_LINE = "Tread below removal threshold: Warning, 1.0\u00a0mm apart on 2026-07-23";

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
      const { condition, why, note, reading, openProblems } = at(
        positionStates(unit({ id: "u9", positions: [position] }), { latest, exceptions }),
        "p1",
      );
      expect(reading).toBeNull();
      expect(openProblems).toHaveLength(fitment === null ? 0 : exceptions.length);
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
      const PRESSURE = readingFinding({
        ruleCode: "FR-EXC-022",
        ruleName: "Under-inflated",
        measureMm: null,
        measurePct: 40,
      });
      const TREAD_LINE = `${CRITICAL_LINE}, 5.0\u00a0mm on 2026-11-16`;
      const FROM_IT = { ...CRITICAL, inspectionId: "i0" };
      const lines = (findings: ReadingFinding[], open: ExceptionRow[]) =>
        wheel(SKIPPED, { severity: "CRITICAL", findings }, open).lastReadingProblems;

      it("closed by hand, with nothing open", () => {
        expect(lines([{ ...TREAD, closedByHand: true }], [])).toEqual([
          `${TREAD_LINE}, closed by hand`,
        ]);
      });

      it("one rule open and another closed", () => {
        expect(lines([TREAD, { ...PRESSURE, closedByHand: true }], [FROM_IT])).toEqual([
          "Under-inflated: Critical, 40% of target on 2026-11-16, closed by hand",
        ]);
      });

      it("the same rule open with the same severity, from that reading: none", () => {
        expect(lines([TREAD], [FROM_IT])).toEqual([]);
      });

      it("the same rule open with the same severity, from an older reading", () => {
        expect(lines([TREAD], [CRITICAL])).toEqual([TREAD_LINE]);
      });

      it("the same rule open as a warning, and critical now", () => {
        const open = [{ ...FROM_IT, severity: "WARNING" }];
        expect(lines([TREAD], open)).toEqual([`${TREAD_LINE}, open as Warning`]);
      });

      it("a finding that gives no colour: none", () => {
        expect(lines([{ ...TREAD, severity: "INFO" }], [])).toEqual([]);
      });
    });

    describe("a problem's line", () => {
      const NOON = "2026-12-27T10:00:00Z";
      const problems = (
        latest: UnitCondition["latest"],
        last: Partial<LastReading> | null,
        open: ExceptionRow[] = [],
      ) => {
        const fitment = openFitment({
          tyreId: "t1",
          lastTreadMm: "12.0",
          lastReading: last && lastReading({ submittedAt: NOON, ...last }),
        });
        const { note, openProblems, lastReadingProblems } = at(
          statesOf(
            unit({ id: "u9", positions: [unitPosition({ id: "p1", code: "1", fitment })] }),
            { latest, exceptions: open },
            (moment) => formatTenantDate(moment, "Africa/Johannesburg"),
            (moment) => formatTenantInstant(moment, "Africa/Johannesburg"),
          ),
          "p1",
        );
        return { note, openProblems, lastReadingProblems };
      };
      const from = (
        inspectionId: string,
        observedAt: string,
        row: Partial<ExceptionRow> = {},
      ): ExceptionRow => ({ ...CRITICAL, measureMm: 2, inspectionId, observedAt, ...row });
      const sent = (submittedAt: string, readings = SKIPPED.readings) =>
        inspectionDetail({
          inspection: { ...SKIPPED.inspection, submittedAt },
          readings,
        });

      it.each([
        [
          "FR-EXC-020",
          "Tread below removal threshold",
          "Critical",
          { measureMm: 2 },
          "2.0\u00a0mm on",
        ],
        [
          "FR-EXC-021",
          "Tread approaching threshold",
          "Warning",
          { measureMm: 5 },
          "5.0\u00a0mm on",
        ],
        [
          "FR-EXC-038",
          "Spare below removal threshold",
          "Critical",
          { measureMm: 3 },
          "3.0\u00a0mm on",
        ],
        [
          "FR-EXC-022",
          "Pressure dangerously under",
          "Critical",
          { measurePct: 40 },
          "40% of target on",
        ],
        ["FR-EXC-023", "Pressure under", "Warning", { measurePct: 85 }, "85% of target on"],
        [
          "FR-EXC-035",
          "Irregular wear across the tread",
          "Warning",
          { measureMm: 7 },
          "7.0\u00a0mm difference on",
        ],
        ["FR-EXC-036", "Dual-mate mismatch", "Warning", { measureMm: 10 }, "10.0\u00a0mm apart on"],
        ["FR-EXC-028", "Damage reported", "Warning", {}, "on"],
      ])(
        "%s says its figure, what it is, and the day, also when its reading is drawn above: %s",
        (ruleCode, ruleName, word, measured, figure) => {
          const severity = word.toUpperCase();
          const problem = {
            ruleCode,
            ruleName,
            severity,
            measureMm: null,
            measurePct: null,
            ...measured,
          };
          const line = `${ruleName}: ${word}, ${figure} 27\u00a0Dec\u00a02026`;
          const findings = [readingFinding(problem)];

          for (const [latest, inspectionId] of [
            [SKIPPED, "i0"],
            [HERE, "i1"],
          ] as const) {
            const open = [from(inspectionId, NOON, problem)];
            expect(problems(latest, { inspectionId }, open).openProblems).toEqual([line]);
            expect(problems(latest, { inspectionId, findings }).lastReadingProblems).toEqual([
              `${line}, no exception open`,
            ]);
          }
        },
      );

      it("says the times in every line when two moments fall on one of the fleet's days", () => {
        const findings = [
          readingFinding({
            ruleCode: "FR-EXC-022",
            ruleName: "Soft",
            measureMm: null,
            measurePct: 40,
          }),
        ];
        const last = { submittedAt: "2026-12-27T16:00:00Z", findings };
        expect(problems(sent("2026-12-28T10:00:00Z"), last, [from("i2", NOON)])).toEqual({
          note: "Not read on 28\u00a0Dec\u00a02026\u00a012:00. Last read on 27\u00a0Dec\u00a02026\u00a018:00, 12.0\u00a0mm.",
          openProblems: [`${CRITICAL_LINE}, 2.0\u00a0mm on 27\u00a0Dec\u00a02026\u00a012:00`],
          lastReadingProblems: [
            "Soft: Critical, 40% of target on 27\u00a0Dec\u00a02026\u00a018:00, no exception open",
          ],
        });
      });

      it("says the time beside a tyre that was read again on the same day", () => {
        const again = sent("2026-12-27T16:00:00Z", [READ]);
        const last = { inspectionId: "i1", submittedAt: "2026-12-27T16:00:00Z" };
        expect(problems(again, last, [from("i0", NOON)]).openProblems).toEqual([
          `${CRITICAL_LINE}, 2.0\u00a0mm on 27\u00a0Dec\u00a02026\u00a012:00`,
        ]);
      });

      it.each([
        ["just before and just after midnight", "2026-12-27T21:59:00Z", "2026-12-27T22:01:00Z"],
        ["one sheet, sent with parts of a second", "2026-12-27T21:59:00.417Z", null],
      ])("says only the days when no two moments share one: %s", (_, observedAt, submittedAt) => {
        const last = { submittedAt: submittedAt ?? "2026-12-27T21:59:00Z" };
        const said = problems(sent("2026-12-29T10:00:00Z"), last, [from("i0", observedAt)]);
        expect(said.openProblems).toEqual([
          `${CRITICAL_LINE}, 2.0\u00a0mm on 27\u00a0Dec\u00a02026`,
        ]);
        expect(said.note).toBe(
          `Not read on 29\u00a0Dec\u00a02026. Last read on ${submittedAt ? 28 : 27}\u00a0Dec\u00a02026, 12.0\u00a0mm.`,
        );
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
    expect(s.openProblems).toEqual([`${CRITICAL_LINE}, ${OBSERVED}`]);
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
    expect(s.openProblems).toEqual([`Tread below removal threshold: Info, ${OBSERVED}`]);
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
      expect(at(after, "p7").openProblems).toEqual([]);
      expect(at(after, "p8").openProblems).toEqual([]);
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
      expect(at(after, "p7").openProblems).toEqual([DUAL_LINE]);
      expect(at(after, "p8").openProblems).toEqual([]);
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
    expect(s.openProblems).toEqual([]);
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
    expect(at(states, "p1").openProblems).toEqual([]);
    expect(at(states, "p2").openProblems).toEqual([]);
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
    expect(s.openProblems).toEqual([]);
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
