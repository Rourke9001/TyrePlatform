import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { cssRules, ruleBody } from "../test/cssRules";
import baseCss from "./base.css?raw";
import { TextInput } from "./TextInput";
import inputCss from "./TextInput.css?raw";

describe("the input frame's focus", () => {
  it("rings the frame in the platform colour whenever its control has focus", () => {
    const body = ruleBody(inputCss, ".tr-input:has(:focus-visible)");
    expect(body).toMatch(/outline:\s*3px solid var\(--interactive\)/);
    expect(body).toMatch(/outline-offset:\s*2px/);
  });

  it("keeps a focused control clear of the window's edges and of what covers them", () => {
    const page = ruleBody(baseCss, "html");
    for (const edge of ["top", "bottom"]) {
      expect(page).toContain(`--clear-${edge}: calc(var(--covered-${edge}) + var(--space-5));`);
    }
    expect(page).toMatch(/--covered-top:\s*var\(--appbar\)/);
    expect(page).toMatch(/scroll-padding-block:\s*var\(--clear-top\) var\(--clear-bottom\)/);
  });
});

describe("the input frame while its control is locked", () => {
  it.each([".tr-input:has(> [readonly])", ".tr-input--select:has(> :disabled)"])(
    "gives %s the one muted look, and leaves the border to the focus and to an error",
    (selector) => {
      const body = ruleBody(inputCss, selector);
      expect(body).toMatch(/border-color:\s*var\(--line\)/);
      expect(body).toMatch(/background:\s*var\(--surface-muted\)/);
      expect(body).toMatch(/color:\s*var\(--ink-secondary\)/);

      const order = cssRules(inputCss).flatMap((rule) => rule.selectors);
      expect(order.indexOf(selector)).toBeLessThan(order.indexOf(".tr-input:focus-within"));
      expect(order.indexOf(selector)).toBeLessThan(order.indexOf('.tr-input[data-invalid="true"]'));
    },
  );

  it("draws the words of a locked choice at full strength, whatever the browser does", () => {
    expect(ruleBody(inputCss, ".tr-input select:disabled")).toMatch(/opacity:\s*1/);
  });
});

describe("TextInput", () => {
  it("puts the control's props on the input and the class on its frame", async () => {
    const onChange = vi.fn();
    render(
      <TextInput
        aria-label="Odometer"
        name="odometer"
        data-testid="odo"
        className="extra"
        onChange={onChange}
      />,
    );
    const input = screen.getByRole("textbox", { name: "Odometer" });
    expect(input).toHaveAttribute("name", "odometer");
    expect(input).toHaveAttribute("data-testid", "odo");
    expect(input.parentElement).toHaveClass("tr-input", "extra");
    await userEvent.type(input, "12");
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("shows a caller's prefix and suffix beside the value", () => {
    render(<TextInput aria-label="Price" prefix="R" suffix="per tyre" />);
    const input = screen.getByRole("textbox", { name: "Price" });
    expect(input.previousElementSibling).toHaveTextContent("R");
    expect(input.nextElementSibling).toHaveTextContent("per tyre");
  });

  it("flags its frame when the input is invalid, and takes the glove and mono looks", () => {
    render(<TextInput aria-label="Fleet number" aria-invalid size="glove" mono />);
    const frame = screen.getByRole("textbox", { name: "Fleet number" }).parentElement;
    expect(frame).toHaveAttribute("data-invalid", "true");
    expect(frame).toHaveClass("tr-input--glove", "tr-input--mono");
  });

  it("leaves its frame unflagged when aria-invalid is false", () => {
    render(
      <>
        <TextInput aria-label="As a string" aria-invalid="false" />
        <TextInput aria-label="As a boolean" aria-invalid={false} />
      </>,
    );
    for (const name of ["As a string", "As a boolean"]) {
      const frame = screen.getByRole("textbox", { name }).parentElement;
      expect(frame).not.toHaveAttribute("data-invalid");
    }
  });
});
