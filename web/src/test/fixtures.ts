import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, type RenderResult } from "@testing-library/react";
import { createElement, type ReactElement } from "react";
import { MemoryRouter } from "react-router";
import { vi } from "vitest";

import { ActorContext } from "../auth/actorContext";
import type { Me } from "../auth/me";
import type { FitmentHistoryRow, OpenFitment, Unit, UnitPosition } from "../api/units";
import type { DashboardBody, ExceptionRow, SpareRow, TyreAtRisk } from "../api/dashboard";
import type { ExceptionRecord } from "../api/exceptions";
import type { PhotoRow } from "../capture/photoQueue";
import type { InspectionDetail, InspectionReading, UnitInspection } from "../api/inspections";
import type { Money } from "../api/money";
import type { CaptureContext } from "../capture/captureContext";
import type { TyreHistoryEntry, TyreHistoryRecord } from "../api/tyres";

// The default retries a failed request three times with backoff, which
// would schedule timers that outlive the test body. A query that sets its own
// retry (captureContextQuery) still retries, so its delay is zero here.
export function testQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
}

// The one construction site for a test actor: when Me gains a field, tsc
// fails here, not silently in every test file (docs/lessons.md, 31 Aug 2026).
export function me(overrides: Partial<Me> = {}): Me {
  return {
    userId: "u0",
    displayName: "Test",
    role: "CONTROLLER",
    capabilities: [],
    depots: [],
    scope: "TENANT",
    timezone: "Africa/Johannesburg",
    displayCodePolicy: "FREE",
    tenantId: "t0",
    currency: "ZAR",
    pressureUnit: "KPA",
    distanceUnit: "KM",
    ...overrides,
  };
}

// The shared shape behind the per-screen render helpers this replaces:
// ActorContext + QueryClientProvider, with a Router only when the component
// under test needs one (TYRE-260 dedup).
export function renderWithActor(
  ui: ReactElement,
  options: {
    capabilities?: string[];
    withRouter?: boolean;
    initialEntries?: string[];
    actor?: Partial<Me>;
    client?: QueryClient;
  } = {},
): RenderResult {
  const {
    capabilities = [],
    withRouter = false,
    initialEntries,
    actor = {},
    client = testQueryClient(),
  } = options;
  const content = withRouter ? createElement(MemoryRouter, { initialEntries }, ui) : ui;
  return render(
    createElement(
      ActorContext.Provider,
      { value: { actor: me({ capabilities, ...actor }), settled: true } },
      createElement(QueryClientProvider, { client }, content),
    ),
  );
}

