import { describe, expect, it } from "vitest";

import { priceMisshapen, treadMisshapen, withoutLeadingZeros } from "./figureShapes";

function refusedWhileTyping(misshapen: (text: string) => boolean, text: string): string[] {
  return [...text].map((_, i) => text.slice(0, i + 1)).filter(misshapen);
}

describe("the shape of a typed figure", () => {
  it("refuses nothing on the way to a good tread or price", () => {
    expect(refusedWhileTyping(treadMisshapen, "125.5")).toEqual([]);
    expect(refusedWhileTyping(priceMisshapen, "4319.91")).toEqual([]);
  });

  it("refuses the first digit or mark too many", () => {
    expect(refusedWhileTyping(treadMisshapen, "9.55")).toEqual(["9.55"]);
    expect(refusedWhileTyping(treadMisshapen, "1000")).toEqual(["1000"]);
    expect(refusedWhileTyping(priceMisshapen, "10.005")).toEqual(["10.005"]);
    expect(refusedWhileTyping(priceMisshapen, "1,2")).toEqual(["1,", "1,2"]);
    expect(refusedWhileTyping(priceMisshapen, "9..")).toEqual(["9.."]);
  });

  it.each([
    [" 000004500 ", "4500"],
    ["4500.00", "4500.00"],
    ["100", "100"],
    ["00.50", "0.50"],
    ["0.05", "0.05"],
    ["0", "0"],
    ["000", "0"],
  ])("reads %j as %j, without the zeros in front", (typed, read) => {
    expect(withoutLeadingZeros(typed)).toBe(read);
    expect(priceMisshapen(read)).toBe(false);
  });
});
