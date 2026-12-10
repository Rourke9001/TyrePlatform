import type { HeldDraft } from "../capture/outbox";
import type { MyTask, MyTrip, TripUnit } from "./driver.data";

export interface TripRow extends TripUnit {
  due: MyTask[];
}

export interface HomeView {
  // The tasks before both reads have answered, or when the trip has never
  // loaded, so the one tap to a task never waits on the second read.
  ungrouped: readonly MyTask[] | null;
  // The truck first, then each trailer in the rig's order.
  trip: TripRow[] | null;
  nothingDue: boolean;
  nominated: MyTask[];
  notOnTrip: boolean;
}

// FR-DSH-012 as amended: the truck of the driver's open trip and the
// trailers it tows, with what is due on each, then any unit they are
// nominated for. Each argument is undefined until its read has first
// succeeded, and keeps its data through a failed refresh.
export function homeView(tasks: readonly MyTask[] | undefined, trip: MyTrip | undefined): HomeView {
  const units = trip?.trip ? [trip.trip.motive, ...trip.trip.trailers] : null;
  const onTrip = new Set(units?.map((u) => u.vehicleId));
  const grouped = tasks !== undefined && trip !== undefined;
  return {
    ungrouped: tasks !== undefined && !grouped ? tasks : null,
    trip:
      units?.map((u) => ({ ...u, due: tasks?.filter((t) => t.vehicleId === u.vehicleId) ?? [] })) ??
      null,
    nothingDue:
      units !== null && tasks !== undefined && !tasks.some((t) => onTrip.has(t.vehicleId)),
    nominated: grouped ? tasks.filter((t) => !onTrip.has(t.vehicleId)) : [],
    notOnTrip: grouped && units === null && tasks.length === 0,
  };
}

// Today's heading (TYRE-448 spec D7): by the tenant's hour, then the first
// word of the driver's name when there is one.
export function greeting(hour: number, displayName: string | null | undefined): string {
  const part = hour < 12 ? "Morning" : hour < 18 ? "Afternoon" : "Evening";
  const first = displayName?.trim().split(/\s+/)[0] ?? "";
  return first === "" ? part : `${part}, ${first}`;
}

export interface OpenOnPhone {
  rows: { key: string; fleetNumber: string; read: string }[];
  continueLabel: string;
}

const tyres = (n: number) => (n === 1 ? "tyre" : "tyres");

// What the held draft holds, unit by unit, and the one button back to it.
// A draft written before the slice has no units, so it reads as one count
// (Review Focus 2).
export function openOnPhone(held: HeldDraft): OpenOnPhone {
  const tally = held.tally;
  if (tally.kind === "count") {
    const name = tally.fleetNumber;
    return {
      rows: [
        {
          key: held.vehicleId,
          fleetNumber: name ?? "Your inspection",
          read: `${String(tally.read)} ${tyres(tally.read)} read`,
        },
      ],
      continueLabel: name === null ? "Continue your inspection" : `Continue ${name}`,
    };
  }
  const rows = tally.units.map((u) => ({
    key: u.vehicleId,
    fleetNumber: u.fleetNumber,
    read: `${String(u.read)} of ${String(u.total)} ${tyres(u.total)} read`,
  }));
  const lead = rows[0]?.fleetNumber ?? held.fleetNumber;
  const more = rows.length > 1 ? ` + ${String(rows.length - 1)}` : "";
  return {
    rows,
    continueLabel: lead === null ? "Continue your inspection" : `Continue ${lead}${more}`,
  };
}
