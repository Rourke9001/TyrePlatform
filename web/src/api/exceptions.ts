import { apiGet, apiPost } from "./client";
import type { ExceptionRow } from "./dashboard";
import type { ExceptionPhoto } from "./photos";

// Wire shapes of one exception record and its moves
// (api/internal/httpapi/exceptions.go, exception_moves.go; TYRE-243 D7,
// D8). Instants are UTC strings; codes stay strings, since the server owns
// them.

export interface Assignee {
  userId: string;
  displayName: string;
  role: string;
}

export interface TimelineEntry {
  at: string;
  actorId: string | null;
  // Null for the system: the pass binds no actor.
  actorName: string | null;
  // Null on the entry that raised the record.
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
  // The moves the record's state allows the actor; [] without
  // ManageExceptions.
  moves: string[];
  // Null without ManageExceptions, and on a closed record.
  assignees: Assignee[] | null;
  // Newest first, in the server's order.
  timeline: TimelineEntry[];
  // TYRE-152 (spec D5, Lead's call 3): optional because a new web build can
  // meet an older API that sends none; read as photos ?? [].
  photos?: ExceptionPhoto[];
  // TYRE-448 (spec D2): the record's position codes whose reading in the
  // inspection it was last seen on asked for a photograph that has not
  // arrived; optional for the same reason.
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
