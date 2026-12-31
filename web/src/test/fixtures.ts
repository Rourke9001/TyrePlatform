import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, type RenderResult } from "@testing-library/react";
import { createElement, type ReactElement } from "react";
import { MemoryRouter } from "react-router";
import { vi } from "vitest";

import { ActorContext, type ActorState, type AuthFailure } from "../auth/actorContext";
import type { OnboardingProgress } from "../api/vehicles";
import type { Me } from "../auth/me";
import { PageReads } from "../office/PageReads";
import type {
  FitmentHistoryRow,
  LastReading,
  OpenFitment,
  ReadingFinding,
  Unit,
  UnitPosition,
} from "../api/units";
import type {
  DashboardBody,
  ExceptionRow,
  ForecastSummary,
  InflationCompliance,
  SpareMeasured,
  SpareRow,
  TreadRead,
  TyreAtRisk,
} from "../api/dashboard";
import type { ExceptionRecord } from "../api/exceptions";
import type { OutboxEntry } from "../capture/outbox";
import type { SubmitPayload } from "../capture/payload";
import type { PhotoRow } from "../capture/photoQueue";
import type { InspectionDetail, InspectionReading, UnitInspection } from "../api/inspections";
import type { Money } from "../api/money";
import type { CaptureContext } from "../capture/captureContext";
import type { HistoryEntryOf, Tyre, TyreHistoryEntry, TyreHistoryRecord } from "../api/tyres";

export function testQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { networkMode: "offlineFirst", retry: false, retryDelay: 0 } },
  });
}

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

export const LATE_EVENING_UTC_NEXT_DAY_IN_JOHANNESBURG = {
  instant: "2026-08-01T22:30:00Z",
  tenantDay: "02 Aug 2026",
};

export const LOADING_ACTOR: ActorState = { status: "loading" };

export function signedInAs(overrides: Partial<Me> = {}): ActorState {
  return { status: "signed-in", actor: me(overrides) };
}

