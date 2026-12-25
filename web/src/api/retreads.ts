import { apiGet, apiPost } from "./client";

export interface RetreadJob {
  id: string;
  tyreId: string;
  displayCode: string;
  depotName: string;
  sentAt: string;
  daysOut: number;
  patternId: string | null;
  patternName: string | null;
}

export function fetchRetreadJobs(): Promise<RetreadJob[]> {
  return apiGet<RetreadJob[]>("/api/retread-jobs?open=true");
}

export interface RetreadReturn {
  returnedOn: string;
  casingAccepted: boolean;
  reportReference: string;
  retreadCost?: string;
  postTreadMm?: string;
  casingValue?: string;
  newPatternId?: string;
}

export function logRetreadReturn(jobId: string, body: RetreadReturn): Promise<void> {
  return apiPost<void>(`/api/retread-jobs/${jobId}/return`, body);
}
