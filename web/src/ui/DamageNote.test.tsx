import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { DamageNote } from "./DamageNote";
import chipsCss from "./ChoiceChips.css?raw";
import css from "./DamageNote.css?raw";
import inputCss from "./TextInput.css?raw";

const types = [
  { value: "CUT", label: "Cut" },
  { value: "BULGE", label: "Bulge" },
  { value: "OTHER", label: "Something else" },
];

describe("DamageNote", () => {
  it("offers the caller's damage types as one choice", async () => {
    const user = userEvent.setup();
    const onTypeChange = vi.fn<(value: string | null) => void>();
    render(
      <DamageNote
        types={types}
        type="BULGE"
        onTypeChange={onTypeChange}
        note=""
        onNoteChange={vi.fn()}
      />,
    );
    const group = screen.getByRole("radiogroup", { name: "Damage type" });
    const radios = Array.from(group.querySelectorAll('[role="radio"]'));
    expect(radios.map((r) => r.textContent)).toEqual(["Cut", "Bulge", "Something else"]);
    expect(screen.getByRole("radio", { name: "Bulge" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: "Cut" })).toHaveAttribute("aria-checked", "false");
    await user.click(screen.getByRole("radio", { name: "Something else" }));
    expect(onTypeChange).toHaveBeenCalledExactlyOnceWith("OTHER");
  });

  it("is one tab stop whose arrows move the choice", async () => {
    const user = userEvent.setup();
    function Harness() {
      const [type, setType] = useState<string | null>("CUT");
      return (
        <DamageNote
          types={types}
          type={type}
          onTypeChange={setType}
          note=""
          onNoteChange={vi.fn()}
        />
      );
    }
    render(<Harness />);
    await user.tab();
    expect(screen.getByRole("radio", { name: "Cut" })).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    const bulge = screen.getByRole("radio", { name: "Bulge" });
    expect(bulge).toHaveFocus();
    expect(bulge).toHaveAttribute("aria-checked", "true");
    await user.tab();
    expect(screen.getByRole("textbox", { name: "Note (optional)" })).toHaveFocus();
  });

  it("brings no damage type of its own", () => {
    render(
      <DamageNote types={[]} type={null} onTypeChange={vi.fn()} note="" onNoteChange={vi.fn()} />,
    );
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
  });

  it("labels the note and hands back what is typed", async () => {
    const user = userEvent.setup();
    const onNoteChange = vi.fn<(value: string) => void>();
    render(
      <DamageNote
        types={types}
        type="CUT"
        onTypeChange={vi.fn()}
        note="Sidewall"
        onNoteChange={onNoteChange}
      />,
    );
    const note = screen.getByRole("textbox", { name: "Note (optional)" });
    expect(note).toHaveValue("Sidewall");
    await user.type(note, "!");
    expect(onNoteChange).toHaveBeenLastCalledWith("Sidewall!");
  });

  it("shows the note only once a type is chosen", () => {
    const { rerender } = render(
      <DamageNote
        types={types}
        type={null}
        onTypeChange={vi.fn()}
        note=""
        onNoteChange={vi.fn()}
      />,
    );
    expect(screen.queryByRole("textbox", { name: "Note (optional)" })).toBeNull();
    rerender(
      <DamageNote types={types} type="CUT" onTypeChange={vi.fn()} note="" onNoteChange={vi.fn()} />,
    );
    expect(screen.getByRole("textbox", { name: "Note (optional)" })).toBeInTheDocument();
  });

  it("removes the damage when the chosen type is tapped again", async () => {
    const user = userEvent.setup();
    const onTypeChange = vi.fn<(value: string | null) => void>();
    render(
      <DamageNote
        types={types}
        type="CUT"
        onTypeChange={onTypeChange}
        note=""
        onNoteChange={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("radio", { name: "Cut" }));
    expect(onTypeChange).toHaveBeenLastCalledWith(null);
    await user.click(screen.getByRole("radio", { name: "Bulge" }));
    expect(onTypeChange).toHaveBeenLastCalledWith("BULGE");
  });

  it("passes unknown props to its root", () => {
    const { container } = render(
      <DamageNote
        types={types}
        type={null}
        onTypeChange={vi.fn()}
        note=""
        onNoteChange={vi.fn()}
        data-testid="damage"
      />,
    );
    expect(container.firstElementChild).toHaveAttribute("data-testid", "damage");
  });

  it("sizes every control for gloves", () => {
    render(
      <DamageNote types={types} type="CUT" onTypeChange={vi.fn()} note="" onNoteChange={vi.fn()} />,
    );
    expect(screen.getByRole("radiogroup", { name: "Damage type" })).toHaveClass("tr-chips--glove");
    expect(screen.getByRole("textbox", { name: "Note (optional)" }).parentElement).toHaveClass(
      "tr-input--glove",
    );
    const rule = (sheet: string, selector: string) => {
      const bare = sheet.replace(/\/\*[\s\S]*?\*\//g, "");
      const at = bare.indexOf(`${selector} {`);
      expect(at, selector).toBeGreaterThan(-1);
      return bare.slice(at, bare.indexOf("}", at));
    };
    expect(rule(chipsCss, ".tr-chips--glove .tr-chip")).toContain(
      "min-height: var(--target-glove)",
    );
    expect(rule(inputCss, ".tr-input--glove")).toContain("min-height: var(--target-glove)");
    expect(css).not.toContain("--target-min");
  });
});
