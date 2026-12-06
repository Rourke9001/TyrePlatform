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
import { formatTreadAge } from "../format/treadAge";

// The exceptions list as the page shows it (ADR-0022): the filtered table
// of stored records the dashboard's tiles link to, judged as inspected
// (U18, TYRE-243 D9).

export interface Option {
  value: string;
  label: string;
}

// The URL spells state as status and assignee=me as mine=true, and an
// absent status is the open list; this and writeExceptionsParams are the
// only two places that know both spellings. The order read is the order the
// request URL carries.
export function readExceptionsParams(search: URLSearchParams): ExceptionsParams {
  const params: ExceptionsParams = {};
  const severity = search.get("severity");
  const rule = search.get("rule");
  const depot = search.get("depot");
  const status = search.get("status");
  if (severity) params.severity = severity;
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

// U18: the count line names its clock, since the at-risk list two clicks
// away is judged today and the two can disagree. U17: a depot view names
// its depot.
export function exceptionsLede(
  count: number,
  judgedAt: string,
  depot: string | undefined,
  depotName: string | undefined,
  state?: ExceptionsParams["state"],
): string {
  const parts =
    state === "closed"
      ? [plural(count, "closed exception", "closed exceptions"), judgedAtLabel(judgedAt)]
      : state === "all"
        ? [plural(count, "exception", "exceptions"), "open and closed", judgedAtLabel(judgedAt)]
        : [plural(count, "exception", "exceptions"), judgedAtLabel(judgedAt)];
  if (depot !== undefined) parts.push(`at ${depotName ?? absenceLabel("unnamedDepot")}`);
  return parts.join(", ");
}

// U264 item 6: open is the default, so it takes the empty value.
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

// The codes present plus the one chosen, so a link from a tile always
// finds its rule in the list.
export function ruleOptions(rows: ExceptionRow[], rule: string | undefined): Option[] {
  const codes = Array.from(new Set(rows.map((r) => r.ruleCode).concat(rule ? [rule] : []))).sort();
  return [{ value: "", label: "All rules" }, ...codes.map((c) => ({ value: c, label: c }))];
}

export interface ExceptionRowView {
  // The record's id: a closed record and its successor share rule, subject
  // and inspection under Status All (TYRE-243).
  key: string;
  id: string;
  ruleName: string;
  ruleCode: string;
  severity: string;
  // The critical edge, beside the badge's word that says why.
  tone?: "critical";
  vehicleId: string;
  fleetNumber: string;
  position: string;
  measure: string;
  seen: string;
  status: string;
  assignee: string;
}

// U18: every record carries the threshold it was judged against, so the
// measure and its threshold share a unit and the row explains itself. The
// record page words its measure through this too, so both read alike.
export function measureText(row: ExceptionRow): string {
  if (row.measureMm !== null && row.thresholdMm !== null)
    return `${formatMm(row.measureMm)} of ${formatMm(row.thresholdMm)}`;
  if (row.measurePct !== null && row.thresholdPct !== null)
    return `${formatPct(row.measurePct)} of ${formatPct(row.thresholdPct)}`;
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
    // FR-TYR-017: the sheet's age joins its time in this cell, never a
    // column of its own.
    seen: `${formatInstant(r.observedAt)}, ${formatTreadAge(r.observedAgeDays)}`,
    status: exceptionStateLabel(r.state),
    assignee: r.assigneeName ?? absenceLabel("unassigned"),
  }));
}
