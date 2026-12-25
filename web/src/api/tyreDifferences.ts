import { apiGet, apiPost } from "./client";

export interface TyreDifference {
  id: string;
  inspectionId: string;
  startedAt: string;
  submittedAt: string;
  driver: { id: string; displayName: string };
  unit: { id: string; fleetNumber: string };
  position: { id: string; code: string };
  tyre: { id: string; code: string };
  reports: number;
}

export function fetchTyreDifferences(): Promise<TyreDifference[]> {
  return apiGet<TyreDifference[]>("/api/tyre-differences");
}

export function dismissTyreDifference(id: string, body: { note: string }): Promise<void> {
  return apiPost<void>(`/api/tyre-differences/${id}/dismiss`, body);
}
