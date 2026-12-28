export const SEVERITY_CODES: readonly string[] = ["CRITICAL", "WARNING", "INFO"];

const SEVERITY_LABELS: Record<string, string> = {
  INFO: "Info",
  WARNING: "Warning",
  CRITICAL: "Critical",
};

export function severityLabel(code: string): string {
  return SEVERITY_LABELS[code] ?? code;
}

const EXCEPTION_STATE_LABELS: Record<string, string> = {
  RAISED: "Raised",
  ACKNOWLEDGED: "Acknowledged",
  ACTIONED: "Actioned",
  CLOSED: "Closed",
  SUPPRESSED: "Suppressed",
};

export function exceptionStateLabel(code: string): string {
  return EXCEPTION_STATE_LABELS[code] ?? code;
}

const EXCEPTION_CLOSURE_LABELS: Record<string, string> = {
  BY_HAND: "closed by hand",
  TYRE_LEFT: "the tyre left its position",
  CLEARED: "no longer under this rule",
  RULE_DISABLED: "the rule was turned off",
  INSPECTION_VOIDED: "the inspection was voided",
};

export function exceptionClosureLabel(code: string): string {
  return EXCEPTION_CLOSURE_LABELS[code] ?? code;
}

const DIFFERENCE_LABELS: Record<string, string> = {
  "FR-EXC-035": "difference",
  "FR-EXC-036": "apart",
  "FR-INS-041": "difference",
};

export function differenceLabel(ruleCode: string): string | null {
  return DIFFERENCE_LABELS[ruleCode] ?? null;
}

export const TIMELINE_WORDS = {
  system: "System",
  raisedFrom: (when: string) => `Raised from the inspection of ${when}`,
  acknowledged: "Acknowledged",
  assignedTo: (name: string) => `Assigned to ${name}`,
  unassigned: "Unassigned",
  actioned: "Marked actioned",
  closed: "Closed",
} as const;

const JUDGED_AT_LABELS: Record<string, string> = {
  SUBMITTED_AT: "as inspected",
  TODAY: "today",
  TENANT_TODAY: "on the tenant's calendar day",
  LATEST_READING: "at the latest reading",
  PERIOD: "for the period",
  AS_AT: "as at the chosen date",
};

export function judgedAtLabel(code: string): string {
  return JUDGED_AT_LABELS[code] ?? code;
}

export function unavailableLabel(code: string, canClearDepotFilter: boolean): string {
  switch (code) {
    case "TENANT_ONLY":
      return canClearDepotFilter
        ? "Tenant-wide only. Clear the depot filter to see it."
        : "Not available for a depot view yet.";
    case "NO_WINDOW":
      return "No compliance window is configured for this tenant.";
    case "NO_HORIZON":
      return "No forecast horizon is configured for this tenant.";
    default:
      return `Not available (${code}).`;
  }
}

const CONSENT_PURPOSE_LABELS: Record<string, string> = {
  SERVICE_DELIVERY: "Service delivery",
  ANONYMISED_BENCHMARKING: "Anonymised benchmarking",
};

export const CONSENT_PURPOSES: readonly string[] = Object.keys(CONSENT_PURPOSE_LABELS);

export function consentPurposeLabel(code: string): string {
  return CONSENT_PURPOSE_LABELS[code] ?? code;
}

const PHOTO_REQUIREMENT_LABELS: Record<string, string> = {
  optional: "Optional",
  on_exception: "On exception",
  mandatory: "Mandatory",
};

export function photoRequirementLabel(code: string): string {
  return PHOTO_REQUIREMENT_LABELS[code] ?? code;
}

export function consentStateLabel(granted: boolean | null): string {
  if (granted === null) return "Not recorded";
  return granted ? "Granted" : "Withdrawn";
}

const AXLE_CLASS_LABELS: Record<string, string> = {
  STEER: "Steer",
  DRIVE: "Drive",
  TRAILER: "Trailer",
  TAG: "Tag",
  SPARE: "Spare",
};

export function thresholdScopeLabel(
  operatingGroupName: string | null,
  axleClass: string | null,
): string {
  const parts: string[] = [];
  if (operatingGroupName !== null) parts.push(`Operating group: ${operatingGroupName}`);
  if (axleClass !== null) parts.push(`Axle class: ${AXLE_CLASS_LABELS[axleClass] ?? axleClass}`);
  return parts.length === 0 ? "Whole fleet" : parts.join(", ");
}

export function lineageLabel(platformCatalogueId: string | null): string {
  return platformCatalogueId === null ? "Added for this fleet" : "Platform catalogue";
}

const RECEIPT_STATE_LABELS: Record<string, string> = {
  UNPRICED: "Awaiting its price",
  ESTIMATED: "Price list estimate",
};

