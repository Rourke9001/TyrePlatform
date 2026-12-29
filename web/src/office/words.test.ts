import { describe, expect, it } from "vitest";

import { backTo, inHand, inHandShortly, loading, nothingInHand } from "./words";

const spoken = ({ lead, rest }: { lead: string; rest: string }) => `${lead} ${rest}`.trim();

describe("nothingInHand", () => {
  it.each([
    [
      "no signal",
      "You have no signal. We will load this truck when it is back.",
      { button: false },
    ],
    [
      "no answer",
      "We could not load this truck. The server could not be reached. Check your connection, then try again.",
      { button: true },
    ],
    ["failed", "We could not load this truck. Something went wrong on our side.", { button: true }],
    [
      "not renewed",
      "We could not confirm your sign-in, so we could not load this truck.",
      { button: true },
    ],
    ["signed out", "We could not load this truck.", { button: false }],
    [
      "refused",
      "You are not allowed to see this truck. Ask a controller if you need it.",
      { button: false },
    ],
    [
      "missing",
      "We could not find this truck. It may have been removed, or it may be outside your depots.",
      { button: false },
    ],
  ] as const)("%s", (trouble, words, { button }) => {
    const said = nothingInHand("this truck", trouble);
    expect(spoken(said)).toBe(words);
    expect(said.button).toBe(button);
  });

  it("gives the server's own sentence for a setting with no value", () => {
    const says = "The removal threshold is not set.";
    expect(nothingInHand("the tyres at risk", "failed", { says })).toEqual({
      lead: "We could not load the tyres at risk.",
      rest: says,
      button: true,
    });
  });

  it.each([
    ["no answer", "We still could not load this truck."],
    ["failed", "We still could not load this truck."],
    ["not renewed", "We still could not confirm your sign-in, so we could not load this truck."],
  ] as const)("says still after a press that failed: %s", (trouble, lead) => {
    expect(nothingInHand("this truck", trouble, { still: true }).lead).toBe(lead);
  });

  it.each([
    ["no signal", "You have no signal. We will check the colours of the tyres when it is back."],
    [
      "no answer",
      "We could not check the colours of the tyres. The server could not be reached. Check your connection, then try again.",
    ],
    [
      "not renewed",
      "We could not confirm your sign-in, so we could not check the colours of the tyres.",
    ],
  ] as const)("says check for a value that must not be drawn any more: %s", (trouble, words) => {
    expect(spoken(nothingInHand("the colours of the tyres", trouble, { verb: "check" }))).toBe(
      words,
    );
  });
});

describe("inHandShortly", () => {
  it.each([
    ["no answer", false, "Not checked. Read at 13:52."],
    ["failed", false, "Not checked. Read at 13:52."],
    ["failed", true, "Still not checked. Read at 13:52."],
    ["no signal", true, "No signal. Read at 13:52."],
    ["not renewed", true, "Sign-in not confirmed. Read at 13:52."],
  ] as const)("%s, still: %s", (trouble, still, words) => {
    expect(spoken(inHandShortly(trouble, "at 13:52", still))).toBe(words);
  });
});

describe("inHand", () => {
  it.each([
    ["no signal", "You have no signal. What you see was read at 13:52."],
    [
      "no answer",
      "We could not check this truck. The server could not be reached. What you see was read at 13:52.",
    ],
    ["failed", "We could not check this truck. What you see was read at 13:52."],
    [
      "not renewed",
      "We could not confirm your sign-in, so we could not check this truck. What you see was read at 13:52.",
    ],
  ] as const)("%s", (trouble, words) => {
    expect(spoken(inHand(["this truck"], trouble, "at 13:52"))).toBe(words);
  });

  it("puts the server's own sentence before the time", () => {
    const says = "The removal threshold is not set.";
    expect(spoken(inHand(["the spares"], "failed", "at 13:52", { says }))).toBe(
      "We could not check the spares. The removal threshold is not set. What you see was read at 13:52.",
    );
  });

  it("says still after a press that failed", () => {
    expect(inHand(["this truck"], "no answer", "at 13:52", { still: true }).lead).toBe(
      "We still could not check this truck.",
    );
  });

  it.each([
    [2, "this truck and its trip"],
    [3, "this truck, its trip and the drivers"],
    [4, "this truck, its trip, the drivers and 1 more"],
    [12, "this truck, its trip, the drivers and 9 more"],
  ])("names %i reads", (count, names) => {
    const more = Array.from({ length: 9 }, (_, i) => `list ${i}`);
    const whats = ["this truck", "its trip", "the drivers", ...more].slice(0, count);
    expect(inHand(whats, "failed", "at 13:52").lead).toBe(`We could not check ${names}.`);
  });
});

it("says what is loading, and where a way back leads", () => {
  expect(loading("this truck")).toBe("Loading this truck…");
  expect(backTo("Units")).toBe("Back to Units");
});
