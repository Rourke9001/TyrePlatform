import { describe, expect, it } from "vitest";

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
  // The order the params are read in is the order the request URL carries
  // them, so a link and a picked filter ask for the same URL.
  // TYRE-243 D9: the page's status and mine are the API's state and
  // assignee; an absent status is the open list.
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

  it("drops an empty filter, a status it does not know, mine but true, and the old resolved", () => {
    expect(
      readExceptionsParams(new URLSearchParams("severity=&status=open&mine=yes&resolved=true")),
    ).toEqual({});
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
  // U18, U55: the count and the clock it is judged at; one is singular.
  it("counts the rows and names the clock", () => {
    expect(exceptionsLede(4, "SUBMITTED_AT", undefined, undefined)).toBe(
      "4 exceptions, as inspected",
    );
    expect(exceptionsLede(1, "SUBMITTED_AT", undefined, undefined)).toBe(
      "1 exception, as inspected",
    );
  });

  // U17: a depot view names its depot, or says one depot until it is known.
  it("names the depot of a depot view", () => {
    expect(exceptionsLede(4, "SUBMITTED_AT", "d1", "Johannesburg")).toBe(
      "4 exceptions, as inspected, at Johannesburg",
    );
    expect(exceptionsLede(4, "SUBMITTED_AT", "d1", undefined)).toBe(
      "4 exceptions, as inspected, at one depot",
    );
  });

  // The default open list keeps its words; closed and all say which.
  it("says closed or open and closed for those lists", () => {
    expect(exceptionsLede(4, "SUBMITTED_AT", undefined, undefined, "open")).toBe(
      "4 exceptions, as inspected",
    );
    expect(exceptionsLede(2, "SUBMITTED_AT", undefined, undefined, "closed")).toBe(
      "2 closed exceptions, as inspected",
    );
    expect(exceptionsLede(1, "SUBMITTED_AT", undefined, undefined, "closed")).toBe(
      "1 closed exception, as inspected",
    );
    expect(exceptionsLede(5, "SUBMITTED_AT", "d1", "Johannesburg", "all")).toBe(
      "5 exceptions, open and closed, as inspected, at Johannesburg",
    );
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

  // A link from a tile always finds its rule in the list, even when no row
  // carries it.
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
  // U18: the measure and the threshold it was judged against share a unit.
  it("writes the measure against its threshold, in mm or in %", () => {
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
    expect(mm.measure).toBe("1.0 mm of 4.0 mm");
    expect(pct.measure).toBe("27% of 80%");
    expect(none.measure).toBe("not measured");
  });

  // FR-TYR-017: the sheet's age joins its time; rule 6: the instant is the
  // tenant's, through the formatter the screen passes.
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
      measure: "1.0 mm of 4.0 mm",
      seen: "I(2026-07-23T05:46:30Z), 90 days ago",
      status: "Acknowledged",
      assignee: "T. Mokoena",
    });
  });

  // A closed record and its successor share rule, subject and inspection
  // under Status All (TYRE-243, 84m), so the key is the record's id.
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

  // The critical edge sits beside the badge's word, never instead of it.
  it("marks only a critical row with the critical edge", () => {
    const [warning] = exceptionRows(
      [exceptionRow({ subjectId: "w", severity: "WARNING" })],
      instant,
    );
    expect(warning.tone).toBeUndefined();
  });
});
