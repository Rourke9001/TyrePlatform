import { apiGet, apiPost } from "./client";

export type ResponsibleVia = "TRIP" | "NOMINATION" | "MOTIVE_NOMINATION";

export interface UnitTask {
  id: string;
  vehicleId: string;
  fleetNumber: string;
  dueAt: string;
  state: string;
  overdue: boolean;
  escalated: boolean;
  responsibleUserId: string | null;
  responsibleDisplayName: string | null;
  responsibleVia: ResponsibleVia | null;
}

export interface NewTask {
  dueOn?: string;
  nomineeUserId?: string;
}

export function fetchUnitTasks(unitId: string): Promise<UnitTask[]> {
  return apiGet<UnitTask[]>(`/api/vehicles/${unitId}/inspection-tasks`);
}

export function scheduleTask(unitId: string, body: NewTask): Promise<UnitTask> {
  return apiPost<UnitTask>(`/api/vehicles/${unitId}/inspection-tasks`, body);
}

export function nominate(taskId: string, body: { userId: string }): Promise<UnitTask> {
  return apiPost<UnitTask>(`/api/inspection-tasks/${taskId}/nominations`, body);
}
