import { describe, expect, it } from "vitest";

import { photoAsked, photoRefusalWords, recordWarnings } from "./photoAsk";
import type { Warning } from "./warnings";

const w036: Warning = {
  code: "FR-INS-036",
  requiresConfirmation: false,
  message: "At or below this fleet's 4mm replacement point. Report it.",
  enteredValue: "3",
};
const w041: Warning = {
  code: "FR-INS-041",
  requiresConfirmation: false,
  message: "5mm difference across this tyre.",
  enteredValue: "5",
};
const w031a: Warning = {
  code: "FR-INS-031a",
  requiresConfirmation: true,
  message: "600 kPa against the 800 kPa target. Check the gauge and confirm.",
  enteredValue: "600",
};

// Spec D4's table: the tenant's setting and the position's standing warnings
// decide whether a photograph is asked for (U287 item 3).
describe("photoAsked", () => {
  it("never asks under optional, or where an older API served no setting", () => {
    expect(photoAsked("optional", [w036], true)).toBe(false);
    expect(photoAsked(null, [w036], true)).toBe(false);
  });

  it("asks on exception for a tyre at the removal threshold or uneven by the spread", () => {
    expect(photoAsked("on_exception", [w036], true)).toBe(true);
    expect(photoAsked("on_exception", [w041], true)).toBe(true);
  });

  it("does not ask on exception for a pressure warning or a clean tyre", () => {
    expect(photoAsked("on_exception", [w031a], true)).toBe(false);
    expect(photoAsked("on_exception", [], true)).toBe(false);
  });

  it("asks for every tyre under mandatory", () => {
    expect(photoAsked("mandatory", [], true)).toBe(true);
  });

  it("never asks before the treads are read, since such a position is not sent", () => {
    expect(photoAsked("mandatory", [], false)).toBe(false);
    expect(photoAsked("on_exception", [w036], false)).toBe(false);
  });
});

// FR-INS-040 and DR-021: what the phone showed and what the driver did,
// with the ask as one more entry (spec D4, The record).
describe("recordWarnings", () => {
  it("records each warning's response and the ask when answered", () => {
    expect(recordWarnings([w036, w031a], true, true)).toEqual([
      { code: "FR-INS-036", enteredValue: "3", response: "ACKNOWLEDGED" },
      { code: "FR-INS-031a", enteredValue: "600", response: "CONFIRMED" },
      { code: "FR-INS-039", enteredValue: null, response: "ACKNOWLEDGED" },
    ]);
  });

  it("records no response where the driver left without answering", () => {
    expect(recordWarnings([w036], true, false)).toEqual([
      { code: "FR-INS-036", enteredValue: "3", response: null },
      { code: "FR-INS-039", enteredValue: null, response: null },
    ]);
  });

  it("records no ask where none was made", () => {
    expect(recordWarnings([w036], false, true).map((w) => w.code)).toEqual(["FR-INS-036"]);
  });
});

describe("photoRefusalWords", () => {
  it("says what each refusal means and what to do", () => {
    expect(photoRefusalWords("limit")).toBe("This tyre has all the photos it can take.");
    expect(photoRefusalWords("undecodable")).toBe(
      "The phone could not read that photo. Take it again.",
    );
    expect(photoRefusalWords("too_large")).toBe("That photo is too large to send. Take it again.");
    for (const reason of ["encode_failed", "write_failed", "no_draft"] as const) {
      expect(photoRefusalWords(reason)).toBe("Could not keep that photo. Take it again.");
    }
  });
});
