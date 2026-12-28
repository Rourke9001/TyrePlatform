import { describe, expect, it } from "vitest";

import { moneyText, type Money } from "../../api/money";
import type { TyreHistoryRecord } from "../../api/tyres";
import {
  tyreHistoryEntry,
  tyreHistoryRecord,
  type HistoryEntryOverrides,
} from "../../test/fixtures";
import { historyItems, tyreSummary, type HistoryFormat } from "./tyreHistory.view";

const f: HistoryFormat = {
  day: (s) => "day:" + s,
  instant: (s) => "at:" + s,
  money: (value, visible) => moneyText(value, visible, "ZAR"),
  units: { distance: "km", pressure: "kPa", distanceLongName: "kilometres" },
};

function itemFor(o: HistoryEntryOverrides, record: Partial<TyreHistoryRecord> = {}) {
  const items = historyItems(
    tyreHistoryRecord({ ...record, entries: [tyreHistoryEntry({ entryId: "e1", ...o })] }),
    f,
  );
  expect(items).toHaveLength(1);
  return items[0];
}

function factsFor(o: HistoryEntryOverrides, record: Partial<TyreHistoryRecord> = {}) {
  return itemFor(o, record).facts;
}

const labels = { worn_to_threshold: "Worn to threshold" };

describe("historyItems", () => {
  it("keeps the served order and maps each entry's id, day, title, recorder and back-date reason", () => {
    const items = historyItems(
      tyreHistoryRecord({
        entries: [
          tyreHistoryEntry({
            entryId: "b",
            kind: "SOLD",
            occurredAt: "2026-12-02T10:00:00Z",
            recordedBy: "Nomsa",
          }),
          tyreHistoryEntry({
            entryId: "a",
            kind: "RECEIVED",
            occurredAt: "2026-10-01T00:00:00Z",
            backdateReason: "late",
          }),
        ],
      }),
      f,
    );
    expect(items.map((i) => i.id)).toStrictEqual(["b", "a"]);
    expect(items[0]).toMatchObject({
      when: "day:2026-12-02T10:00:00Z",
      title: "Sold",
      recordedBy: "Recorded by Nomsa",
      backdate: null,
      voided: null,
      flagged: null,
      tone: "neutral",
    });
    expect(items[1]).toMatchObject({
      title: "Received",
      recordedBy: null,
      backdate: "Why it was recorded late: late",
    });
  });

  it("1. a receipt names its depot and invoice", () => {
    expect(
      factsFor({ kind: "RECEIVED", depotName: "Johannesburg", invoiceNumber: "INV-1" }),
    ).toStrictEqual(["At Johannesburg", "Invoice INV-1"]);
  });

  it("2. a code recorded says whether it was marked on the sidewall", () => {
    expect(factsFor({ kind: "BRANDED", displayCode: "T-0412", marked: true })).toStrictEqual([
      "Code T-0412",
      "Marked on the sidewall",
    ]);
    expect(factsFor({ kind: "BRANDED", displayCode: "T-0412", marked: false })).toStrictEqual([
      "Code T-0412",
    ]);
  });

  it("3. a fit names where, the tread, the odometer and the mounting", () => {
    const item = itemFor({
      kind: "FITTED",
      fleetNumber: "HZN 123",
      positionCode: "2L",
      treadMm: 16,
      odometerKm: 120000,
      mountOrientation: "MARK_OUTBOARD",
      backdateReason: "job card",
      recordedBy: "Nomsa",
    });
    expect(item.facts).toStrictEqual([
      "HZN 123 position 2L",
      "16.0 mm",
      "Odometer 120,000 km",
      "Mounting: Mark outboard",
    ]);
    expect(item.backdate).toBe("Why it was recorded late: job card");
    expect(item.recordedBy).toBe("Recorded by Nomsa");
  });

  it("4. a rotation names both ends and the closed stretch's distance with its provenance", () => {
    expect(
      factsFor({
        kind: "ROTATED",
        fromFleetNumber: "HZN 123",
        fromPositionCode: "1L",
        fleetNumber: "HZN 123",
        positionCode: "2L",
        treadMm: 18,
        odometerKm: 110000,
        distanceKm: 10000,
        distanceSource: "MEASURED",
      }),
    ).toStrictEqual([
      "HZN 123 position 1L to HZN 123 position 2L",
      "18.0 mm",
      "Odometer 110,000 km",
      "10,000 km (Measured)",
    ]);
  });

  it("5. a removal on a trailer says its distance is unavailable, in the tenant's words for the reason", () => {
    const removal: HistoryEntryOverrides<"REMOVED"> = {
      kind: "REMOVED",
      fleetNumber: "LINK6",
      positionCode: "3",
      treadMm: 3.1,
      odometerKm: null,
      distanceKm: null,
      distanceSource: "UNAVAILABLE",
      removalReason: "worn_to_threshold",
    };
    expect(factsFor(removal, { removalReasonLabels: labels })).toStrictEqual([
      "LINK6 position 3",
      "3.1 mm",
      "Distance: Unavailable",
      "Reason: Worn to threshold",
    ]);
    expect(
      factsFor({ ...removal, removalReason: "puncture" }, { removalReasonLabels: labels }),
    ).toContain("Reason: puncture");
  });

  it("5b. a removal on a horse carries every fact of its kind", () => {
    const item = itemFor(
      {
        kind: "REMOVED",
        fleetNumber: "HZN 123",
        positionCode: "2L",
        treadMm: 6,
        odometerKm: 115000,
        distanceKm: 5000,
        distanceSource: "MEASURED",
        removalReason: "worn_to_threshold",
        backdateReason: "job card",
      },
      { removalReasonLabels: labels },
    );
    expect(item.facts).toStrictEqual([
      "HZN 123 position 2L",
      "6.0 mm",
      "Odometer 115,000 km",
      "5,000 km (Measured)",
      "Reason: Worn to threshold",
    ]);
    expect(item.backdate).toBe("Why it was recorded late: job card");
  });

  it("6. a return to stock names the depot and its back-date reason", () => {
    const item = itemFor({
      kind: "RETURNED_TO_STOCK",
      depotName: "Johannesburg",
      backdateReason: "late",
    });
    expect(item.facts).toStrictEqual(["To Johannesburg"]);
    expect(item.backdate).toBe("Why it was recorded late: late");
  });

  it("6a. a transfer names both depots and its back-date reason", () => {
    const item = itemFor({
      kind: "TRANSFERRED",
      depotName: "Main Store",
      fromDepotName: "Johannesburg",
      backdateReason: "moved on the bakkie",
    });
    expect(item.title).toBe("Transferred");
    expect(item.facts).toStrictEqual(["From Johannesburg to Main Store"]);
    expect(item.backdate).toBe("Why it was recorded late: moved on the bakkie");
  });

  it("6b. a transfer of a tyre with no depot on record names only where it went", () => {
    const item = itemFor({ kind: "TRANSFERRED", depotName: "Johannesburg", fromDepotName: null });
    expect(item.facts).toStrictEqual(["To Johannesburg"]);
    expect(item.backdate).toBeNull();
  });

  it("7. a dispatch names where it went", () => {
    expect(factsFor({ kind: "SENT_FOR_RETREAD", depotName: "Retreader X" })).toStrictEqual([
      "To Retreader X",
    ]);
    expect(
      factsFor({ kind: "SENT_TO_BREAKDOWN_SUPPLIER", depotName: "Retreader X" }),
    ).toStrictEqual(["To Retreader X"]);
  });

  const retreadReturn: HistoryEntryOverrides<"RETREAD_RETURNED"> = {
    kind: "RETREAD_RETURNED",
    depotName: "Retreader X",
    reportReference: "RPT-9",
    previousPatternName: "Pattern A",
    patternName: "Pattern B",
    retreadCost: "2450.00" as Money,
    casingValue: "1200.00" as Money,
    treadMm: 14,
    turnaroundDays: 14,
    retreadCount: 2,
  };

  it("8. a retread return names both patterns, its cost and casing, the new tread and its count", () => {
    expect(factsFor(retreadReturn)).toStrictEqual([
      "From Retreader X",
      "Report RPT-9",
      "Pattern A to Pattern B",
      "Retread cost: R2,450.00",
      "Casing: R1,200.00",
      "New tread 14.0 mm",
      "14 days away",
      "Retread number 2",
    ]);
  });

  it("8a. a return with no outgoing pattern names the one it came back on, and an unrecorded cost is no fact", () => {
    const facts = factsFor({ ...retreadReturn, previousPatternName: null, retreadCost: null });
    expect(facts).toContain("Pattern B");
    expect(facts).not.toContainEqual(expect.stringMatching(/^Retread cost/));
  });

  it("8b. hidden money reads Hidden", () => {
    const facts = factsFor(
      { ...retreadReturn, retreadCost: null, casingValue: null },
      { moneyVisible: false },
    );
    expect(facts).toContain("Retread cost: Hidden");
    expect(facts).toContain("Casing: Hidden");
  });

  const rejected: HistoryEntryOverrides<"SCRAPPED"> = {
    kind: "SCRAPPED",
    casingRejected: true,
    depotName: "Retreader X",
    reportReference: "RPT-R",
    casingValue: "0.00" as Money,
    reason: "casing rejected by retreader",
  };

  it("9a. a rejected casing shows the rejection with its zero", () => {
    expect(factsFor(rejected)).toStrictEqual([
      "Casing rejected by Retreader X",
      "Report RPT-R",
      "Casing: R0.00",
    ]);
  });

  it("9b. a plain scrap carries no casing, and a hidden rejection reads Hidden", () => {
    expect(
      factsFor({ kind: "SCRAPPED", casingRejected: false, reason: "sidewall cut" }),
    ).toStrictEqual(["Reason: sidewall cut"]);
    expect(factsFor({ ...rejected, casingValue: null }, { moneyVisible: false })).toContain(
      "Casing: Hidden",
    );
  });

  it("10. a sale names its reason and proceeds; a loss its reason", () => {
    expect(factsFor({ kind: "SOLD", reason: "sold", proceeds: "950.00" as Money })).toStrictEqual([
      "Reason: sold",
      "Proceeds: R950.00",
    ]);
    expect(factsFor({ kind: "LOST", reason: "missing" })).toStrictEqual(["Reason: missing"]);
  });

  it("11. a kind with no word keeps its code in the title and shows its reason", () => {
    const item = itemFor({ kind: "XYZ" as "LOST", reason: "r" });
    expect(item.title).toBe("Other event (XYZ)");
    expect(item.facts).toStrictEqual(["Reason: r"]);
  });

  const reading: HistoryEntryOverrides<"READING"> = {
    kind: "READING",
    fleetNumber: "T87-H",
    positionCode: "1",
    treadMm: 19.5,
    treadsMm: [20, 19.5, 20.5],
    treadAnatomy: ["OUTER", "CENTRE", "INNER"],
    orientationKnown: true,
    pressureKpa: 820,
    pressureBasis: "COLD",
    damageFlag: true,
    damageType: "cut",
    wearPattern: "shoulder",
    note: "check",
  };

  it("12. a reading gives its whole tread with the lowest marked, the pressure and its basis", () => {
    const item = itemFor(reading);
    expect(item.facts).toStrictEqual([
      "T87-H position 1",
      { treadsMm: [20, 19.5, 20.5], governingIndex: 1, side: "left" },
      "820 kPa, cold",
      "Damage: cut",
      "Wear: shoulder",
      "Note: check",
    ]);
    expect(item.tone).toBe("neutral");
  });

  it.each<[string, HistoryEntryOverrides<"READING">, string | undefined]>([
    ["left", reading, "left"],
    ["right", { ...reading, treadAnatomy: ["INNER", "CENTRE", "OUTER"] }, "right"],
    ["none before the convention", { ...reading, orientationKnown: false }, undefined],
    ["none without the anatomy", { ...reading, treadAnatomy: [] }, undefined],
    [
      "none for an anatomy of no wheel",
      { ...reading, treadAnatomy: ["INNER", "OUTER", "CENTRE"] },
      undefined,
    ],
  ])("12a. the side of a reading comes from its stored anatomy: %s", (_, entry, side) => {
    expect(factsFor(entry)).toContainEqual({
      treadsMm: [20, 19.5, 20.5],
      governingIndex: 1,
      side,
    });
  });

  it("12b. a damage flag with no type is noted, and a missing pressure is said", () => {
    const facts = factsFor({ ...reading, damageType: null, pressureKpa: null });
    expect(facts).toContain("Damage: noted");
    expect(facts).toContain("Pressure not entered");
  });

  it("12c. a reading with no measurement says no tread was entered, never 0.0 mm", () => {
    const facts = factsFor({ ...reading, treadsMm: [], treadMm: null });
    expect(facts).toContain("No tread entered");
    expect(facts).not.toContainEqual(expect.stringContaining("0.0 mm"));
  });

  it("12d. a voided reading says who voided it, when and why, in the warn tone", () => {
    const voided: HistoryEntryOverrides<"READING"> = {
      ...reading,
      inspectionState: "VOIDED",
      voidReason: "wrong unit",
      voidedBy: "Nomsa",
      voidedAt: "2026-12-01T08:05:00Z",
    };
    const item = itemFor(voided);
    expect(item.voided).toBe("Voided by Nomsa on at:2026-12-01T08:05:00Z. Reason: wrong unit.");
    expect(item.tone).toBe("warn");
    expect(itemFor({ ...voided, voidedBy: null }).voided).toBe(
      "Voided on at:2026-12-01T08:05:00Z. Reason: wrong unit.",
    );
  });

  it("12e. a reading capture flagged says the fitment record had another tyre there", () => {
    const item = itemFor({ ...reading, fitmentDiffers: true });
    expect(item.flagged).toBe(
      "When this was submitted, the fitment record had another tyre at this position.",
    );
    expect(item.tone).toBe("warn");
  });
});

describe("tyreSummary", () => {
  const tyre = tyreHistoryRecord().tyre;

  it("13. joins size, brand and pattern, state and status, dropping absent names", () => {
    expect(
      tyreSummary({
        ...tyre,
        sizeName: "315/80R22.5",
        brandName: "Brand",
        patternName: "Pattern",
        state: "IN_STOCK",
        status: "RETREAD",
        retreadCount: 2,
      }),
    ).toBe("315/80R22.5 · Brand Pattern · In stock · Retreaded 2 times");
    expect(tyreSummary({ ...tyre, status: "NEW", retreadCount: 0 })).toBe(
      "315/80R22.5 · Brand Pattern · In stock · New",
    );
    expect(tyreSummary({ ...tyre, brandName: null })).toBe(
      "315/80R22.5 · Pattern · In stock · New",
    );
    expect(tyreSummary({ ...tyre, sizeName: null, brandName: null, patternName: null })).toBe(
      "In stock · New",
    );
  });
});
