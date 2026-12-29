import type { Rig } from "../../api/combinations";
import type {
  FitmentHistoryRow,
  OpenFitment,
  Unit,
  UnitOdometerReading,
  UnitPosition,
} from "../../api/units";
import type { TripUnit, UnitTrip } from "../../api/trips";
import type { Vehicle } from "../../api/vehicles";
import { diagramSide } from "../../domain/side";
import {
  conditionLabel,
  distanceSourceLabel,
  odometerSourceLabel,
  treadSourceLabel,
} from "../../domain/vocabulary";
import { formatCount, formatMm } from "../../format/numbers";
import { formatTreadAge } from "../../format/treadAge";
import type { DiagramPosition, DiagramUnit } from "../../ui/AxleDiagram";
import type { SelectOption } from "../../ui/Select";
import type { UnitLabels } from "../../units/units";
import type { PositionState } from "./condition.view";
import { isRetired } from "./vocabulary";

function occupantOf(position: UnitPosition): string {
  return position.fitment?.displayCode ?? "empty";
}

export function lastTreadCell(fitment: OpenFitment): string {
  if (fitment.lastTreadMm === null) return "—";
  const mm = formatMm(Number(fitment.lastTreadMm));
  if (fitment.lastTreadSource === null) return mm;
  const age =
    fitment.lastTreadAgeDays === null ? "" : `, ${formatTreadAge(fitment.lastTreadAgeDays)}`;
  return `${mm} (${treadSourceLabel(fitment.lastTreadSource)}${age})`;
}

export function distanceCell(row: FitmentHistoryRow, units: UnitLabels): string {
  if (row.removedAt === null) return "Fitted";
  if (row.distanceKm === null) return distanceSourceLabel(row.distanceSource);
  return `${formatCount(row.distanceKm)} ${units.distance} (${distanceSourceLabel(row.distanceSource)})`;
}

export function odometerReadingText(
  r: UnitOdometerReading,
  formatDate: (day: string) => string,
  distance: string,
): string {
  return `${formatCount(r.odometerKm)} ${distance} on ${formatDate(r.readingDate)}, ${odometerSourceLabel(r.source)}`;
}

export function treadCell(treadMm: string | null, ageDays: number | null): string {
  if (treadMm === null) return "—";
  const mm = formatMm(Number(treadMm));
  return ageDays === null ? mm : `${mm} (${formatTreadAge(ageDays)})`;
}

export function tripSummary(unit: Unit, state: UnitTrip): string {
  if (unit.unitKind === "TRAILER") {
    if (state.pulledBy === null) return "Free.";
    return state.trip !== null
      ? `Pulled by ${state.pulledBy.fleetNumber}, on ${state.trip.driver.displayName}'s trip.`
      : `Pulled by ${state.pulledBy.fleetNumber}, not on a trip.`;
  }
  return state.trip !== null ? `Driver: ${state.trip.driver.displayName}` : "Not on a trip.";
}

export function openRigOf(unitId: string, rigs: Rig[]): Rig | undefined {
  return rigs.find((r) => r.effectiveTo === null && r.members.some((m) => m.vehicleId === unitId));
}

export function coupledTo(unitId: string, rigs: Rig[]): TripUnit[] {
  return openRigOf(unitId, rigs)?.members.filter((m) => m.vehicleId !== unitId) ?? [];
}

export function trailersFor(
  unitId: string,
  rigs: Rig[] | null,
  units: Vehicle[] | null,
  added: TripUnit[],
): SelectOption[] {
  if (rigs === null || units === null) return [];
  const heldBy = new Map(
    rigs
      .filter((r) => r.effectiveTo === null && r.motiveVehicleId !== unitId)
      .flatMap((r) => r.members.map((m) => [m.vehicleId, r.motiveFleetNumber] as const)),
  );
  const taken = new Set([...coupledTo(unitId, rigs), ...added].map((t) => t.vehicleId));
  return units
    .filter((v) => v.unitKind === "TRAILER" && !isRetired(v.status) && !taken.has(v.id))
    .map((v) => {
      const holder = heldBy.get(v.id);
      return holder === undefined
        ? { value: v.id, label: v.fleetNumber }
        : { value: v.id, label: `${v.fleetNumber}, coupled to ${holder}`, disabled: true };
    });
}

function acrossVehicle(position: UnitPosition): number {
  const depth = position.slot === "OUTER" ? 2 : 1;
  return position.side === "RIGHT" ? depth : -depth;
}

function tileWords(word: string, why: PositionState["why"]): string[] {
  if (why === "read" || why === "read-elsewhere") return [word];
  const missed = conditionLabel(why === "absent" ? "nospare" : "unread");
  return word === missed ? [word] : [word, missed];
}

function tile(position: UnitPosition, state?: PositionState): DiagramPosition {
  const occupant = occupantOf(position);
  const base = {
    id: position.id,
    label: position.code,
    valueText: occupant,
    ariaLabel: `Position ${position.code}: ${occupant}`,
    dataPositionId: position.id,
    side: diagramSide(position.side),
  };
  if (state === undefined || state.condition === null) return base;
  const word = conditionLabel(state.condition);
  const words = tileWords(word, state.why);
  return {
    ...base,
    condition: state.condition,
    badgeText: words.join("\n"),
    stale: words.length > 1,
    ariaLabel: [`${base.ariaLabel}, ${word}`, state.note].filter(Boolean).join(". "),
  };
}

export function diagramUnit(unit: Unit, states?: Map<string, PositionState>): DiagramUnit {
  const tileOf = (p: UnitPosition) => tile(p, states?.get(p.id));
  const mounted = unit.positions.filter((p) => !p.isSpare);
  const axleNumbers = [...new Set(mounted.map((p) => p.axleNumber ?? 0))].sort((a, b) => a - b);
  return {
    id: unit.id,
    unitHeading: unit.fleetNumber,
    axles: axleNumbers.map((axleNumber) => ({
      id: `axle-${axleNumber}`,
      ariaLabel: `Axle ${axleNumber}`,
      positions: mounted
        .filter((p) => (p.axleNumber ?? 0) === axleNumber)
        .sort((a, b) => acrossVehicle(a) - acrossVehicle(b) || a.sequence - b.sequence)
        .map(tileOf),
    })),
    spares: unit.positions.filter((p) => p.isSpare).map(tileOf),
    sparesAriaLabel: "Spares",
  };
}

export function placeChoices(
  open: { id: string; name: string }[],
  heldId: string | null,
  heldName: string | null,
  offered = open,
): { value: string; label: string }[] {
  const choices = [
    { value: "", label: "None" },
    ...offered.map((p) => ({ value: p.id, label: p.name })),
  ];
  if (heldId !== null && !offered.some((p) => p.id === heldId)) {
    const name = heldName ?? heldId;
    const isOpen = open.some((p) => p.id === heldId);
    choices.push({ value: heldId, label: isOpen ? name : `${name} (closed)` });
  }
  return choices;
}
