import { apiGet } from "./client";
import type { Money } from "./money";

interface Scope {
  level: string;
  depotCount: number;
  depot: string | null;
}

export interface AtRiskClass {
  tyreCount: number;
  actualCount: number;
  estimatedOrAuditCount: number;
  auditCount: number;
  unvaluedCount: number;
  casingValueAtRisk: Money | null;
}

export interface ValueAtRisk {
  judgedAt: string;
  running: AtRiskClass;
  spare: AtRiskClass;
}

export interface EstateRow {
  judgedAt: string;
  level: string;
  keyName: string | null;
  locationClass: string;
  tyreCount: number;
  actualCount: number;
  estimatedCount: number;
  unvaluedCount: number;
  casingUnvaluedCount: number;
  casingActualCount: number;
  casingEstimatedCount: number;
  casingAuditCount: number;
  treadValue: Money | null;
  casingValue: Money | null;
  totalValue: Money | null;
}

interface RuleCount {
  ruleCode: string;
  ruleName: string;
  severity: string;
  open: number;
  total: number;
}

interface ExceptionSummary {
  judgedAt: string;
  open: number;
  urgent: number;
  total: number;
  bySeverity: Record<string, number>;
  byRule: RuleCount[];
  rulesConfigured: number;
}

export interface BelowThreshold {
  judgedAt: string;
  running: number;
  spare: number;
}

interface UnitStatusSummary {
  judgedAt: string;
  total: number;
  scheduled: number;
  covered: number;
  unscheduled: number;
  stale: number;
  staleUnknown: number;
}

export interface InflationBand {
  bandOrdinal: number;
  bandKey: string;
  readingCount: number;
  tyreCount: number;
  pctOfClassified: number | null;
  coldCount: number;
  hotCount: number;
  unknownCount: number;
  totalReadings: number;
  totalTyres: number;
  unclassifiedCount: number;
}

export type InflationCompliance = { judgedAt: string } & (
  | {
      from: string;
      to: string;
      windowDays: number | null;
      unavailable: null;
      bands: InflationBand[];
    }
  | { from: null; to: null; windowDays: null; unavailable: string; bands: InflationBand[] }
);

export interface TreadBand {
  bandOrdinal: number;
  lowerMm: number;
  upperExclusiveMm: number | null;
  tyreCount: number;
  pctOfGroup: number;
  keyName: string | null;
}

export type ForecastSummary = { from: string; judgedAt: string } & (
  | { horizonDays: number; dueCount: number; unavailable: null }
  | { horizonDays: null; dueCount: null; unavailable: string }
);

interface IrregularWearSummary {
  judgedAt: string;
  ruleCode: string;
  spreadWarnMm: number | null;
  running: number;
  spare: number;
}

export interface DashboardBody {
  asAt: string;
  moneyVisible: boolean;
  scope: Scope;
  valueAtRisk: ValueAtRisk;
  estate: EstateRow;
  exceptions: ExceptionSummary;
  belowThreshold: BelowThreshold;
  units: UnitStatusSummary;
  overdueTasks: number;
  pendingCompositionReports: number;
  inflationCompliance: InflationCompliance;
  treadDistribution: TreadBand[];
  treadJudgedAt: string;
  removalForecast: ForecastSummary;
  irregularWear: IrregularWearSummary;
}

export interface DashboardParams {
  depot?: string;
  from?: string;
  to?: string;
}

export interface ExceptionRow {
  id: string;
  ruleCode: string;
  ruleName: string;
  severity: string;
  urgent: boolean;
  state: string;
  open: boolean;
  subjectType: string;
  subjectId: string;
  vehicleId: string;
  fleetNumber: string;
  unitLabel: string | null;
  depotId: string | null;
  axleClass: string | null;
  positionCode: string | null;
  positionCode2: string | null;
  isSpare: boolean;
  tyreId: string | null;
  tyreId2: string | null;
  displayCode: string | null;
  inspectionId: string;
  observedAt: string;
  observedAgeDays: number;
  measureMm: number | null;
  measurePct: number | null;
  thresholdMm: number | null;
  thresholdPct: number | null;
  detail: unknown;
  raisedAt: string;
  assigneeId: string | null;
  assigneeName: string | null;
  acknowledgedAt: string | null;
  actionedAt: string | null;
  closedAt: string | null;
}

export interface ExceptionsBody {
  scope: Scope;
  judgedAt: string;
  exceptions: ExceptionRow[];
}

export interface ExceptionsParams {
  depot?: string;
  severity?: string;
  rule?: string;
  vehicle?: string;
  state?: "open" | "closed" | "all";
  assignee?: "me";
}

export type TreadRead =
  { readAt: string; treadAgeDays: number } | { readAt: null; treadAgeDays: null };

export type TyreAtRisk = TreadRead & {
  tyreId: string;
  displayCode: string;
  vehicleId: string;
  fleetNumber: string;
  depotId: string | null;
  positionCode: string;
  isSpare: boolean;
  currentTreadMm: number;
  removalThresholdMm: number;
  treadSource: string;
  casingValue: Money | null;
  casingBasis: string;
};

export interface AtRiskBody {
  scope: Scope;
  judgedAt: string;
  running: AtRiskClass;
  spare: AtRiskClass;
  tyres: TyreAtRisk[];
}

export type SpareMeasured =
  | { lastMeasuredAt: string; daysSinceMeasured: number }
  | { lastMeasuredAt: null; daysSinceMeasured: null };

export type SpareRow = SpareMeasured & {
  tyreId: string;
  displayCode: string;
  vehicleId: string;
  fleetNumber: string;
  positionCode: string;
  receivedDate: string | null;
  ageDays: number | null;
  measuredSource: string | null;
  currentTreadMm: number | null;
};

export interface SparesBody {
  scope: Scope;
  judgedAt: string;
  spares: SpareRow[];
}

function query(params: Record<string, string | boolean | undefined>): string {
  const pairs = Object.entries(params)
    .filter(
      (entry): entry is [string, string | true] =>
        entry[1] !== undefined && entry[1] !== false && entry[1] !== "",
    )
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v === true ? "true" : v)}`);
  return pairs.length ? `?${pairs.join("&")}` : "";
}

export function fetchDashboard(params: DashboardParams): Promise<DashboardBody> {
  return apiGet<DashboardBody>(`/api/dashboard${query({ ...params })}`);
}

export function fetchExceptions(params: ExceptionsParams): Promise<ExceptionsBody> {
  return apiGet<ExceptionsBody>(`/api/exceptions${query({ ...params })}`);
}

export function fetchAtRisk(depot?: string): Promise<AtRiskBody> {
  return apiGet<AtRiskBody>(`/api/valuation/at-risk${query({ depot })}`);
}

export function fetchSpares(depot?: string): Promise<SparesBody> {
  return apiGet<SparesBody>(`/api/spares${query({ depot })}`);
}
