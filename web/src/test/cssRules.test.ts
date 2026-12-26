import { describe, expect, it } from "vitest";

import { ruleBody } from "./cssRules";

const sheet = `
/* .a { color: old; } */
.a,
.b:has(:focus, .c) {
  color: red; /* a note */
  width: 1px;
}
@media (max-width: 480px) {
  .d { color: blue; }
}`;

describe("ruleBody", () => {
  it.each([".a", ".b:has(:focus, .c)"])("reads %s out of a group, without the comments", (one) => {
    expect(ruleBody(sheet, one).replace(/\s+/g, " ").trim()).toBe("color: red; width: 1px;");
  });

  it("reads a rule inside a media query", () => {
    expect(ruleBody(sheet, ".d").trim()).toBe("color: blue;");
  });

  it("throws when no rule has the selector", () => {
    expect(() => ruleBody(sheet, ".b")).toThrow("No rule for .b");
  });
});
