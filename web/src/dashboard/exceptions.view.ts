import type { ExceptionRow, ExceptionsParams } from "../api/dashboard";
import {
  absenceLabel,
  exceptionStateLabel,
  judgedAtLabel,
  SEVERITY_CODES,
  severityLabel,
  subjectPositionLabel,
} from "../domain/vocabulary";
import { formatMm, formatPct, plural } from "../format/numbers";
import { onOneLine } from "../format/onOneLine";
import { formatTreadAge } from "../format/treadAge";
import { hidingDepot } from "./dashboardParams";

export const ASSIGNED_TO_ME = "Assigned to me";

export interface Option {
  value: string;
  label: string;
}

export function readExceptionsParams(search: URLSearchParams): ExceptionsParams {
  const params: ExceptionsParams = {};
  const severity = search.get("severity");
  const rule = search.get("rule");
  const depot = search.get("depot");
  const status = search.get("status");
  if (severity && SEVERITY_CODES.includes(severity)) params.severity = severity;
  if (rule) params.rule = rule;
  if (depot) params.depot = depot;
  if (status === "closed" || status === "all") params.state = status;
  if (search.get("mine") === "true") params.assignee = "me";
  return params;
}

export function writeExceptionsParams(params: ExceptionsParams): URLSearchParams {
  const out = new URLSearchParams();
  if (params.severity) out.set("severity", params.severity);
  if (params.rule) out.set("rule", params.rule);
  if (params.depot) out.set("depot", params.depot);
  if (params.state === "closed" || params.state === "all") out.set("status", params.state);
  if (params.assignee === "me") out.set("mine", "true");
  return out;
}

function mixed(rows: ExceptionRow[], is: (row: ExceptionRow) => boolean): boolean {
  return rows.some(is) && !rows.every(is);
}

function orderText(rows: ExceptionRow[]): string {
  if (mixed(rows, (r) => r.open)) return "open first, then closed";
  if (rows.some((r) => !r.open)) return "last closed first";
  return mixed(rows, (r) => r.urgent) ? "critical first, then longest open" : "longest open first";
}

export function exceptionsLede(
  rows: ExceptionRow[],
  judgedAt: string,
  params: ExceptionsParams,
  depotName: string | undefined,
): string {
  const { state, depot } = params;
  const parts = [
    state === "closed"
      ? plural(rows.length, "closed exception", "closed exceptions")
      : plural(rows.length, "exception", "exceptions"),
  ];
  if (rows.length > 1) parts.push(orderText(rows));
  parts.push(onOneLine(judgedAtLabel(judgedAt)));
  if (depot !== undefined) parts.push(`at ${depotName ?? absenceLabel("unnamedDepot")}`);
  return parts.join(", ");
}

export function whatHidesExceptions(
  { severity, rule, state, depot, assignee }: ExceptionsParams,
  depotName: string | undefined,
): string[] {
  return [
    ...hidingDepot(depot, depotName),
    ...(severity === undefined ? [] : [severityLabel(severity)]),
    ...(rule === undefined ? [] : [rule]),
    ...(state === "closed" ? [exceptionStateLabel("CLOSED")] : []),
    ...(assignee === "me" ? [ASSIGNED_TO_ME] : []),
  ];
}

export function nothingHidden({ state }: ExceptionsParams): ExceptionsParams {
  return state === "all" ? { state } : {};
}

export function statusOptions(): Option[] {
  return [
    { value: "", label: "Open" },
    { value: "closed", label: "Closed" },
    { value: "all", label: "All" },
  ];
}

export function severityOptions(): Option[] {
  return [
    { value: "", label: "All severities" },
    ...SEVERITY_CODES.map((s) => ({ value: s, label: severityLabel(s) })),
  ];
}

export function ruleOptions(rows: ExceptionRow[], rule: string | undefined): Option[] {
  const codes = Array.from(new Set(rows.map((r) => r.ruleCode).concat(rule ? [rule] : []))).sort();
  return [{ value: "", label: "All rules" }, ...codes.map((c) => ({ value: c, label: c }))];
}

export interface ExceptionRowView {
  key: string;
  id: string;
  ruleName: string;
  ruleCode: string;
  severity: string;
  tone?: "critical";
  vehicleId: string;
  fleetNumber: string;
  position: string;
  measure: string;
  seen: string;
  status: string;
  assignee: string;
}

const against = (measure: string, threshold: string) =>
  `${onOneLine(measure)} ${onOneLine(`of ${threshold}`)}`;

export function measureText(row: ExceptionRow): string {
  if (row.measureMm !== null && row.thresholdMm !== null)
    return against(formatMm(row.measureMm), formatMm(row.thresholdMm));
  if (row.measurePct !== null && row.thresholdPct !== null)
    return against(formatPct(row.measurePct), formatPct(row.thresholdPct));
  return absenceLabel("unmeasured");
}

export function exceptionRows(
  rows: ExceptionRow[],
  formatInstant: (at: string) => string,
): ExceptionRowView[] {
  return rows.map((r) => ({
    key: r.id,
    id: r.id,
    ruleName: r.ruleName,
    ruleCode: r.ruleCode,
    severity: r.severity,
    tone: r.severity === "CRITICAL" ? "critical" : undefined,
    vehicleId: r.vehicleId,
    fleetNumber: r.fleetNumber,
    position: subjectPositionLabel(r.subjectType, r.positionCode, r.positionCode2, r.isSpare),
    measure: measureText(r),
    seen: `${formatInstant(r.observedAt)}, ${formatTreadAge(r.observedAgeDays)}`,
    status: exceptionStateLabel(r.state),
    assignee: r.assigneeName ?? absenceLabel("unassigned"),
  }));
}
