import type { CaptureConfig, CapturePosition } from "./captureContext";
import { groupThousands } from "../format/groupThousands";
import type { UnitLabels } from "../units/units";

// The code IS the requirement id, travelling to app.inspection_warning
// (DR-021) for a controller to read later. FR-INS-032 is deliberately
// absent: it is a rejection, never a warning, so it never travels here.
export type WarningCode =
  | "FR-INS-031a"
  | "FR-INS-033"
  | "FR-INS-034"
  | "FR-INS-035"
  | "FR-INS-036"
  | "FR-INS-037"
  | "FR-INS-041";

// FR-INS-039 as revised by E-61: the record that a photograph was asked for,
// stored with the warnings (spec D4, The record), never raised as one.
export const PHOTO_ASKED = "FR-INS-039" as const;
export type RecordedCode = WarningCode | typeof PHOTO_ASKED;

export interface Warning {
  code: WarningCode;
  // Where the SRS says "warn and require confirmation" the driver must act;
  // where it says "warn immediately" an acknowledgement is enough. Both are
  // recorded under FR-INS-040. This only decides which response is written.
  requiresConfirmation: boolean;
  // NFR-USE-005: what happened and what to do, in plain language. Never the
  // words legal, roadworthy or minimum (CR-010, OR-LEG-001).
  message: string;
  enteredValue: string | null;
}

export interface PositionEntry {
  treads: (number | null)[];
  pressureKpa: number | null;
}

export type Severity = "roadworthy" | "caution" | "below-removal" | "unmeasured";

// The one definition of "done": every surface that counts, bands or submits
// reads it. Pressure is deliberately excluded, since 000023 accepts a NULL
// pressure and calling such a position unmeasured would hide a tread band
// the app already holds.
export function treadsRead(treads: (number | null)[]): boolean {
  return treads.length > 0 && treads.every((t) => t !== null);
}

// Every field on the sheet answered; only the sheet needs this. Kept apart
// from treadsRead so the difference is a decision, not a drift.
export function isComplete(entry: PositionEntry, treadReadingCount: number): boolean {
  return (
    entry.treads.length === treadReadingCount &&
    treadsRead(entry.treads) &&
    entry.pressureKpa !== null
  );
}

// BR-INS-003. The client shows this; the database derives its own from the
// measurements and the payload never carries it (CR-011, DR-017).
export function governingTread(treads: (number | null)[]): number | null {
  if (treads.length === 0 || treads.some((t) => t === null)) return null;
  return Math.min(...(treads as number[]));
}

// BR-ANL-007, a property of this inspection rather than of the tyre.
// Rounded to tenths, the finest granularity (000011): a float subtraction
// of tenths misses the >= boundary the dashboard's numeric spread meets.
export function widthSpread(treads: (number | null)[]): number | null {
  if (treads.length === 0 || treads.some((t) => t === null)) return null;
  const t = treads as number[];
  return Math.round((Math.max(...t) - Math.min(...t)) * 10) / 10;
}

export function positionWarnings(
  entry: PositionEntry,
  position: CapturePosition,
  config: CaptureConfig,
  units: UnitLabels,
): Warning[] {
  // Gated on treads, not the whole sheet: warning on a half-entered
  // position trains drivers to dismiss warnings, and holding FR-INS-036
  // back until pressure is typed would hide it on a position that may
  // never get one.
  if (entry.treads.length !== config.treadReadingCount || !treadsRead(entry.treads)) return [];

  const out: Warning[] = [];
  const governing = governingTread(entry.treads);
  const spread = widthSpread(entry.treads);

  // FR-INS-036 at BR-RPT-006's boundary (<=, matching db/tests/004_tests.sql).
  // The threshold is the tenant's configured policy and is never described as
  // a legal limit (CR-010).
  if (governing !== null && governing <= config.removalThresholdMm) {
    out.push({
      code: "FR-INS-036",
      requiresConfirmation: false,
      message: `At or below this fleet's ${config.removalThresholdMm}mm replacement point. Report it.`,
      enteredValue: String(governing),
    });
  }

  // FR-INS-041 at BR-ANL-007's boundary (>=). The photo step asks for the
  // photograph where the tenant requires one (E-61, photoAsk.ts).
  if (spread !== null && spread >= config.widthSpreadWarnMm) {
    out.push({
      code: "FR-INS-041",
      requiresConfirmation: false,
      message: `${spread}mm difference across this tyre.`,
      enteredValue: String(spread),
    });
  }

  // FR-CFG-013 as amended gives SPARE no target, so there is nothing to
  // compare against and the reading stays deliberately unclassified.
  if (entry.pressureKpa !== null && position.targetKpa !== null) {
    const target = position.targetKpa;
    // (p - t) / t * 100 against a band% as whole numbers, scaled by 1000:
    // kPa are whole and bands are stored to a tenth of a percent (000012), so
    // no derived float meets an edge app.inflation_compliance meets exactly
    // (000013). A null band leaves that side unbanded.
    const off = (entry.pressureKpa - target) * 1000;
    const edge = (band: number | null) => (band === null ? null : Math.round(band * 10) * target);
    const under = (band: number | null) => {
      const e = edge(band);
      return e !== null && off < -e;
    };
    const over = (band: number | null) => {
      const e = edge(band);
      return e !== null && off >= e;
    };
    // U55: entry reaches 1200 kPa, so both figures are grouped for display.
    // enteredValue stays the bare number DR-021 stores.
    // "the" target, since "a" or "an" before it would depend on how the
    // tenant's number is read aloud ("a 900", "an 800"), TYRE-129.
    const reading = `${groupThousands(String(entry.pressureKpa))} ${units.pressure} against the ${groupThousands(String(target))} ${units.pressure} target.`;

    // At most one pressure warning: FR-INS-031a supersedes FR-INS-037's
    // band rather than stacking. Strict under, inclusive over, matching
    // app.inflation_compliance's `pct < 100 - critical_under_pct` (000013),
    // the same drift FR-INS-036/041 are pinned against.
    if (under(position.criticalUnderPct) || over(position.criticalOverPct)) {
      out.push({
        code: "FR-INS-031a",
        requiresConfirmation: true,
        message: `${reading} Check the gauge and confirm.`,
        enteredValue: String(entry.pressureKpa),
      });
    } else if (under(position.warnUnderPct) || over(position.warnOverPct)) {
      out.push({
        code: "FR-INS-037",
        requiresConfirmation: false,
        message: `${reading} Check the inflation before departure.`,
        enteredValue: String(entry.pressureKpa),
      });
    }
  }

  return out;
}

// Colour is never the only encoding (NFR-USE-009); names pair with a text
// badge. `measured` asks whether treads were read, not whether the sheet is
// fully filled, since a position with three readings has one whether or
// not pressure was taken.
export function severityFor(warnings: Warning[], measured: boolean): Severity {
  if (!measured) return "unmeasured";
  if (warnings.some((w) => w.code === "FR-INS-036")) return "below-removal";
  return warnings.length > 0 ? "caution" : "roadworthy";
}
