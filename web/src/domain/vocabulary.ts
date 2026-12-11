// The manager screens' shared words, written once so no page spells one itself
// (U48). The server owns the code vocabularies (severity, judgedAt,
// unavailable reasons, tread and distance source, cost basis, inflation
// bands), so each code map passes an unknown code through rather than
// throwing; absenceLabel is a closed set the pages choose from. Counts and
// measurements are formatted in src/format/numbers.ts (U55, ADR-0022).

// FR-DSH-003: most urgent first, the one order the tiles and the
// exceptions filter both list.
export const SEVERITY_CODES: readonly string[] = ["CRITICAL", "WARNING", "INFO"];

const SEVERITY_LABELS: Record<string, string> = {
  INFO: "Info",
  WARNING: "Warning",
  CRITICAL: "Critical",
};

export function severityLabel(code: string): string {
  return SEVERITY_LABELS[code] ?? code;
}

// TYRE-243 D4: an exception record's state, always a word beside any
// colour (NFR-USE-009).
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

// Why a record closed (TYRE-243 D1), lower case to follow "Closed: ".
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

// A record's timeline in words (FR-EXC-011). An entry with no actor was
// written by the pass, which binds none (TYRE-243 D3).
export const TIMELINE_WORDS = {
  system: "System",
  raisedFrom: (when: string) => `Raised from the inspection of ${when}`,
  acknowledged: "Acknowledged",
  assignedTo: (name: string) => `Assigned to ${name}`,
  unassigned: "Unassigned",
  actioned: "Marked actioned",
  closed: "Closed",
} as const;

// U18: exceptions are judged at the inspection's submitted_at, the
// register and value at risk today, unit status on the tenant's day. The
// page says which beside every figure, from the wire's own judgedAt.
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