export function respond(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// The narrowing throws rather than casts: RequestInit.body is BodyInit, and
// String() on a Blob or FormData yields "[object Object]", which would make
// a JSON assertion pass while testing nothing (docs/lessons.md, 31 Aug 2026).
export function sentBody(call: number): unknown {
  const init = vi.mocked(fetch).mock.calls[call][1];
  if (typeof init?.body !== "string") {
    throw new Error(`call ${call} did not send a string body`);
  }
  return JSON.parse(init.body);
}

// The unit surface's construction sites, for the reason me() is one: a
// field the server adds must fail tsc in one place, not pass silently in
// half a dozen (docs/lessons.md, 31 Aug 2026).
export function openFitment(overrides: Partial<OpenFitment> = {}): OpenFitment {
  return {
    fitmentId: "f1",
    tyreId: "t1",
    displayCode: "TY001",
    fittedAt: "2026-08-01T06:00:00Z",
    fittedOdometer: 100000,
    fittedTreadMm: "14.5",
    mountOrientation: "MARK_OUTBOARD",
    tyreStatus: "OK",
    retreadCount: 0,
    sizeName: "295/80R22.5",
    lastTreadMm: "12.0",
    lastTreadSource: "READING",
    lastTreadAgeDays: 3,
    lastReading: null,
    ...overrides,
  };
}

export function unitPosition(overrides: Partial<UnitPosition> & { id: string }): UnitPosition {
  return {
    code: "POS1",
    sequence: 1,
    axleNumber: 1,
    axleClass: "STEER",
    side: "LEFT",
    slot: "SINGLE",
    isSpare: false,
    fitment: null,
    ...overrides,
  };
}

export function unit(overrides: Partial<Unit> = {}): Unit {
  return {
    id: "u1",
    fleetNumber: "HORSE-1",
    registration: "SBX001GP",
    description: null,
    bodyType: null,
    unitDescriptor: null,
    unitKind: "HORSE",
    status: "ACTIVE",
    configurationId: "c1",
    configurationName: "6x4 horse",
    homeDepotId: null,
    operatingGroupId: null,
    operatingGroupName: null,
    tyresFitted: null,
    positionsExpected: null,
    tags: [],
    hasHistory: false,
    removalReasons: ["Worn out", "Damaged"],
    removalReasonLabels: {},
    hasOdometer: true,
    latestOdometer: null,
    positions: [],
    ...overrides,
  };
}

// A unit's inspections (TYRE-325): the one construction site per wire type,
// for the reason me() is one.
export function unitInspection(
  overrides: Partial<UnitInspection> & { inspectionId: string },
): UnitInspection {
  return {
    fleetNumber: "HORSE-1",
    state: "SYNCED",
    latest: true,
    voidReason: null,
    voidedBy: null,
    voidedAt: null,
    startedAt: "2026-11-20T08:00:00Z",
    submittedAt: "2026-11-20T08:03:00Z",
    receivedAt: "2026-11-20T08:03:05Z",
    ageDays: 3,
    driver: { id: "d1", displayName: "Melusi" },
    addressedHere: true,
    addressedUnit: { fleetNumber: "HORSE-1", vehicleId: "u1" },
    odometerKm: 412300,
    odometerOnRecord: true,
    comment: null,
    defectReport: null,
    positionsRead: 10,
    warningCount: 0,
    ...overrides,
  };
}

export function inspectionReading(
  overrides: Partial<InspectionReading> & { positionId: string },
): InspectionReading {
  return {
    readingId: `r-${overrides.positionId}`,
    positionCode: "POS1",
    sequence: 1,
    axleNumber: 1,
    axleClass: "STEER",
    side: "LEFT",
    slot: "SINGLE",
    isSpare: false,
    tyreId: "t1",
    displayCode: "TY001",
    governingTreadMm: 4,
    treadsMm: [5, 4, 4],
    treadAnatomy: ["OUTER", "CENTRE", "INNER"],
    orientationKnown: true,
    governingIndex: 1,
    pressureKpa: 780,
    pressureBasis: "COLD",
    targetKpa: 800,
    damageFlag: false,
    damageType: null,
    wearPattern: null,
    note: null,
    photos: [],
    ...overrides,
  };
}

export function inspectionDetail(overrides: Partial<InspectionDetail> = {}): InspectionDetail {
  return {
    inspection: unitInspection({ inspectionId: "i1" }),
    units: [{ fleetNumber: "HORSE-1", vehicleId: "u1", inScope: true, addressed: true }],
    readings: [],
    absentSpares: [],
    warnings: [],
    ...overrides,
  };
}

export function fitmentRow(
  overrides: Partial<FitmentHistoryRow> & { fitmentId: string },
): FitmentHistoryRow {
  return {
    tyreId: "t1",
    displayCode: "TY001",
    positionCode: "POS1",
    fittedAt: "2026-08-01T06:00:00Z",
    removedAt: "2026-08-20T06:00:00Z",
    fittedOdometer: 100000,
    removedOdometer: 112000,
    fittedTreadMm: "14.5",
    removedTreadMm: "9.0",
    fittedAgeDays: 30,
    removedAgeDays: 10,
    removalReason: "Worn out",
    distanceKm: 12000,
    distanceSource: "MEASURED",
    mountOrientation: "MARK_OUTBOARD",
    ...overrides,
  };
}

// fetch takes RequestInfo | URL; String() on a Request/URL yields text a
// path assertion could match by accident, so the shape is checked, not
// coerced (docs/lessons.md, 31 Aug 2026).
export function requestedUrl(input: RequestInfo | URL): string {
  if (typeof input !== "string") {
    throw new Error("fetch was called with something other than a path string");
  }
  return input;
}

// U40: for whole and half millimetre bounds the wire's bandLabel equals the
// bounds' words (app.tread_band_list, 000073), so a test that proves
// bandLabel is not rendered needs one that differs.
export function withSentinelBandLabels(body: DashboardBody): DashboardBody {
  return {
    ...body,
    treadDistribution: body.treadDistribution.map((b) => ({
      ...b,
      bandLabel: `wire label ${b.bandOrdinal}`,
    })),
  };
}

// The dashboard's one construction site (docs/lessons.md, 31 Aug 2026).
// Every default is the BAC fixture's own answer, the figures
// dashboard_test.go pins, so a test that passes here passes on the wire's
// shape.
export function dashboardBody(overrides: Partial<DashboardBody> = {}): DashboardBody {
  return {
    asAt: "2026-09-22T07:10:45.563568Z",
    moneyVisible: true,
    scope: { level: "TENANT", depotCount: 0, depot: null },
    valueAtRisk: {
      judgedAt: "TODAY",
      running: {
        tyreCount: 9,
        actualCount: 0,
        estimatedOrAuditCount: 9,
        auditCount: 9,
        unvaluedCount: 0,
        casingValueAtRisk: "16537.50" as Money,
      },
      spare: {
        tyreCount: 1,
        actualCount: 0,
        estimatedOrAuditCount: 1,
        auditCount: 1,
        unvaluedCount: 0,
        casingValueAtRisk: "1837.50" as Money,
      },
    },
    estate: {
      level: "TENANT",
      keyName: null,
      locationClass: "ALL",
      tyreCount: 27,
      actualCount: 27,
      estimatedCount: 0,
      unvaluedCount: 0,
      casingUnvaluedCount: 0,
      casingActualCount: 0,
      casingEstimatedCount: 0,
      casingAuditCount: 27,
      treadValue: "20571.00" as Money,
      casingValue: "49612.50" as Money,
      totalValue: "70183.50" as Money,
    },
    exceptions: {
      judgedAt: "SUBMITTED_AT",
      open: 19,
      urgent: 11,
      total: 19,
      bySeverity: { CRITICAL: 11, WARNING: 8 },
      byRule: [
        {
          ruleCode: "FR-EXC-021",
          ruleName: "Tread approaching threshold",
          severity: "WARNING",
          open: 1,
          total: 1,
        },
        {
          ruleCode: "FR-EXC-035",
          ruleName: "Irregular wear across the tread",
          severity: "WARNING",
          open: 6,
          total: 6,
        },
        {
          ruleCode: "FR-EXC-036",
          ruleName: "Dual-mate mismatch",
          severity: "WARNING",
          open: 1,
          total: 1,
        },
        {
          ruleCode: "FR-EXC-020",
          ruleName: "Tread below removal threshold",
          severity: "CRITICAL",
          open: 9,
          total: 9,
        },
        {
          ruleCode: "FR-EXC-022",
          ruleName: "Pressure dangerously under",
          severity: "CRITICAL",
          open: 1,
          total: 1,
        },
        {
          ruleCode: "FR-EXC-038",
          ruleName: "Spare below removal threshold",
          severity: "CRITICAL",
          open: 1,
          total: 1,
        },
      ],
      rulesConfigured: 9,
    },
    belowThreshold: { judgedAt: "TODAY", running: 9, spare: 1 },
    units: {
      judgedAt: "TENANT_TODAY",
      total: 3,
      scheduled: 0,
      covered: 0,
      unscheduled: 3,
      stale: 3,
      staleUnknown: 0,
    },
    overdueTasks: 0,
    pendingCompositionReports: 0,
    inflationCompliance: {
      from: "2026-08-24",
      to: "2026-09-23",
      windowDays: 30,
      unavailable: null,
      bands: [
        {
          bandOrdinal: 1,
          bandKey: "dangerously_under",
          readingCount: 0,
          tyreCount: 0,
          pctOfClassified: null,
          coldCount: 0,
          hotCount: 0,
          unknownCount: 0,
          totalReadings: 0,
          totalTyres: 0,
          unclassifiedCount: 0,
        },
        {
          bandOrdinal: 2,
          bandKey: "under",
          readingCount: 0,
          tyreCount: 0,
          pctOfClassified: null,
          coldCount: 0,
          hotCount: 0,
          unknownCount: 0,
          totalReadings: 0,
          totalTyres: 0,
          unclassifiedCount: 0,
        },
        {
          bandOrdinal: 3,
          bandKey: "correct",
          readingCount: 0,
          tyreCount: 0,
          pctOfClassified: null,
          coldCount: 0,
          hotCount: 0,
          unknownCount: 0,
          totalReadings: 0,
          totalTyres: 0,
          unclassifiedCount: 0,
        },
        {
          bandOrdinal: 4,
          bandKey: "over",
          readingCount: 0,
          tyreCount: 0,
          pctOfClassified: null,
          coldCount: 0,
          hotCount: 0,
          unknownCount: 0,
          totalReadings: 0,
          totalTyres: 0,
          unclassifiedCount: 0,
        },
        {
          bandOrdinal: 5,
          bandKey: "dangerously_over",
          readingCount: 0,
          tyreCount: 0,
          pctOfClassified: null,
          coldCount: 0,
          hotCount: 0,
          unknownCount: 0,
          totalReadings: 0,
          totalTyres: 0,
          unclassifiedCount: 0,
        },
      ],
    },
    treadDistribution: [
      {
        keyName: null,
        bandOrdinal: 1,
        bandLabel: "0 to under 5 mm",
        lowerMm: 0,
        upperExclusiveMm: 5,
        tyreCount: 10,
        pctOfGroup: 37.04,
      },
      {
        keyName: null,
        bandOrdinal: 2,
        bandLabel: "5 to under 8 mm",
        lowerMm: 5,
        upperExclusiveMm: 8,
        tyreCount: 6,
        pctOfGroup: 22.22,
      },
      {
        keyName: null,
        bandOrdinal: 3,
        bandLabel: "8 to under 11 mm",
        lowerMm: 8,
        upperExclusiveMm: 11,
        tyreCount: 2,
        pctOfGroup: 7.41,
      },
      {
        keyName: null,
        bandOrdinal: 4,
        bandLabel: "11 to under 14 mm",
        lowerMm: 11,
        upperExclusiveMm: 14,
        tyreCount: 7,
        pctOfGroup: 25.93,
      },
      {
        keyName: null,
        bandOrdinal: 5,
        bandLabel: "14 mm and over",
        lowerMm: 14,
        upperExclusiveMm: null,
        tyreCount: 2,
        pctOfGroup: 7.41,
      },
    ],
    removalForecast: {
      horizonDays: 30,
      from: "2026-09-22",
      unavailable: null,
      judgedAt: "TODAY",
      dueCount: 10,
    },
    irregularWear: { judgedAt: "LATEST_READING", spreadWarnMm: 4, running: 5, spare: 1 },
    ...overrides,
  };
}

export function exceptionRow(
  overrides: Partial<ExceptionRow> & { subjectId: string },
): ExceptionRow {
  return {
    // One record per subject unless a test names another id (TYRE-243 D7).
    id: `x-${overrides.subjectId}`,
    ruleCode: "FR-EXC-020",
    ruleName: "Tread below removal threshold",
    severity: "CRITICAL",
    urgent: true,
    state: "RAISED",
    open: true,
    subjectType: "TYRE",
    vehicleId: "v1",
    fleetNumber: "HORSE",
    unitLabel: "Truck tractor 6x4",
    // Every row in the BAC response carries a depot.
    depotId: "d1",
    axleClass: "DRIVE",
    positionCode: "7",
    positionCode2: null,
    isSpare: false,
    tyreId: "t1",
    displayCode: "2102BAC7",
    inspectionId: "i1",
    observedAt: "2026-07-23T05:46:30Z",
    observedAgeDays: 90,
    measureMm: 1,
    measurePct: null,
    thresholdMm: 4,
    thresholdPct: null,
    detail: {},
    raisedAt: "2026-07-23T05:47:00Z",
    assigneeId: null,
    assigneeName: null,
    acknowledgedAt: null,
    actionedAt: null,
    closedAt: null,
    ...overrides,
  };
}

// Every default follows the BAC at-risk response, where each tyre carries
// a READING source and a depot.
export function atRiskTyre(overrides: Partial<TyreAtRisk> & { tyreId: string }): TyreAtRisk {
  return {
    displayCode: "2102BAC7",
    vehicleId: "v1",
    fleetNumber: "HORSE",
    depotId: "d1",
    positionCode: "7",
    isSpare: false,
    currentTreadMm: 1,
    removalThresholdMm: 4,
    treadSource: "READING",
    readAt: "2026-07-23T05:46:30Z",
    treadAgeDays: 90,
    casingValue: "1837.50" as Money,
    casingBasis: "AUDIT",
    ...overrides,
  };
}

export function spareRow(overrides: Partial<SpareRow> & { tyreId: string }): SpareRow {
  return {
    displayCode: "2102BACS",
    vehicleId: "v12",
    fleetNumber: "LINK12",
    positionCode: "S",
    receivedDate: "2024-03-01",
    ageDays: 935,
    lastMeasuredAt: "2026-07-23T05:46:30Z",
    measuredSource: "READING",
    daysSinceMeasured: 61,
    currentTreadMm: 2,
    ...overrides,
  };
}

// The one construction site for a capture context, for the reason me() is one:
// a field the wire gains must fail tsc here. One position, so a flow reaches
// review in a handful of clicks.
export function captureContext(overrides: Partial<CaptureContext> = {}): CaptureContext {
  return {
    vehicleId: "v1",
    fleetNumber: "BAC039SP",
    registration: "BAC039SP",
    unitKind: "HORSE",
    lastOdometerKm: 412180,
    lastOdometerAt: "2026-08-19T06:00:00Z",
    averageDailyKm: null,
    combination: null,
    positions: [
      {
        id: "p1",
        vehicleId: "v1",
        code: "1",
        sequence: 1,
        axleClass: "STEER",
        axleType: "FIXED",
        side: "LEFT",
        axleNumber: 1,
        isSpare: false,
        unitLabel: "Horse",
        tyreId: "ty1",
        tyreCode: "BAC-04217",
        previousGoverningMm: 14,
        previousReadingAt: "2026-07-23T06:00:00Z",
        fitmentSincePrevious: false,
        targetKpa: 800,
        warnUnderPct: 10,
        criticalUnderPct: 20,
        warnOverPct: 10,
        criticalOverPct: 20,
      },
    ],
    config: {
      treadReadingCount: 3,
      treadGranularityMm: 1.0,
      widthSpreadWarnMm: 4,
      odometerMaxDailyKm: 1600,
      wearRateAlertMultiple: 3,
      removalThresholdMm: 4,
      captureSpares: true,
    },
    cohortWearRateMmPerMonth: { "STEER:FIXED": 0.8 },
    ...overrides,
  };
}

// One exception record as GET /api/exceptions/{id} answers it (TYRE-243 D7):
// open, raised by the system from the sheet it was last seen on.
export function exceptionRecord(
  overrides: Omit<Partial<ExceptionRecord>, "exception"> & {
    exception?: Partial<ExceptionRow>;
  } = {},
): ExceptionRecord {
  const { exception, ...rest } = overrides;
  return {
    exception: exceptionRow({ subjectId: "t1", id: "r1", ...exception }),
    raisedInspectionId: "i1",
    raisedInspectionAt: "2026-07-23T05:46:30Z",
    actionNote: null,
    resolutionNote: null,
    closedById: null,
    closedByName: null,
    closedBecause: null,
    resolvingEventId: null,
    resolvingEventType: null,
    resolvingEventAt: null,
    resolvingInspectionId: null,
    resolvingInspectionAt: null,
    moves: [],
    assignees: null,
    photos: [],
    timeline: [
      {
        at: "2026-07-23T05:47:00Z",
        actorId: null,
        actorName: null,
        stateBefore: null,
        stateAfter: "RAISED",
        assigneeBeforeName: null,
        assigneeAfterId: null,
        assigneeAfterName: null,
        note: null,
        closedBecause: null,
        inspectionId: "i1",
        inspectionAt: "2026-07-23T05:46:30Z",
      },
    ],
    ...rest,
  };
}

// A photograph row as the phone's queue holds one (TYRE-152), not yet due,
// so a mount flush leaves it where the test put it.
export function heldPhoto(over: Partial<PhotoRow> = {}): PhotoRow {
  return {
    clientUuid: crypto.randomUUID(),
    inspectionClientUuid: "insp-1",
    vehicleId: "v1",
    positionId: "p1",
    capturedAt: "2026-12-07T08:00:00.000Z",
    bytes: new Uint8Array([0xff, 0xd8, 0xff]).buffer,
    sizeBytes: 3,
    fleetNumber: null,
    driverSubject: "oid-driver-1",
    legacy: false,
    state: "held",
    addedAt: 1,
    attempts: 0,
    nextAttemptAt: Date.now() + 3_600_000,
    lastStatus: null,
    lastCode: null,
    lastError: null,
    ...over,
  };
}

// jsdom has no object URLs. Each call makes a distinct one, so a test can
// tell which blob a source came from and which were revoked.
export function stubObjectUrls(): {
  create: ReturnType<typeof vi.fn<(blob: Blob) => string>>;
  revoke: ReturnType<typeof vi.fn<(url: string) => void>>;
} {
  let made = 0;
  const create = vi.fn<(blob: Blob) => string>(() => `blob:test/${String(++made)}`);
  const revoke = vi.fn<(url: string) => void>();
  Object.defineProperty(URL, "createObjectURL", {
    value: create,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    value: revoke,
    configurable: true,
    writable: true,
  });
  return { create, revoke };
}

// A photograph's bytes as GET /api/photos/{id} streams them.
export function jpegResponse(): Response {
  return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), {
    status: 200,
    headers: { "Content-Type": "image/jpeg" },
  });
}

