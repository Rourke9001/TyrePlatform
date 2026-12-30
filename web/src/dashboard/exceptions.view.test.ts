import { describe, expect, it } from "vitest";

import type { ExceptionRow, ExceptionsParams } from "../api/dashboard";
import { exceptionRow } from "../test/fixtures";
import {
  exceptionRows,
  exceptionsLede,
  readExceptionsParams,
  ruleOptions,
  severityOptions,
  statusOptions,
  writeExceptionsParams,
} from "./exceptions.view";

const instant = (at: string) => `I(${at})`;

describe("the exceptions URL", () => {
  it("reads every filter in a fixed order, status as state and mine as assignee", () => {
    const params = readExceptionsParams(
      new URLSearchParams("mine=true&status=closed&depot=d1&rule=FR-EXC-020&severity=CRITICAL"),
    );
    expect(params).toEqual({
      severity: "CRITICAL",
      rule: "FR-EXC-020",
      depot: "d1",
      state: "closed",
      assignee: "me",
    });
    expect(Object.keys(params)).toEqual(["severity", "rule", "depot", "state", "assignee"]);
    expect(readExceptionsParams(new URLSearchParams("status=all")).state).toBe("all");
  });

  it("drops an empty filter, a severity or status it does not know, mine but true, and the old resolved", () => {
    expect(
      readExceptionsParams(new URLSearchParams("severity=&status=open&mine=yes&resolved=true")),
    ).toEqual({});
    expect(readExceptionsParams(new URLSearchParams("severity=LOUD"))).toEqual({});
  });

  it("writes status and mine, and nothing for an unset filter", () => {
    expect(
      writeExceptionsParams({
        depot: "d1",
        severity: "CRITICAL",
        state: "all",
        assignee: "me",
      }).toString(),
    ).toBe("severity=CRITICAL&depot=d1&status=all&mine=true");
    expect(writeExceptionsParams({}).toString()).toBe("");
  });
});

describe("exceptionsLede", () => {
  const critical = exceptionRow({ subjectId: "a" });
  const warning = exceptionRow({ subjectId: "b", severity: "WARNING", urgent: false });
  const info = exceptionRow({ subjectId: "c", severity: "INFO", urgent: false });
  const closed = exceptionRow({ subjectId: "d", state: "CLOSED", open: false });
  const closedWarning = exceptionRow({ ...warning, state: "CLOSED", open: false });
  const lede = (rows: ExceptionRow[], params: ExceptionsParams = {}, depotName?: string) =>
    exceptionsLede(rows, "SUBMITTED_AT", params, depotName);

  it.each([
    ["critical and warning", {}, [critical, warning], "critical first, then longest open"],
    ["one rule, all critical", { rule: "FR-EXC-020" }, [critical, critical], "longest open first"],
    ["one rule, all warnings", { rule: "FR-EXC-035" }, [warning, warning], "longest open first"],
    ["mine, a warning and an info", { assignee: "me" }, [warning, info], "longest open first"],
    ["all, open and closed", { state: "all" }, [critical, closed], "open first, then closed"],
    [
      "all, every one open",
      { state: "all" },
      [critical, warning],
      "critical first, then longest open",
    ],
    ["all, every one closed", { state: "all" }, [closed, closedWarning], "last closed first"],
  ] satisfies [string, ExceptionsParams, ExceptionRow[], string][])(
    "says the order that the rows show: %s",
    (_, params, rows, order) => {
      expect(lede(rows, params)).toBe(`2 exceptions, ${order}, as\u00a0inspected`);
    },
  );

  it("counts closed ones as closed", () => {
    expect(lede([closed, closedWarning], { state: "closed" })).toBe(
      "2 closed exceptions, last closed first, as\u00a0inspected",
    );
  });

  it("says no order where there is none or one", () => {
    expect(lede([])).toBe("0 exceptions, as\u00a0inspected");
    expect(lede([critical])).toBe("1 exception, as\u00a0inspected");
    expect(lede([closed], { state: "closed" })).toBe("1 closed exception, as\u00a0inspected");
    expect(lede([closed], { state: "all" })).toBe("1 exception, as\u00a0inspected");
  });

  it("names the depot of a depot view", () => {
    expect(lede([critical, warning], { depot: "d1" }, "Johannesburg")).toBe(
      "2 exceptions, critical first, then longest open, as\u00a0inspected, at Johannesburg",
    );
    expect(lede([critical], { depot: "d1" })).toBe("1 exception, as\u00a0inspected, at one depot");
  });
});

