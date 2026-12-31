import type { AtRiskClass, TyreAtRisk } from "../api/dashboard";
import {
  absenceLabel,
  casingBasisLabel,
  judgedAtLabel,
  treadSourceLabel,
} from "../domain/vocabulary";
import { formatMm, plural } from "../format/numbers";
import { formatTreadAge } from "../format/treadAge";
import { provenanceText, type MoneyFigure } from "./dashboard.view";

export interface AtRiskClassView {
  value: MoneyFigure;
  detail: string;
}

export function atRiskClassView(c: AtRiskClass): AtRiskClassView {
  return {
    value: {
      value: c.casingValueAtRisk,
      visible: true,
      summedOver: { tyreCount: c.tyreCount, empty: absenceLabel("noneAtRisk") },
    },
    detail: `${plural(c.tyreCount, "tyre", "tyres")}: ${provenanceText(c)}`,
  };
}

export function atRiskLede(
  count: number,
  judgedAt: string,
  depot: string | undefined,
  depotName: string | undefined,
): string {
  const parts = ["Tyres at or below the removal threshold"];
  if (count > 1) parts.push("furthest below first");
  parts.push(`judged ${judgedAtLabel(judgedAt)}`);
  if (depot !== undefined) parts.push(`at ${depotName ?? absenceLabel("unnamedDepot")}`);
  return parts.join(", ");
}

export interface AtRiskRowView {
  key: string;
  code: string;
  vehicleId: string;
  fleetNumber: string;
  position: string;
  tread: string;
  source: string;
  read: string;
  value: MoneyFigure;
  basis: string;
}

export function atRiskRows(
  tyres: TyreAtRisk[],
  formatInstant: (at: string) => string,
): AtRiskRowView[] {
  return tyres.map((t) => ({
    key: t.tyreId,
    code: t.displayCode,
    vehicleId: t.vehicleId,
    fleetNumber: t.fleetNumber,
    position: t.positionCode,
    tread: `${formatMm(t.currentTreadMm)} of ${formatMm(t.removalThresholdMm)}`,
    source: treadSourceLabel(t.treadSource),
    read:
      t.readAt === null
        ? absenceLabel("undated")
        : `${formatInstant(t.readAt)}, ${formatTreadAge(t.treadAgeDays)}`,
    value: { value: t.casingValue, visible: true },
    basis: casingBasisLabel(t.casingBasis),
  }));
}
