import { useQuery, type QueryClient } from "@tanstack/react-query";

import { apiGet } from "../api/client";
import { getDevTenantId } from "../api/devTenant";
import { fetchNow } from "../api/fetchNow";
import { FIVE_MINUTES } from "../api/queryClient";
import type { TripUnit } from "../api/trips";
import { useActor } from "../auth/actorContext";
import type { SubmitPayload } from "../capture/payload";
import { useOutbox, waitingToSend } from "../capture/useOutbox";
import type { Loadable } from "../office/Load";
import { tenantDayIso } from "../time/tenantTime";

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

export const myTasksQuery = (): Loadable<MyTask[]> => ({
  what: "your inspections",
  queryKey: ["my-tasks", tenantKey()],
  queryFn: () => apiGet<MyTask[]>("/api/my/tasks"),
  gcTime: FIVE_MINUTES,
});

export const myTripQuery = (): Loadable<MyTrip> => ({
  what: "your trip",
  queryKey: ["my-trip", tenantKey()],
  queryFn: () => apiGet<MyTrip>("/api/my/trip"),
  gcTime: FIVE_MINUTES,
});

function mayAnswerTask(inspection: SubmitPayload, task: MyTask, timeZone: string | null): boolean {
  if (inspection.task_id === task.id) return true;
  if (!inspection.readings.some((r) => r.vehicle_id === task.vehicleId)) return false;
  if (timeZone === null) return true;
  const day = (instant: string) => tenantDayIso(new Date(instant), timeZone);
  return day(task.dueAt) <= day(inspection.submitted_at);
}

export async function takeAnsweredTasksOff(
  client: QueryClient,
  sent: SubmitPayload,
  timeZone: string | null,
): Promise<void> {
  const { queryKey } = myTasksQuery();
  await client.cancelQueries({ queryKey });
  client.setQueryData<MyTask[]>(
    queryKey,
    (tasks) => tasks?.filter((t) => !mayAnswerTask(sent, t, timeZone)),
    { updatedAt: client.getQueryState(queryKey)?.dataUpdatedAt },
  );
  await client.invalidateQueries({ queryKey });
}

export async function refreshDriverHome(client: QueryClient): Promise<void> {
  await Promise.all([fetchNow(client, myTasksQuery()), fetchNow(client, myTripQuery())]);
}

export function useTasksToDo() {
  const waiting = waitingToSend(useOutbox());
  const timeZone = useActor()?.timezone ?? null;
  return {
    ...myTasksQuery(),
    select: (tasks: MyTask[]) =>
      tasks.filter((t) => !waiting.some((inspection) => mayAnswerTask(inspection, t, timeZone))),
  };
}

export function useMyTasks(enabled: boolean) {
  return useQuery({ ...useTasksToDo(), enabled });
}
