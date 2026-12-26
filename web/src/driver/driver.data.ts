import { useQuery, type QueryClient } from "@tanstack/react-query";

import { apiGet } from "../api/client";
import { getDevTenantId } from "../api/devTenant";
import { fetchNow } from "../api/fetchNow";
import type { TripUnit } from "../api/trips";
import { useOutbox, waitsToSend } from "../capture/useOutbox";

export interface MyTask {
  id: string;
  vehicleId: string;
  fleetNumber: string;
  dueAt: string;
  state: string;
  overdue: boolean;
  captureVehicleId: string;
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

export function useMyTasks(enabled = true) {
  const queue = useOutbox();
  return useQuery({
    ...myTasksQuery(),
    enabled,
    select: (tasks: MyTask[]) => tasks.filter((t) => !waitsToSend(queue, t.id)),
  });
}

export function useMyTrip() {
  return useQuery(myTripQuery());
}
