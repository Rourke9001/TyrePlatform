import type { ExceptionRecord } from "../api/exceptions";
import {
  absenceLabel,
  damageDetailText,
  exceptionClosureLabel,
  subjectPositionLabel,
  TIMELINE_WORDS,
} from "../domain/vocabulary";
import { measureText } from "./exceptions.view";

// One exception record as its page shows it (ADR-0022, TYRE-243 D9). The
// server decides which moves the state allows and orders the timeline; this
// only words them.

type Instant = (at: string) => string;

export function recordHeading(r: ExceptionRecord): string {
  return `${r.exception.ruleName} (${r.exception.ruleCode})`;
}

// Where the subject was when the record was raised (D1).
export function recordSubject(r: ExceptionRecord): string {
  const e = r.exception;
  const where =
    e.subjectType === "VEHICLE"
      ? subjectPositionLabel(e.subjectType, e.positionCode, e.positionCode2, e.isSpare)
      : `position ${subjectPositionLabel(e.subjectType, e.positionCode, e.positionCode2, e.isSpare)}`;
  const parts = [e.fleetNumber, where];
  if (e.displayCode !== null) parts.push(`tyre ${e.displayCode}`);
  return parts.join(", ");
}

// The list's column header and cell words, one wording (red team round 2
// M1); FR-EXC-015's last seen beside when the platform raised it.
export function recordMeasureLine(r: ExceptionRecord, formatInstant: Instant): string {
  const e = r.exception;
  // FR-EXC-028 measures nothing; its record says what the driver saw (U287
  // item 4(f)).
  const what =
    e.ruleCode === "FR-EXC-028"
      ? damageDetailText(e.detail)
      : `Measure against threshold: ${measureText(e)}.`;
  return `${what} Last seen ${formatInstant(e.observedAt)}. Raised ${formatInstant(e.raisedAt)}.`;
}

export interface Worded {
  text: string;
  link?: string;
}

function unitPath(r: ExceptionRecord): string {
  return `/fleet/units/${r.exception.vehicleId}`;
}

function inspectionPath(r: ExceptionRecord, inspectionId: string): string {
  return `${unitPath(r)}/inspections/${inspectionId}`;
}

// How a closed record closed, from closed_because (D9). A move between two
// rules of one family closes as cleared, so the words say the rule no
// longer fired, not that the tyre is fine (spec D2).
export function closureText(r: ExceptionRecord, formatInstant: Instant): Worded | null {
  if (r.exception.open) return null;
  const at = (t: string | null) => (t === null ? absenceLabel("undated") : formatInstant(t));
  switch (r.closedBecause) {
    case "BY_HAND":
      return {
        text: `Closed by ${r.closedByName ?? absenceLabel("unknown")} on ${at(r.exception.closedAt)}: ${r.resolutionNote ?? ""}`,
      };
    case "TYRE_LEFT":
      if (r.resolvingEventId === null) {
        return {
          text: "Closed by the system: the tyre is no longer at this position, and no removal or rotation is on record",
        };
      }
      return {
        text: `Closed by the system when the tyre was ${r.resolvingEventType === "ROTATED" ? "rotated" : "removed"} on ${at(r.resolvingEventAt)}`,
        link: unitPath(r),
      };
    case "CLEARED":
      return {
        text: `Closed by the system: no longer under this rule at the inspection of ${at(r.resolvingInspectionAt)}`,
        link:
          r.resolvingInspectionId === null ? undefined : inspectionPath(r, r.resolvingInspectionId),
      };
    case "RULE_DISABLED":
      return { text: "Closed by the system when the rule was turned off" };
    case "INSPECTION_VOIDED":
      return { text: "Closed by the system when the inspection it was last seen on was voided" };
    default:
      return { text: `Closed: ${exceptionClosureLabel(r.closedBecause ?? "")}` };
  }
}

export interface TimelineRow {
  key: string;
  at: string;
  who: string;
  what: string;
  link?: string;
}

// In the server's order, never re-sorted: entries of one transaction share
// their instant, and only the server knows their write order (red team
// round 2 M11).
export function timelineRows(r: ExceptionRecord, formatInstant: Instant): TimelineRow[] {
  return r.timeline.map((t, i) => {
    const row = {
      key: `${t.at}#${String(i)}`,
      at: formatInstant(t.at),
      who: t.actorName ?? TIMELINE_WORDS.system,
    };
    if (t.stateBefore === null) {
      return {
        ...row,
        what: TIMELINE_WORDS.raisedFrom(formatInstant(t.inspectionAt ?? r.raisedInspectionAt)),
        link: inspectionPath(r, r.raisedInspectionId),
      };
    }
    if (t.stateAfter !== t.stateBefore) {
      const note = t.note === null ? "" : `: ${t.note}`;
      if (t.stateAfter === "ACKNOWLEDGED") return { ...row, what: TIMELINE_WORDS.acknowledged };
      if (t.stateAfter === "ACTIONED") return { ...row, what: `${TIMELINE_WORDS.actioned}${note}` };
      if (t.stateAfter === "CLOSED") {
        const why = t.note === null ? `: ${exceptionClosureLabel(t.closedBecause ?? "")}` : note;
        return { ...row, what: `${TIMELINE_WORDS.closed}${why}` };
      }
    }
    if (t.assigneeAfterId === null) return { ...row, what: TIMELINE_WORDS.unassigned };
    return {
      ...row,
      what: TIMELINE_WORDS.assignedTo(t.assigneeAfterName ?? absenceLabel("unknown")),
    };
  });
}

export type Move = "acknowledge" | "action" | "close" | "assign";

export function can(r: ExceptionRecord, move: Move): boolean {
  return r.moves.includes(move);
}