export function receiptStateLabel(code: string): string {
  return RECEIPT_STATE_LABELS[code] ?? code;
}

const TREAD_SOURCE_LABELS: Record<string, string> = {
  READING: "inspection reading",
  AUDIT: "measured outside an inspection",
};

export function treadSourceLabel(code: string): string {
  return TREAD_SOURCE_LABELS[code] ?? code;
}

const DISTANCE_SOURCE_LABELS: Record<string, string> = {
  MEASURED: "Measured",
  INFERRED: "Inferred",
  UNAVAILABLE: "Unavailable",
};

export function distanceSourceLabel(code: string): string {
  return DISTANCE_SOURCE_LABELS[code] ?? code;
}

const ODOMETER_SOURCE_LABELS: Record<string, string> = {
  INSPECTION: "from an inspection",
  IMPORT: "imported",
  MANUAL: "entered by hand",
  FUEL_RECORD: "from a fuel record",
  LOGBOOK: "from a logbook",
  SERVICE_SHEET: "from a service sheet",
  TPMS: "from a pressure sensor",
  TELEMATICS: "from telematics",
};

export function odometerSourceLabel(code: string): string {
  return ODOMETER_SOURCE_LABELS[code] ?? code;
}

const CASING_BASIS_LABELS: Record<string, string> = {
  ACTUAL: "actual cost",
  ESTIMATED: "estimated",
  AUDIT: "audit valuation",
  UNVALUED: "not valued",
};

export function casingBasisLabel(code: string): string {
  return CASING_BASIS_LABELS[code] ?? code;
}

const COST_SOURCE_LABELS: Record<string, string> = {
  INVOICE: "actual cost",
  PRICE_LIST_ESTIMATE: "estimated",
  UNKNOWN: "source not recorded",
};

export function costSourceLabel(code: string): string {
  return COST_SOURCE_LABELS[code] ?? code;
}

export function rateBasisLabel(code: string): string {
  return code === "RETREAD_COST" ? "retread cost" : costSourceLabel(code);
}

const TYRE_STATE_LABELS: Record<string, string> = {
  IN_STOCK: "In stock",
  FITTED: "Fitted",
  REMOVED: "Removed",
  AT_RETREADER: "At retreader",
  AT_BREAKDOWN_SUPPLIER: "At breakdown supplier",
  SCRAPPED: "Scrapped",
  SOLD: "Sold",
  LOST: "Lost",
};

export function tyreStateLabel(code: string): string {
  return TYRE_STATE_LABELS[code] ?? code;
}

export function removalReasonLabel(code: string, labels: Readonly<Record<string, string>>): string {
  return Object.hasOwn(labels, code) ? labels[code] : code;
}

function formatBound(mm: number): string {
  return Number.isInteger(mm) ? String(mm) : mm.toFixed(1);
}

export function bandRangeLabel(lowerMm: number, upperExclusiveMm: number | null): string {
  const lower = formatBound(lowerMm);
  if (upperExclusiveMm === null) return `${lower} mm and over`;
  return `${lower} to under ${formatBound(upperExclusiveMm)} mm`;
}

export const INFLATION_BAND_KEYS = [
  "dangerously_under",
  "under",
  "correct",
  "over",
  "dangerously_over",
] as const;

const INFLATION_BAND_LABELS: Record<(typeof INFLATION_BAND_KEYS)[number], string> = {
  dangerously_under: "Critically under target",
  under: "Under target",
  correct: "Within target",
  over: "Over target",
  dangerously_over: "Critically over target",
};

export function inflationBandLabel(key: string): string {
  return (INFLATION_BAND_LABELS as Record<string, string>)[key] ?? key;
}

const ABSENCE_LABELS = {
  unclassifiedShare: "none classified",
  unmeasured: "not measured",
  neverMeasured: "never",
  unknown: "unknown",
  undated: "not dated",
  noSpreadConfigured: "No width spread is configured for this tenant.",
  noTyres: "No tyres in this view",
  noTyresBody: "Nothing is fitted or in stock here, so there is nothing to value.",
  noneAtRisk: "None at risk",
  noSparesAtRisk: "No spares at or below the removal threshold",
  noTyresAtRisk: "Nothing at or below the removal threshold",
  noTyresAtRiskBody: "Every fitted tyre in this view reads above the configured removal threshold.",
  noReadingsInPeriod: "No readings in the period",
  noSpares: "No spares",
  noSparesBody: "No spare position carries a tyre in this view.",
  noOpenExceptions: "No open exceptions",
  noOpenExceptionsBody:
    "Nothing the configured rules flag at the latest inspection of any unit in this view.",
  noClosedExceptions: "No closed exceptions",
  noClosedExceptionsBody: "No exception in this view has been closed yet.",
  noExceptions: "No exceptions",
  noExceptionsBody: "The configured rules have raised nothing in this view.",
  unassigned: "Nobody",
  unnamedDepot: "one depot",
  unlistedDepot: "Depot not listed",
} as const;

