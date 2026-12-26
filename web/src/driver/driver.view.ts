import type { HeldDraft } from "../capture/outbox";
import type { TripUnit } from "../api/trips";
import type { MyTask, MyTrip } from "./driver.data";

interface TripRow extends TripUnit {
  due: MyTask[];
}

export interface HomeView {
  ungrouped: readonly MyTask[] | null;
  trip: TripRow[] | null;
  nothingDue: boolean;
  nominated: MyTask[];
  notOnTrip: boolean;
}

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
