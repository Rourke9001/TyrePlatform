import type {
  FitmentHistoryRow,
  OpenFitment,
  OperatingGroup,
  Unit,
  UnitOdometerReading,
  UnitPosition,
} from "../../api/units";
import type { UnitTrip } from "../../api/trips";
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
import type { UnitLabels } from "../../units/units";
import type { PositionState } from "./condition.view";

// The vehicle screen's view model (ADR-0022): pure functions from the unit
// wire to what the screen shows, tested without React.

// NFR-USE-009: occupancy in words, so the plan never says it in colour alone.
export function occupantOf(position: UnitPosition): string {
  return position.fitment?.displayCode ?? "empty";
}

// NFR-PRO-001: a depth and where it came from are one fact, rendered in one
// cell as the history renders a distance (TYRE-324).
export function lastTreadCell(fitment: OpenFitment): string {
  if (fitment.lastTreadMm === null) return "—";
  const mm = formatMm(Number(fitment.lastTreadMm));
  if (fitment.lastTreadSource === null) return mm;
  // FR-TYR-017: the measurement's age, with its source.
  const age =
    fitment.lastTreadAgeDays === null ? "" : `, ${formatTreadAge(fitment.lastTreadAgeDays)}`;
  return `${mm} (${treadSourceLabel(fitment.lastTreadSource)}${age})`;
}

// CR-012: a distance and its provenance are one fact, rendered in one cell
// (domain/vocabulary.ts, distanceSourceLabel).
export function distanceCell(row: FitmentHistoryRow, units: UnitLabels): string {
  if (row.removedAt === null) return "Fitted";
  if (row.distanceKm === null) return distanceSourceLabel(row.distanceSource);
  return `${formatCount(row.distanceKm)} ${units.distance} (${distanceSourceLabel(row.distanceSource)})`;
}

// FR-IMP-015: a reading is its km, its day and where it came from, one
// fact, as TY037's refusals write it.
export function odometerReadingText(
  r: UnitOdometerReading,
  formatDate: (day: string) => string,
  distance: string,
): string {
  return `${formatCount(r.odometerKm)} ${distance} on ${formatDate(r.readingDate)}, ${odometerSourceLabel(r.source)}`;
}

// FR-TYR-017: a tread figure with its measurement's age, in its own cell.
export function treadCell(treadMm: string | null, ageDays: number | null): string {
  if (treadMm === null) return "—";
  const mm = formatMm(Number(treadMm));
  return ageDays === null ? mm : `${mm} (${formatTreadAge(ageDays)})`;
}

// A trailer and a motive between trips both read as no trip and no motive,
// so which sentence applies comes from the unit's own kind.
export function tripSummary(unit: Unit, state: UnitTrip): string {
  if (unit.unitKind === "TRAILER") {
    if (state.pulledBy === null) return "Free.";
    return state.trip !== null
      ? `Pulled by ${state.pulledBy.fleetNumber}, on ${state.trip.driver.displayName}'s trip.`
      : `Pulled by ${state.pulledBy.fleetNumber}, not on a trip.`;
  }
  return state.trip !== null ? `Driver: ${state.trip.driver.displayName}` : "Not on a trip.";
}

// BR-VEH-001, plan view nose up: the left side from the outside in, then the
// right from the inside out, the order AxleDiagram draws each side in. Side
// and slot are the wire's (unitPositionJSON); nothing here derives them.
function acrossVehicle(position: UnitPosition): number {
  const depth = position.slot === "OUTER" ? 2 : 1;
  return position.side === "RIGHT" ? depth : -depth;
}

// Never `empty`: an empty position is the one a tyre is fitted to, so it
// stays a button. A condition comes from the latest inspection's state
// (TYRE-325), in words on the badge and in the name as well as in colour
// (NFR-USE-009); without one the tile states none.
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
  return {
    ...base,
    condition: state.condition,
    badgeText: word,
    ariaLabel: `${base.ariaLabel}, ${word}`,
  };
}

// Axles ascending, whatever the read happened to contain: a unit with axles
// 1 and 3 still draws two axles, not a gap where axle 2 is not. Each axle and
// the spares are named groups, which is how fitments.spec.ts tells a mounted
// position from a spare.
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

// The unit form's group options (TYRE-109 D3): null when there is nothing to
// pick, so a tenant with no groups is never asked for one (FR-VEH-040, B24).
// A retired group the unit holds is not in the active list, so it is kept
// as an option under its name, and saving another field never drops it.
export function operatingGroupChoices(
  groups: OperatingGroup[],
  heldId: string | null,
  heldName: string | null,
): { value: string; label: string }[] | null {
  if (groups.length === 0 && heldId === null) return null;
  const choices = [
    { value: "", label: "None" },
    ...groups.map((g) => ({ value: g.id, label: g.name })),
  ];
  if (heldId !== null && !groups.some((g) => g.id === heldId)) {
    choices.push({ value: heldId, label: `${heldName ?? heldId} (inactive)` });
  }
  return choices;
}
