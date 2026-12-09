import type { TyreHistoryEntry, TyreHistoryRecord, TyreHistoryTyre } from "../../api/tyres";
import type { Money } from "../../api/money";
import {
  distanceSourceLabel,
  pressureBasisLabel,
  removalReasonLabel,
  treadPositionLabel,
  tyreHistoryKindLabel,
  tyreStateLabel,
  tyreStatusLabel,
} from "../../domain/vocabulary";
import { formatCount, formatMm, plural } from "../../format/numbers";
import type { UnitLabels } from "../../units/units";
import { orientationLabel } from "../unit/vocabulary";

export interface HistoryFormat {
  day: (iso: string) => string;
  instant: (iso: string) => string;
  // The screen's moneyText in the tenant's currency: a transform hands money
  // on and never formats it itself (rule 2, ADR-0022).
  money: (value: Money | null, visible: boolean) => string;
  units: UnitLabels;
}

export interface HistoryItem {
  id: string;
  when: string;
  title: string;
  facts: string[];
  recordedBy: string | null;
  backdate: string | null;
  voided: string | null;
  flagged: string | null;
  tone: "neutral" | "warn";
}

type Fact = string | null;

function place(fleet: string | null, position: string | null): Fact {
  return fleet === null ? null : `${fleet} position ${position ?? ""}`.trimEnd();
}

function tread(mm: number | null): Fact {
  return mm === null ? null : formatMm(mm);
}

function odometer(km: number | null, f: HistoryFormat): Fact {
  return km === null ? null : `Odometer ${formatCount(km)} ${f.units.distance}`;
}

// FR-FIT-009, CR-012: a distance always says where it came from, and one
// that was not recorded says so rather than vanishing.
function distance(e: TyreHistoryEntry, f: HistoryFormat): Fact {
  if (e.distanceSource === null) return null;
  const source = distanceSourceLabel(e.distanceSource);
  return e.distanceKm === null
    ? `Distance: ${source}`
    : `${formatCount(e.distanceKm)} ${f.units.distance} (${source})`;
}

// An unrecorded figure is no fact while money shows; hidden money says so
// (spec section 3, FR-AUT-005a).
function money(label: string, value: Money | null, h: TyreHistoryRecord, f: HistoryFormat): Fact {
  if (h.moneyVisible && value === null) return null;
  return `${label}: ${f.money(value, h.moneyVisible)}`;
}

function labelled(label: string, value: string | null): Fact {
  return value === null ? null : `${label}: ${value}`;
}

// The governing depth beside the measurements it came from (FR-RPT-015,
// CR-011). The anatomy is named only where the convention applied (CHG-011).
function readingTread(e: TyreHistoryEntry): string {
  if (e.treadMm === null) return "No tread entered";
  if (e.treadsMm.length === 0) return formatMm(e.treadMm);
  const named = e.orientationKnown === true && e.treadAnatomy.length === e.treadsMm.length;
  const parts = e.treadsMm.map((mm, i) =>
    named ? `${treadPositionLabel(e.treadAnatomy[i])} ${mm.toFixed(1)}` : mm.toFixed(1),
  );
  return `${formatMm(e.treadMm)} (${parts.join(" / ")})`;
}

function pressure(e: TyreHistoryEntry, f: HistoryFormat): string {
  if (e.pressureKpa === null) return "Pressure not entered";
  const basis = e.pressureBasis === null ? null : pressureBasisLabel(e.pressureBasis);
  return `${formatCount(e.pressureKpa)} ${f.units.pressure}${basis === null ? "" : `, ${basis}`}`;
}

