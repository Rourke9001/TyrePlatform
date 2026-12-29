import type { DashboardParams } from "../api/dashboard";
import type { Depot } from "../api/units";
import { absenceLabel } from "../domain/vocabulary";

export function readDashboardParams(search: URLSearchParams): DashboardParams {
  const params: DashboardParams = {};
  const depot = search.get("depot");
  const from = search.get("from");
  const to = search.get("to");
  if (depot) params.depot = depot;
  if (from && to) {
    params.from = from;
    params.to = to;
  }
  return params;
}

export const PERIOD_SETTLE_MS = 500;

export type SettledPeriod =
  | { kind: "set"; from: string; to: string }
  | { kind: "none" }
  | { kind: "wait"; misordered: boolean };

const WHOLE_DATE = /^[1-9]\d{3}-\d{2}-\d{2}$/;

export function settlePeriod(from: string, to: string): SettledPeriod {
  const fromWhole = WHOLE_DATE.test(from);
  const toWhole = WHOLE_DATE.test(to);
  if ((from === "" || fromWhole) && (to === "" || toWhole)) {
    if (!fromWhole || !toWhole) return { kind: "none" };
    return from < to ? { kind: "set", from, to } : { kind: "wait", misordered: true };
  }
  return { kind: "wait", misordered: false };
}

export function writeDashboardParams(params: DashboardParams): URLSearchParams {
  const search = new URLSearchParams();
  if (params.depot) search.set("depot", params.depot);
  if (params.from && params.to) {
    search.set("from", params.from);
    search.set("to", params.to);
  }
  return search;
}

export function withDepot(path: string, depot?: string): string {
  if (!depot) return path;
  return `${path}${path.includes("?") ? "&" : "?"}depot=${encodeURIComponent(depot)}`;
}

export function nameOfDepot(
  depots: readonly Depot[] | null,
  depot: string | undefined,
): string | undefined {
  return depots?.find((d) => d.id === depot)?.name;
}

export function hidingDepot(depot: string | undefined, name: string | undefined): string[] {
  return depot === undefined ? [] : [name ?? absenceLabel("hidingDepot")];
}