// One history entry as GET /api/tyres/{id}/history answers it (TYRE-287):
// every fact absent unless the test names it.
export function tyreHistoryEntry(
  o: Partial<TyreHistoryEntry> & { entryId: string; kind: string },
): TyreHistoryEntry {
  return {
    occurredAt: "2026-11-12T08:00:00Z",
    recordedAt: "2026-11-12T08:00:00Z",
    recordedBy: null,
    depotName: null,
    fromDepotName: null,
    invoiceNumber: null,
    displayCode: null,
    marked: false,
    fleetNumber: null,
    positionCode: null,
    fromFleetNumber: null,
    fromPositionCode: null,
    treadMm: null,
    odometerKm: null,
    distanceKm: null,
    distanceSource: null,
    mountOrientation: null,
    removalReason: null,
    reason: null,
    backdateReason: null,
    reportReference: null,
    retreadCost: null,
    casingValue: null,
    turnaroundDays: null,
    previousPatternName: null,
    patternName: null,
    retreadCount: null,
    casingRejected: false,
    proceeds: null,
    inspectionId: null,
    inspectionState: null,
    treadsMm: [],
    treadAnatomy: [],
    orientationKnown: null,
    pressureKpa: null,
    pressureBasis: null,
    damageFlag: false,
    damageType: null,
    wearPattern: null,
    note: null,
    voidReason: null,
    voidedBy: null,
    voidedAt: null,
    fitmentDiffers: false,
    ...o,
  };
}

// A new tyre in stock with money shown and nothing recorded yet.
export function tyreHistoryRecord(o: Partial<TyreHistoryRecord> = {}): TyreHistoryRecord {
  return {
    tyre: {
      id: "t1",
      displayCode: "T-0412",
      sizeName: "315/80R22.5",
      brandName: "Brand",
      patternName: "Pattern",
      state: "IN_STOCK",
      status: "NEW",
      retreadCount: 0,
    },
    moneyVisible: true,
    removalReasonLabels: {},
    entries: [],
    ...o,
  };
}