function factsOf(e: TyreHistoryEntry, h: TyreHistoryRecord, f: HistoryFormat): Fact[] {
  switch (e.kind) {
    case "RECEIVED":
      return [e.depotName && `At ${e.depotName}`, e.invoiceNumber && `Invoice ${e.invoiceNumber}`];
    case "BRANDED":
      return [e.displayCode && `Code ${e.displayCode}`, e.marked ? "Marked on the sidewall" : null];
    case "FITTED":
      return [
        place(e.fleetNumber, e.positionCode),
        tread(e.treadMm),
        odometer(e.odometerKm, f),
        e.mountOrientation && `Mounting: ${orientationLabel(e.mountOrientation)}`,
      ];
    case "ROTATED": {
      const from = place(e.fromFleetNumber, e.fromPositionCode);
      const to = place(e.fleetNumber, e.positionCode);
      return [
        from !== null && to !== null ? `${from} to ${to}` : (to ?? from),
        tread(e.treadMm),
        odometer(e.odometerKm, f),
        distance(e, f),
      ];
    }
    case "REMOVED":
      return [
        place(e.fleetNumber, e.positionCode),
        tread(e.treadMm),
        odometer(e.odometerKm, f),
        distance(e, f),
        e.removalReason && `Reason: ${removalReasonLabel(e.removalReason, h.removalReasonLabels)}`,
      ];
    case "RETURNED_TO_STOCK":
    case "SENT_FOR_RETREAD":
    case "SENT_TO_BREAKDOWN_SUPPLIER":
      return [e.depotName && `To ${e.depotName}`];
    // U286 answer 5: from the origin to the destination, or only where it
    // went when the tyre had no depot on record.
    case "TRANSFERRED":
      if (e.depotName === null) return [];
      return [
        e.fromDepotName === null
          ? `To ${e.depotName}`
          : `From ${e.fromDepotName} to ${e.depotName}`,
      ];
    case "RETREAD_RETURNED":
      return [
        e.depotName && `From ${e.depotName}`,
        e.reportReference && `Report ${e.reportReference}`,
        e.previousPatternName !== null && e.patternName !== null
          ? `${e.previousPatternName} to ${e.patternName}`
          : e.patternName,
        money("Retread cost", e.retreadCost, h, f),
        money("Casing", e.casingValue, h, f),
        e.treadMm === null ? null : `New tread ${formatMm(e.treadMm)}`,
        e.turnaroundDays === null ? null : `${plural(e.turnaroundDays, "day", "days")} away`,
        e.retreadCount === null ? null : `Retread number ${formatCount(e.retreadCount)}`,
      ];
    case "SCRAPPED":
      // BR-VAL-004: a rejected casing is the one recorded zero, shown as
      // the rejection it is.
      return e.casingRejected
        ? [
            `Casing rejected by ${e.depotName ?? "the retreader"}`,
            e.reportReference && `Report ${e.reportReference}`,
            money("Casing", e.casingValue, h, f),
          ]
        : [labelled("Reason", e.reason)];
    case "SOLD":
      return [labelled("Reason", e.reason), money("Proceeds", e.proceeds, h, f)];
    case "READING":
      return [
        place(e.fleetNumber, e.positionCode),
        readingTread(e),
        pressure(e, f),
        e.damageFlag ? `Damage: ${e.damageType ?? "noted"}` : null,
        labelled("Wear", e.wearPattern),
        labelled("Note", e.note),
      ];
    default:
      return [labelled("Reason", e.reason)];
  }
}

function voidedText(e: TyreHistoryEntry, f: HistoryFormat): string | null {
  if (e.inspectionState !== "VOIDED") return null;
  const by = e.voidedBy === null ? "" : ` by ${e.voidedBy}`;
  const on = e.voidedAt === null ? "" : ` on ${f.instant(e.voidedAt)}`;
  const why = e.voidReason === null ? "" : ` Reason: ${e.voidReason}.`;
  return `Voided${by}${on}.${why}`;
}

// Spec section 3: one item per entry in the server's order, which is the
// view's; nothing here sorts or derives an entry (spec, Anti-goals).
export function historyItems(h: TyreHistoryRecord, f: HistoryFormat): HistoryItem[] {
  return h.entries.map((e) => {
    const voided = voidedText(e, f);
    const flagged = e.fitmentDiffers
      ? "When this was submitted, the fitment record had another tyre at this position."
      : null;
    return {
      id: e.entryId,
      when: f.day(e.occurredAt),
      title: tyreHistoryKindLabel(e.kind),
      facts: factsOf(e, h, f).filter((x): x is string => x !== null && x !== ""),
      recordedBy: e.recordedBy === null ? null : `Recorded by ${e.recordedBy}`,
      backdate: e.backdateReason === null ? null : `Why it was recorded late: ${e.backdateReason}`,
      voided,
      flagged,
      tone: voided !== null || flagged !== null ? "warn" : "neutral",
    };
  });
}

// The heading's line under the code: size, brand and pattern, state, status.
export function tyreSummary(t: TyreHistoryTyre): string {
  const name = [t.brandName, t.patternName].filter((x): x is string => x !== null).join(" ");
  return [
    t.sizeName,
    name === "" ? null : name,
    tyreStateLabel(t.state),
    tyreStatusLabel(t.status, t.retreadCount),
  ]
    .filter((x): x is string => x !== null)
    .join(" · ");
}
