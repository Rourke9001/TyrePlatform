// When the tyre sheet asks for a photograph, and how the ask is recorded
// (spec D4; FR-INS-039 and FR-CFG-020 as revised by E-61; U287 item 3). The
// one rule for it: judged from capture's own warnings, as every capture
// warning is (CLAUDE.md, the three-tier pin).

import type { RecordedWarning } from "./draft";
import type { AddPhotoFailure, PhotoSettings } from "./photoQueue";
import { PHOTO_ASKED, type Warning, type WarningCode } from "./warnings";

// Under on_exception a tyre at or below the removal threshold, or uneven by
// the configured spread (U287 item 3). Damage and pressure ask for none. A
// position without its treads is not sent, so it is never asked.
export function photoAsked(
  requirement: PhotoSettings["requirement"] | null,
  warnings: readonly { code: WarningCode }[],
  treadsComplete: boolean,
): boolean {
  if (!treadsComplete) return false;
  if (requirement === "mandatory") return true;
  if (requirement === "on_exception") {
    return warnings.some((w) => w.code === "FR-INS-036" || w.code === "FR-INS-041");
  }
  return false;
}

// FR-INS-040 and DR-021: each warning shown and the driver's response, null
// when the sheet closed unanswered, then the ask with the same response.
export function recordWarnings(
  warnings: readonly Warning[],
  asked: boolean,
  answered: boolean,
): RecordedWarning[] {
  const out: RecordedWarning[] = warnings.map((w) => ({
    code: w.code,
    enteredValue: w.enteredValue,
    response: answered ? (w.requiresConfirmation ? "CONFIRMED" : "ACKNOWLEDGED") : null,
  }));
  if (asked) {
    out.push({ code: PHOTO_ASKED, enteredValue: null, response: answered ? "ACKNOWLEDGED" : null });
  }
  return out;
}

export const PHOTO_REASON = "This fleet asks for a photo of this tyre.";

// Shown under the Photo button, never as a dialog (U145). no_room has its
// own notice (FR-OFF-008).
export function photoRefusalWords(reason: Exclude<AddPhotoFailure, "no_room">): string {
  switch (reason) {
    case "limit":
      return "This tyre has all the photos it can take.";
    case "undecodable":
      return "The phone could not read that photo. Take it again.";
    case "too_large":
      return "That photo is too large to send. Take it again.";
    case "encode_failed":
    case "write_failed":
    case "no_draft":
      return "Could not keep that photo. Take it again.";
  }
}