// TENANT_ONLY has two readers (spec U32; PR #64): a tenant-wide actor who
// narrowed to a depot can widen again, a depot-scoped actor cannot
// (TYRE-268 owns the depot dimension).
export function unavailableLabel(code: string, depotFiltered: boolean): string {
  switch (code) {
    case "TENANT_ONLY":
      return depotFiltered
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

// FR-TEN-022's purposes, the CHECK on app.tenant_consent (000059) and
// provision_tenant.py hold the authoritative list (OR-LEG-005). A purpose
// the server sends that this list does not know shows under its code.
const CONSENT_PURPOSE_LABELS: Record<string, string> = {
  SERVICE_DELIVERY: "Service delivery",
  ANONYMISED_BENCHMARKING: "Anonymised benchmarking",
};

export const CONSENT_PURPOSES: readonly string[] = Object.keys(CONSENT_PURPOSE_LABELS);

export function consentPurposeLabel(code: string): string {
  return CONSENT_PURPOSE_LABELS[code] ?? code;
}

// FR-CFG-020 (U270): the tenant's photograph requirement. An unknown code
// passes through, so a requirement this build does not know is still shown.
const PHOTO_REQUIREMENT_LABELS: Record<string, string> = {
  optional: "Optional",
  on_exception: "On exception",
  mandatory: "Mandatory",
};

export function photoRequirementLabel(code: string): string {
  return PHOTO_REQUIREMENT_LABELS[code] ?? code;
}

// An empty ledger is not consent: a purpose with no record says so.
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

// A threshold policy row's scope: the whole fleet, an operating group, an
// axle class, or both.
export function thresholdScopeLabel(
  operatingGroupName: string | null,
  axleClass: string | null,
): string {
  const parts: string[] = [];
  if (operatingGroupName !== null) parts.push(`Operating group: ${operatingGroupName}`);
  if (axleClass !== null) parts.push(`Axle class: ${AXLE_CLASS_LABELS[axleClass] ?? axleClass}`);
  return parts.length === 0 ? "Whole fleet" : parts.join(", ");
}

// FR-CFG-005: a catalogue row seeded from the platform, or the fleet's own.
export function lineageLabel(platformCatalogueId: string | null): string {
  return platformCatalogueId === null ? "Added for this fleet" : "Platform catalogue";
}

// A receipt's open price states (000059). INVOICED and ESTIMATE_KEPT are
// final and never listed open, so they carry no words here.
const RECEIPT_STATE_LABELS: Record<string, string> = {
  UNPRICED: "Awaiting its price",
  ESTIMATED: "Price list estimate",
};

export function receiptStateLabel(code: string): string {
  return RECEIPT_STATE_LABELS[code] ?? code;
}

// U29: AUDIT is the documented umbrella for every tread measured outside
// an inspection (onboarding audit, fitment, removal, rotation, retread
// return); the label says that rather than naming one of them.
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

// CR-012: a distance is never shown without where it came from. An
// unrecognised source falls back to its own value rather than to silence.
// An unlabelled number would read as measured.
export function distanceSourceLabel(code: string): string {
  return DISTANCE_SOURCE_LABELS[code] ?? code;
}

// FR-IMP-015: where an odometer reading came from, in the words TY037's
// refusals use for it (app.odometer_reading_words, 000079), so the panel
// and a refusal name a reading alike.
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

// The register's cost_source vocabulary (ADR-0010, TYRE-176).
const BASIS_LABELS: Record<string, string> = {
  ACTUAL: "actual cost",
  ESTIMATED: "estimated",
  AUDIT: "audit valuation",
  UNVALUED: "not valued",
};

export function basisLabel(code: string): string {
  return BASIS_LABELS[code] ?? code;
}

// What a stored price, and the rate derived from it, rests on: app.tyre's
// cost_source (BR-VAL-002, NFR-PRO-001). The receive and cost forms name the
// document a person picks (COST_SOURCES in api/tyres.ts); these name the
// figure's basis beside it.
const COST_SOURCE_LABELS: Record<string, string> = {
  INVOICE: "actual cost",
  PRICE_LIST_ESTIMATE: "estimated",
  UNKNOWN: "source not recorded",
};

export function costSourceLabel(code: string): string {
  return COST_SOURCE_LABELS[code] ?? code;
}

// What the cost per mm rests on: RETREAD_COST once an accepted retread
// return has re-rated the casing (BR-VAL-006), otherwise the cost source.
// The server decides which (listTyres, tyres.go).
export function rateBasisLabel(code: string): string {
  return code === "RETREAD_COST" ? "retread cost" : costSourceLabel(code);
}

// FR-TYR-010's states, app.tyre_state (Appendix C).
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

// FR-FIT-008: the words are tenant configuration (removal_reason_labels,
// 000067), never a constant here (TYRE-330 f8). A code with no words shows
// as itself, so a reason is never a blank cell or option.
export function removalReasonLabel(code: string, labels: Readonly<Record<string, string>>): string {
  return Object.hasOwn(labels, code) ? labels[code] : code;
}

// A band bound is whole or half millimetres, so one decimal at most, with a
// point (see formatMm in src/format/numbers.ts); a whole bound stays "5",
// not "5.0", to match the accepted mockup's "0 to under 5 mm".
function formatBound(mm: number): string {
  return Number.isInteger(mm) ? String(mm) : mm.toFixed(1);
}

// U40: a band is [lower, upper) and the last band is open. The wire also
// carries bandLabel, but wire codes become words here and nowhere else
// (web/CLAUDE.md, The design system), so nothing renders it.
export function bandRangeLabel(lowerMm: number, upperExclusiveMm: number | null): string {
  const lower = formatBound(lowerMm);
  if (upperExclusiveMm === null) return `${lower} mm and over`;
  return `${lower} to under ${formatBound(upperExclusiveMm)} mm`;
}

// The five inflation bands as migration 000045 names them; the percentages
// that assign a reading to one are tenant configuration (rule 5). The words
// are relative to the tenant's configured target pressure and make no
// safety or legal judgment (TYRE-271). If the database adds a band,
// db/tests/004_tests.sql fails first and this list moves with it.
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

// U48, NFR-PRO-002: where the wire sends null, an empty set or an empty
// list rather than a code, the page names what is absent, once, here, and
// never renders it as 0.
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

// U48: an exception's subject in words.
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

// TYRE-325: the warnings app.submit_inspection can record, in words for a
// manager. Capture's driver-facing names stay in CaptureReview.tsx, since
// this module stays out of the capture entry. None calls a tyre legal
// (CR-010).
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

// A code with no words still shows, so nothing the driver saw is hidden.
export function inspectionWarningLabel(code: string): string {
  return INSPECTION_WARNING_LABELS[code] ?? `Other warning (${code})`;
}

// TYRE-448 (U287 item 4(e)): an asked-for photograph that has not arrived,
// named by position on a record that spans two.
export function photoNotReceivedLabel(positionCode: string | null): string {
  return positionCode === null
    ? "Photo asked for, not received"
    : `Position ${positionCode}: photo asked for, not received`;
}

// FR-EXC-028's detail (000076): the type as the driver chose it and the
// note. Only string values are read, since detail is the rule's own shape.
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

// A warning the server raised carries no response.
export function warningResponseLabel(response: string | null): string {
  if (response === null) return "None";
  return WARNING_RESPONSE_LABELS[response] ?? response;
}

// FR-INS-022a: a pressure carries its hot, cold or unknown basis.
const PRESSURE_BASIS_LABELS: Record<string, string> = {
  COLD: "cold",
  HOT: "hot",
  UNKNOWN: "basis unknown",
};

export function pressureBasisLabel(code: string): string {
  return PRESSURE_BASIS_LABELS[code] ?? code;
}

// A tile's condition in words (NFR-USE-009). "No exception" says what was
// judged without saying a tyre is fit to run.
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

// One tyre's history (TYRE-287): each entry kind app.v_tyre_history names.
// INSPECTED has no writer, so it takes the fallback with any kind added
// later, and the page still shows it (spec section 3).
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

// app.tread_position: across the tread, relative to the vehicle centreline
// (CHG-010).
const TREAD_POSITION_LABELS: Record<string, string> = {
  OUTER: "outer",
  CENTRE: "centre",
  INNER: "inner",
};

export function treadPositionLabel(code: string): string {
  return TREAD_POSITION_LABELS[code] ?? code;
}

// app.tyre_status, with a retread's count beside it. The count is the
// fleet's retread cap at most, so it needs no grouping (src/domain/ imports
// no format, ADR-0022).
export function tyreStatusLabel(status: string, retreadCount: number): string {
  if (status === "NEW") return "New";
  if (status === "RETREAD")
    return `Retreaded ${retreadCount} ${retreadCount === 1 ? "time" : "times"}`;
  return status;
}
