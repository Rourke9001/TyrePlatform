import { useQuery, type QueryClient } from "@tanstack/react-query";

import { apiGet } from "../api/client";
import { getDevTenantId } from "../api/devTenant";
import { fetchNow } from "../api/fetchNow";

export interface MyTask {
  id: string;
  vehicleId: string;
  fleetNumber: string;
  dueAt: string;
  state: string;
  overdue: boolean;
  captureVehicleId: string;
}

export interface TripUnit {
  vehicleId: string;
  fleetNumber: string;
}

export interface MyTrip {
  trip: { motive: TripUnit; trailers: TripUnit[] } | null;
}

const tenantKey = () => getDevTenantId() ?? "default";

export const myTasksQuery = () => ({
  queryKey: ["my-tasks", tenantKey()],
  queryFn: () => apiGet<MyTask[]>("/api/my/tasks"),
});

export const myTripQuery = () => ({
  queryKey: ["my-trip", tenantKey()],
  queryFn: () => apiGet<MyTrip>("/api/my/trip"),
});

export function takeTaskOff(client: QueryClient, taskId: string | null): void {
  client.setQueryData<MyTask[]>(myTasksQuery().queryKey, (tasks) =>
    tasks?.filter((t) => t.id !== taskId),
  );
}

export async function refreshDriverHome(client: QueryClient): Promise<void> {
  await Promise.all([fetchNow(client, myTasksQuery()), fetchNow(client, myTripQuery())]);
}

export function useMyTasks() {
  return useQuery(myTasksQuery());
}

export function useMyTrip() {
  return useQuery(myTripQuery());
}
