import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { cssRules, declarations } from "../test/cssRules";
import { Select } from "./Select";
import selectCss from "./Select.css?raw";
import inputCss from "./TextInput.css?raw";

const options = [
  { value: "CRITICAL", label: "Critical" },
  { value: "WARNING", label: "Warning" },
];

function declared(el: Element): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rule of cssRules(selectCss)) {
    if (!rule.selectors.some((s) => el.matches(s))) continue;
    for (const { property, value } of declarations(rule.body)) out[property] = value;
  }
  return out;
}

describe("Select", () => {
  it("is a native select with the caller's options and props", async () => {
    const onChange = vi.fn();
    const { container } = render(
      <Select aria-label="Severity" options={options} name="severity" onChange={onChange} />,
    );
    const select = screen.getByRole("combobox", { name: "Severity" });
    expect(select.tagName).toBe("SELECT");
    expect(select).toHaveAttribute("name", "severity");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Critical",
      "Warning",
    ]);
    await userEvent.selectOptions(select, "WARNING");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(select).toHaveValue("WARNING");
    expect(container.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });

  it("offers a placeholder that cannot be chosen back", () => {
    render(<Select aria-label="Rule" options={options} placeholder="Any rule" defaultValue="" />);
    const placeholder = screen.getByRole("option", { name: "Any rule" });
    expect(placeholder).toBeDisabled();
    expect(placeholder).toHaveValue("");
    expect(screen.getByRole("combobox", { name: "Rule" })).toHaveValue("");
  });

  it("keeps what was chosen, by its name, when it leaves the list", () => {
    const props = { "aria-label": "Severity", onChange: vi.fn(), value: "WARNING" };
    const { rerender } = render(<Select {...props} options={options} />);
    rerender(<Select {...props} options={[options[0]]} />);
    const select = screen.getByRole("combobox", { name: "Severity" });
    expect(select).toHaveValue("WARNING");
    expect(select).toHaveDisplayValue("Warning (no longer listed)");

    rerender(<Select {...props} options={options} />);
    expect(select).toHaveDisplayValue("Warning");
    rerender(<Select {...props} value="CRITICAL" options={[options[0]]} />);
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Critical"]);
  });

  it("never shows its first choice for a value that is not in the list", () => {
    render(<Select aria-label="Severity" value="OLD" onChange={vi.fn()} options={options} />);
    expect(screen.getByRole("combobox")).toHaveDisplayValue("Not listed");
  });

  it("flags its frame when invalid", () => {
    render(<Select aria-label="Rule" options={options} aria-invalid size="glove" />);
    const frame = screen.getByRole("combobox", { name: "Rule" }).parentElement;
    expect(frame).toHaveAttribute("data-invalid", "true");
    expect(frame).toHaveClass("tr-input", "tr-input--glove");
  });

  it("disables only the options marked disabled", () => {
    render(
      <Select aria-label="Severity" options={[options[0], { ...options[1], disabled: true }]} />,
    );
    expect(screen.getByRole("option", { name: "Critical" })).toBeEnabled();
    expect(screen.getByRole("option", { name: "Warning" })).toBeDisabled();
  });

  it("draws its chevron over the select, so a click on it reaches the select", () => {
    const { container } = render(<Select aria-label="Rule" options={options} />);
    const select = screen.getByRole("combobox", { name: "Rule" });
    const chevron = container.querySelector("svg");
    expect(chevron).not.toBeNull();
    if (chevron === null) return;
    expect(chevron.parentElement).toBe(select.parentElement);
    expect(declared(chevron)).toMatchObject({ position: "absolute", "pointer-events": "none" });
    expect(declared(select.parentElement!)).toMatchObject({
      position: "relative",
      "--tr-input-pad-end": "calc(2 * var(--space-3) + 18px)",
    });
  });

  it("offers the hand only while it can be opened", () => {
    const { rerender } = render(<Select aria-label="Rule" options={options} />);
    const select = screen.getByRole("combobox", { name: "Rule" });
    expect(declared(select)).toMatchObject({ cursor: "pointer" });

    rerender(<Select aria-label="Rule" options={options} disabled />);
    expect(declared(select)).toMatchObject({ cursor: "not-allowed" });
  });

  it("ends its text where the frame's end padding says", () => {
    const { container } = render(<Select aria-label="Rule" options={options} />);
    const padding = cssRules(inputCss)
      .filter((rule) => rule.selectors.some((s) => container.querySelector("select")?.matches(s)))
      .flatMap((rule) => declarations(rule.body))
      .filter((d) => d.property === "padding");
    expect(padding.map((d) => d.value)).toEqual([
      "0 var(--tr-input-pad-end, var(--space-3)) 0 var(--space-3)",
    ]);
  });
});
