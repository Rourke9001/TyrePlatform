import type { RecordedWarning } from "./draft";
import type { AddPhotoFailure, PhotoSettings } from "./photoQueue";
import {
  BELOW_REMOVAL,
  PHOTO_ASKED,
  UNEVEN_TREAD,
  type Warning,
  type WarningCode,
} from "./warnings";

export function photoAsked(
  requirement: PhotoSettings["requirement"] | null,
  warnings: readonly { code: WarningCode }[],
  treadsComplete: boolean,
): boolean {
  if (!treadsComplete) return false;
  if (requirement === "mandatory") return true;
  if (requirement === "on_exception") {
    return warnings.some((w) => w.code === BELOW_REMOVAL || w.code === UNEVEN_TREAD);
  }
  return false;
}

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
