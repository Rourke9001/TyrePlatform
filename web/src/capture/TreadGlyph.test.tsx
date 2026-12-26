import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";

import { expectNothingForbiddenSpoken } from "../test/spoken";
import { TreadGlyph } from "./TreadGlyph";

describe("TreadGlyph", () => {
  it("moves the centreline between sides and leaves the reading digits in place", () => {
    const { container, rerender } = render(<TreadGlyph side="LEFT" count={3} />);
    const left = screen.getByRole("img", { name: /left side of the vehicle/i });
    expect(left).toHaveAttribute("data-side", "LEFT");
    expect(left.querySelector("line")).toHaveAttribute("x1", "92");
    const leftTexts = left.querySelectorAll("text");
    const leftFirstX = leftTexts[0].getAttribute("x");
    const leftLastX = leftTexts[leftTexts.length - 1].getAttribute("x");

    rerender(<TreadGlyph side="RIGHT" count={3} />);
    const right = screen.getByRole("img", { name: /right side of the vehicle/i });
    expect(right).toHaveAttribute("data-side", "RIGHT");
    expect(right.querySelector("line")).toHaveAttribute("x1", "8");
    const rightTexts = right.querySelectorAll("text");
    expect(rightTexts[0].getAttribute("x")).toBe(leftFirstX);
    expect(Number(leftFirstX)).toBeLessThan(Number(leftLastX));
    expect(Number(rightTexts[0].getAttribute("x"))).toBeLessThan(
      Number(rightTexts[rightTexts.length - 1].getAttribute("x")),
    );
    expectNothingForbiddenSpoken(container, /right side of the vehicle/i);
  });

  it("numbers the readings 1 to count, left to right, on either side", () => {
    const { rerender } = render(<TreadGlyph side="LEFT" count={3} />);
    expect(screen.getByRole("img").textContent).toBe("123");

    rerender(<TreadGlyph side="RIGHT" count={3} />);
    expect(screen.getByRole("img").textContent).toBe("123");
  });
});
