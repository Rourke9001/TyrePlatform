import { apiGet, apiPost } from "./client";

// Wire shape of a driver's tyre report (TYRE-448, FR-INS-027 as revised by
// E-59). id is the listed report's warning; reports counts the inspections
// that flagged this tyre at this position since the matter was last settled.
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

// The reason is required and that rule is the database's (TY022 "a
// dismissal carries a reason"); the form's disabled button is a convenience.
export function dismissTyreDifference(id: string, body: { note: string }): Promise<void> {
  return apiPost<void>(`/api/tyre-differences/${id}/dismiss`, body);
}
