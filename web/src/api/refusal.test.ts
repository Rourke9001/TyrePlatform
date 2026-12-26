import { describe, expect, expectTypeOf, it } from "vitest";

import { ApiError } from "./apiError";
import { refusalMessage, type RefusalWording } from "./refusal";
import type { RefusalCode } from "./refusalCode";

const WORDING: RefusalWording = {
  speakable: ["TY012"],
  forbidden: "You may not.",
  fallback: "It did not work.",
};

describe("refusalMessage", () => {
  it("speaks the server's words for a code the screen speaks, and for a conflict", () => {
    expect(refusalMessage(new ApiError(422, "no such tyre", "TY012"), WORDING)).toBe(
      "no such tyre",
    );
    expect(refusalMessage(new ApiError(409, "changed since", "conflict"), WORDING)).toBe(
      "changed since",
    );
  });

  it("keeps the screen's own words for every other failure", () => {
    expect(refusalMessage(new ApiError(422, "a rate", "TY013"), WORDING)).toBe("It did not work.");
    expect(refusalMessage(new ApiError(403, "no", "forbidden"), WORDING)).toBe("You may not.");
    expect(refusalMessage(new TypeError("Failed to fetch"), WORDING)).toBe("It did not work.");
  });
});

describe("RefusalCode", () => {
  it("names the codes a route can answer with, and no other word", () => {
    expectTypeOf<"TY012">().toExtend<RefusalCode>();
    expectTypeOf<"photo_too_large">().toExtend<RefusalCode>();
    expectTypeOf<"TY999">().not.toExtend<RefusalCode>();
    expectTypeOf<"_comment">().not.toExtend<RefusalCode>();
    expectTypeOf<string>().not.toExtend<RefusalCode>();
  });

  it("leaves out a TY code that no route can reach", () => {
    expectTypeOf<"TY001">().not.toExtend<RefusalCode>();
  });
});
