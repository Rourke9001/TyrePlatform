import { apiGet, apiPost } from "./client";

export interface ReportedDifference {
  id: string;
  inspectionId: string;
  startedAt: string;
  submittedAt: string;
  driver: { id: string; displayName: string };
  rig: { id: string; motiveFleetNumber: string; members: string[] };
  observed: string[];
  removed: string[];
  stale: boolean;
}

export function fetchReportedDifferences(): Promise<ReportedDifference[]> {
  return apiGet<ReportedDifference[]>("/api/combinations/observations");
}

export function applyReportedDifference(
  id: string,
  body: { note?: string },
): Promise<{ resultingRigId: string | null }> {
  return apiPost<{ resultingRigId: string | null }>(
    `/api/combinations/observations/${id}/apply`,
    body,
  );
}

export function dismissReportedDifference(id: string, body: { note: string }): Promise<void> {
  return apiPost<void>(`/api/combinations/observations/${id}/dismiss`, body);
}