export type Absence = keyof typeof ABSENCE_LABELS;

export function absenceLabel(kind: Absence): string {
  return ABSENCE_LABELS[kind];
}

export function subjectPositionLabel(
  subjectType: string,
  positionCode: string | null,
  positionCode2: string | null,
  isSpare: boolean,
): string {
  if (subjectType === "VEHICLE") return "whole unit";
  if (positionCode && positionCode2) return `${positionCode} and ${positionCode2}`;
  if (positionCode) return positionCode;
  return isSpare ? "spare" : absenceLabel("unknown");
}

const INSPECTION_WARNING_LABELS: Record<string, string> = {
  "FR-INS-031a": "Pressure far off target",
  "FR-INS-033": "Odometer jump",
  "FR-INS-034": "Deeper than the last reading",
  "FR-INS-035": "Wearing faster than expected",
  "FR-INS-036": "At or below the removal threshold",
  "FR-INS-037": "Pressure off target",
  "FR-INS-041": "Uneven wear across the tread",
  "FR-INS-063": "Rig differs from the register",
  "FR-INS-027": "Not the tyre the driver expected",
  "FR-INS-039": "Photo asked for",
  "FR-OFF-016": "Tyre on record changed before the sync",
  "DR-020": "Odometer not taken onto the record",
};

export function inspectionWarningLabel(code: string): string {
  return INSPECTION_WARNING_LABELS[code] ?? `Other warning (${code})`;
}

export function photoNotReceivedLabel(positionCode: string | null): string {
  return positionCode === null
    ? "Photo asked for, not received"
    : `Position ${positionCode}: photo asked for, not received`;
}

export function damageDetailText(detail: unknown): string {
  const read = (key: string): string | null => {
    if (typeof detail !== "object" || detail === null) return null;
    const v = (detail as Record<string, unknown>)[key];
    return typeof v === "string" && v.trim() !== "" ? v : null;
  };
  const type = read("damage_type");
  const note = read("note");
  const head = type === null ? "Damage noted." : `Damage: ${type}.`;
  return note === null ? head : `${head} Note: ${note}.`;
}

const WARNING_RESPONSE_LABELS: Record<string, string> = {
  CONFIRMED: "Confirmed",
  ACKNOWLEDGED: "Acknowledged",
};

export function warningResponseLabel(response: string | null): string {
  if (response === null) return "None";
  return WARNING_RESPONSE_LABELS[response] ?? response;
}

const PRESSURE_BASIS_LABELS: Record<string, string> = {
  COLD: "cold",
  HOT: "hot",
  UNKNOWN: "basis unknown",
};

export function pressureBasisLabel(code: string): string {
  return PRESSURE_BASIS_LABELS[code] ?? code;
}

const CONDITION_LABELS: Record<string, string> = {
  limit: "Critical",
  near: "Warning",
  ok: "No exception",
  unread: "Not read",
  nospare: "No spare",
};

export function conditionLabel(code: string): string {
  return CONDITION_LABELS[code] ?? code;
}

const INSPECTION_MARK_LABELS = { latest: "Latest", voided: "Voided" } as const;

export function inspectionMarkLabel(mark: keyof typeof INSPECTION_MARK_LABELS): string {
  return INSPECTION_MARK_LABELS[mark];
}

const TYRE_HISTORY_KIND_LABELS: Record<string, string> = {
  RECEIVED: "Received",
  BRANDED: "Code recorded",
  FITTED: "Fitted",
  ROTATED: "Rotated",
  REMOVED: "Removed",
  RETURNED_TO_STOCK: "Returned to stock",
  SENT_FOR_RETREAD: "Sent for retread",
  SENT_TO_BREAKDOWN_SUPPLIER: "Sent to breakdown supplier",
  RETREAD_RETURNED: "Returned from retread",
  SCRAPPED: "Scrapped",
  SOLD: "Sold",
  LOST: "Lost",
  READING: "Reading",
  TRANSFERRED: "Transferred",
};

export function tyreHistoryKindLabel(kind: string): string {
  return TYRE_HISTORY_KIND_LABELS[kind] ?? `Other event (${kind})`;
}

const TREAD_POSITION_LABELS: Record<string, string> = {
  OUTER: "outer",
  CENTRE: "centre",
  INNER: "inner",
};

export function treadPositionLabel(code: string): string {
  return TREAD_POSITION_LABELS[code] ?? code;
}

export function tyreStatusLabel(status: string, retreadCount: number): string {
  if (status === "NEW") return "New";
  if (status === "RETREAD")
    return `Retreaded ${retreadCount} ${retreadCount === 1 ? "time" : "times"}`;
  return status;
}