describe("the filter options", () => {
  it("offers open, closed and all, open first as the default", () => {
    expect(statusOptions()).toEqual([
      { value: "", label: "Open" },
      { value: "closed", label: "Closed" },
      { value: "all", label: "All" },
    ]);
  });

  it("offers every severity in words after all of them", () => {
    expect(severityOptions()).toEqual([
      { value: "", label: "All severities" },
      { value: "CRITICAL", label: "Critical" },
      { value: "WARNING", label: "Warning" },
      { value: "INFO", label: "Info" },
    ]);
  });

  it("offers the codes present plus the one chosen, once each, sorted", () => {
    const rows = [
      exceptionRow({ subjectId: "a", ruleCode: "FR-EXC-035" }),
      exceptionRow({ subjectId: "b", ruleCode: "FR-EXC-020" }),
      exceptionRow({ subjectId: "c", ruleCode: "FR-EXC-035" }),
    ];
    expect(ruleOptions(rows, "FR-EXC-022")).toEqual([
      { value: "", label: "All rules" },
      { value: "FR-EXC-020", label: "FR-EXC-020" },
      { value: "FR-EXC-022", label: "FR-EXC-022" },
      { value: "FR-EXC-035", label: "FR-EXC-035" },
    ]);
    expect(ruleOptions([], undefined)).toEqual([{ value: "", label: "All rules" }]);
  });
});

describe("exceptionRows", () => {
  it("writes the measure against its threshold, in mm or in %, and breaks the line only between the two", () => {
    const [mm, pct, none] = exceptionRows(
      [
        exceptionRow({ subjectId: "a" }),
        exceptionRow({
          subjectId: "b",
          measureMm: null,
          thresholdMm: null,
          measurePct: 26.666666666666668,
          thresholdPct: 80,
        }),
        exceptionRow({ subjectId: "c", measureMm: null, thresholdMm: null }),
      ],
      instant,
    );
    expect(mm.measure).toBe("1.0\u00a0mm of\u00a04.0\u00a0mm");
    expect(pct.measure).toBe("27% of\u00a080%");
    expect(none.measure).toBe("not measured");
  });

  it("gives each row its record, subject, time with age, status and assignee", () => {
    const [row] = exceptionRows(
      [
        exceptionRow({
          subjectId: "c",
          id: "r1",
          subjectType: "POSITION_PAIR",
          positionCode: "8",
          positionCode2: "7",
          state: "ACKNOWLEDGED",
          assigneeId: "u1",
          assigneeName: "T. Mokoena",
        }),
      ],
      instant,
    );
    expect(row).toEqual({
      key: "r1",
      id: "r1",
      ruleName: "Tread below removal threshold",
      ruleCode: "FR-EXC-020",
      severity: "CRITICAL",
      tone: "critical",
      vehicleId: "v1",
      fleetNumber: "HORSE",
      position: "8 and 7",
      measure: "1.0\u00a0mm of\u00a04.0\u00a0mm",
      seen: "I(2026-07-23T05:46:30Z), 90 days ago",
      status: "Acknowledged",
      assignee: "T. Mokoena",
    });
  });

  it("keys two records of one rule, subject and inspection apart", () => {
    const [closed, open] = exceptionRows(
      [
        exceptionRow({ subjectId: "s", id: "r1", state: "CLOSED", open: false }),
        exceptionRow({ subjectId: "s", id: "r2" }),
      ],
      instant,
    );
    expect(closed.key).not.toBe(open.key);
    expect(closed.status).toBe("Closed");
    expect(open.assignee).toBe("Nobody");
  });

  it("marks only a critical row with the critical edge", () => {
    const [warning] = exceptionRows(
      [exceptionRow({ subjectId: "w", severity: "WARNING" })],
      instant,
    );
    expect(warning.tone).toBeUndefined();
  });
});
