import { apiGet, apiPost } from "./client";
import type { ExceptionRow } from "./dashboard";
import type { ExceptionPhoto } from "./photos";

export interface Assignee {
  userId: string;
  displayName: string;
  role: string;
}

export interface TimelineEntry {
  at: string;
  actorId: string | null;
  actorName: string | null;
  stateBefore: string | null;
  stateAfter: string;
  assigneeBeforeName: string | null;
  assigneeAfterId: string | null;
  assigneeAfterName: string | null;
  note: string | null;
  closedBecause: string | null;
  inspectionId: string | null;
  inspectionAt: string | null;
}

export interface ExceptionRecord {
  exception: ExceptionRow;
  raisedInspectionId: string;
  raisedInspectionAt: string;
  actionNote: string | null;
  resolutionNote: string | null;
  closedById: string | null;
  closedByName: string | null;
  closedBecause: string | null;
  resolvingEventId: string | null;
  resolvingEventType: string | null;
  resolvingEventAt: string | null;
  resolvingInspectionId: string | null;
  resolvingInspectionAt: string | null;
  moves: string[];
  assignees: Assignee[] | null;
  timeline: TimelineEntry[];
  photos?: ExceptionPhoto[];
  photoOwed?: string[];
}

export function fetchException(id: string): Promise<ExceptionRecord> {
  return apiGet<ExceptionRecord>(`/api/exceptions/${id}`);
}

export function acknowledgeException(id: string): Promise<ExceptionRecord> {
  return apiPost<ExceptionRecord>(`/api/exceptions/${id}/acknowledge`, {});
}

export function markExceptionActioned(id: string, note: string | null): Promise<ExceptionRecord> {
  return apiPost<ExceptionRecord>(`/api/exceptions/${id}/action`, { note });
}

export function closeException(id: string, note: string): Promise<ExceptionRecord> {
  return apiPost<ExceptionRecord>(`/api/exceptions/${id}/close`, { note });
}

export function assignException(id: string, userId: string | null): Promise<ExceptionRecord> {
  return apiPost<ExceptionRecord>(`/api/exceptions/${id}/assignee`, { userId });
}