export function signInFailed(failure: AuthFailure = null): ActorState {
  return { status: "failed", failure };
}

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
  const page = createElement(PageReads, null, ui);
  const content = withRouter ? createElement(MemoryRouter, { initialEntries }, page) : page;
  return render(
    createElement(
      ActorContext.Provider,
      { value: signedInAs({ capabilities, ...actor }) },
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

export function respondNoContent(): Response {
  return new Response(null, { status: 204 });
}

export function sentBody(call: number): unknown {
  const init = vi.mocked(fetch).mock.calls[call][1];
  if (typeof init?.body !== "string") {
    throw new Error(`call ${call} did not send a string body`);
  }
  return JSON.parse(init.body);
}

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

export function lastReading(overrides: Partial<LastReading> = {}): LastReading {
  return {
    inspectionId: "i0",
    readingId: "r0",
    submittedAt: "2026-11-16T08:00:00Z",
    severity: null,
    findings: [],
    treadsMm: [6, 5.5, 5],
    treadAnatomy: ["OUTER", "CENTRE", "INNER"],
    orientationKnown: true,
    governingIndex: 2,
    ...overrides,
  };
}

export function readingFinding(overrides: Partial<ReadingFinding> = {}): ReadingFinding {
  return {
    ruleCode: "FR-EXC-020",
    ruleName: "Tread below removal threshold",
    severity: "CRITICAL",
    measureMm: 5,
    measurePct: null,
    closedByHand: false,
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
    homeDepotName: null,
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
    photoAsked: false,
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

export function requestedUrl(input: RequestInfo | URL): string {
  if (typeof input !== "string") {
    throw new Error("fetch was called with something other than a path string");
  }
  return input;
}

export const INFLATION_PERIOD = {
  judgedAt: "PERIOD",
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
} satisfies InflationCompliance;

export const FORECAST_DUE = {
  horizonDays: 30,
  from: "2026-09-22",
  unavailable: null,
  judgedAt: "TODAY",
  dueCount: 10,
} satisfies ForecastSummary;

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
      judgedAt: "TODAY",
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
    inflationCompliance: INFLATION_PERIOD,
    treadDistribution: [
      {
        keyName: null,
        bandOrdinal: 1,
        lowerMm: 0,
        upperExclusiveMm: 5,
        tyreCount: 10,
        pctOfGroup: 37.04,
      },
      {
        keyName: null,
        bandOrdinal: 2,
        lowerMm: 5,
        upperExclusiveMm: 8,
        tyreCount: 6,
        pctOfGroup: 22.22,
      },
      {
        keyName: null,
        bandOrdinal: 3,
        lowerMm: 8,
        upperExclusiveMm: 11,
        tyreCount: 2,
        pctOfGroup: 7.41,
      },
      {
        keyName: null,
        bandOrdinal: 4,
        lowerMm: 11,
        upperExclusiveMm: 14,
        tyreCount: 7,
        pctOfGroup: 25.93,
      },
      {
        keyName: null,
        bandOrdinal: 5,
        lowerMm: 14,
        upperExclusiveMm: null,
        tyreCount: 2,
        pctOfGroup: 7.41,
      },
    ],
    removalForecast: FORECAST_DUE,
    treadJudgedAt: "TODAY",
    irregularWear: {
      judgedAt: "LATEST_READING",
      ruleCode: "FR-EXC-035",
      spreadWarnMm: 4,
      running: 5,
      spare: 1,
    },
    ...overrides,
  };
}

export function onboardingProgress(
  overrides: Partial<OnboardingProgress> = {},
): OnboardingProgress {
  return { unitCount: 2, positionsExpected: 20, tyresFitted: 17, pctFitted: 85, ...overrides };
}

export function exceptionRow(
  overrides: Partial<ExceptionRow> & { subjectId: string },
): ExceptionRow {
  return {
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
    depotId: "d1",
    axleClass: "DRIVE",
    positionCode: "7",
    positionCode2: null,
    isSpare: false,
    tyreId: "t1",
    tyreId2: null,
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

type Overrides<T, Dated, Undated> = Partial<Omit<T, keyof Dated>> & (Partial<Dated> | Undated);

export function atRiskTyre(
  overrides: Overrides<
    TyreAtRisk,
    Extract<TreadRead, { readAt: string }>,
    Extract<TreadRead, { readAt: null }>
  > & { tyreId: string },
): TyreAtRisk {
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

export function spareRow(
  overrides: Overrides<
    SpareRow,
    Extract<SpareMeasured, { lastMeasuredAt: string }>,
    Extract<SpareMeasured, { lastMeasuredAt: null }>
  > & { tyreId: string },
): SpareRow {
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

export function captureContext(overrides: Partial<CaptureContext> = {}): CaptureContext {
  return {
    vehicleId: "v1",
    fleetNumber: "BAC039SP",
    registration: "BAC039SP",
    unitKind: "HORSE",
    lastOdometerKm: 412180,
    lastOdometerAt: "2026-08-19T06:00:00Z",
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
      wearRateAlertMultiple: 3,
      removalThresholdMm: 4,
      captureSpares: true,
    },
    cohortWearRateMmPerMonth: { "STEER:FIXED": 0.8 },
    ...overrides,
  };
}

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
    photoOwed: [],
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

export function heldInspection(
  clientUuid: string,
  {
    payload,
    ...over
  }: Partial<Omit<OutboxEntry, "clientUuid" | "payload">> & {
    payload?: Partial<Omit<SubmitPayload, "client_uuid">>;
  } = {},
): OutboxEntry {
  return {
    clientUuid,
    state: "queued",
    payload: {
      vehicle_id: "v1",
      combination_id: null,
      observed_member_vehicle_ids: [],
      task_id: null,
      started_at: "2026-12-07T07:55:00.000Z",
      submitted_at: "2026-12-07T08:00:00.000Z",
      odometer_km: null,
      duration_seconds: 300,
      completeness_pct: 100,
      comment: null,
      defect_report: null,
      device_id: "device-1",
      app_version: "test",
      readings: [],
      warnings: [],
      absent_spares: [],
      ...payload,
      client_uuid: clientUuid,
    },
    queuedAt: Date.now(),
    attempts: 0,
    nextAttemptAt: Date.now() + 3_600_000,
    lastStatus: null,
    lastCode: null,
    fleetNumber: null,
    driverSubject: "oid-driver-1",
    legacy: false,
    ...over,
  };
}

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
    ...over,
  };
}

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

export function jpegResponse(): Response {
  return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), {
    status: 200,
    headers: { "Content-Type": "image/jpeg" },
  });
}

type HistoryOverrides<E> = E extends TyreHistoryEntry ? Partial<E> & Pick<E, "kind"> : never;
export type HistoryEntryOverrides<K extends TyreHistoryEntry["kind"] = TyreHistoryEntry["kind"]> =
  HistoryOverrides<HistoryEntryOf<K>>;

export function tyreHistoryEntry(o: HistoryEntryOverrides & { entryId: string }): TyreHistoryEntry {
  const everyFact = {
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
  };
  return { ...everyFact, ...o };
}

export function registerTyre(o: Partial<Tyre> = {}): Tyre {
  return {
    id: "t1",
    displayCode: "POS1",
    state: "IN_STOCK",
    disposals: ["SCRAPPED", "LOST"],
    status: "OK",
    retreadCount: 0,
    sizeName: "295/80R22.5",
    brandName: "Bridgestone",
    patternName: "R150",
    receivedDate: "2026-01-05",
    awaitingCost: false,
    purchasePrice: "1200.00" as Money,
    randPerMm: "150.25" as Money,
    casingValue: "800.00" as Money,
    costSource: "INVOICE",
    rateBasis: "INVOICE",
    casingBasis: "ACTUAL",
    receiptId: null,
    codePending: false,
    depotId: null,
    depotName: null,
    ...o,
  };
}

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
