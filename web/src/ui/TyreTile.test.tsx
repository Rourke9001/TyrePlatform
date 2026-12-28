import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ruleBody } from "../test/cssRules";
import { expectNothingForbiddenSpoken } from "../test/spoken";
import type { Condition } from "./condition";
import { TyreTile } from "./TyreTile";
import tileCss from "./TyreTile.css?raw";

const CONDITIONS: Condition[] = ["ok", "near", "limit", "unread", "nospare"];

describe("TyreTile", () => {
  it("TyreTile takes an ariaLabel override and passes data-position-id", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn<() => void>();
    render(
      <TyreTile
        numberText="1"
        valueText="9mm"
        badgeText="OK"
        condition="ok"
        ariaLabel="Position 1, BAC039SP, OK"
        data-position-id="p1"
        onClick={onClick}
      />,
    );
    const tile = screen.getByRole("button", { name: "Position 1, BAC039SP, OK" });
    expect(tile).toHaveAttribute("data-position-id", "p1");
    await user.click(tile);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("TyreTile renders only the caller's numberText, valueText and badgeText", () => {
    for (const condition of CONDITIONS) {
      const { unmount } = render(
        <TyreTile
          numberText="7"
          valueText="13mm"
          badgeText="Check"
          condition={condition}
          ariaLabel="Position 7"
          onClick={vi.fn()}
        />,
      );
      expect(screen.getByRole("button", { name: "Position 7" }).textContent).toBe("713mmCheck");
      unmount();
    }
    const { container } = render(<TyreTile numberText="S" condition="unread" />);
    expect(container.textContent).toBe("S");
  });

  it("TyreTile without a condition is neutral", () => {
    render(<TyreTile numberText="3" valueText="12" ariaLabel="Position 3" onClick={vi.fn()} />);
    const tile = screen.getByRole("button", { name: "Position 3" });
    expect(tile).toHaveClass("tr-tile--neutral");
    for (const tone of ["ok", "warn", "critical", "unread"]) {
      expect(tile).not.toHaveClass(`tr-tile--${tone}`);
    }
    expect(tile.querySelector("svg")).toBeNull();
  });

  it("draws each condition's tone and glyph", () => {
    const tones: Record<Condition, string> = {
      ok: "ok",
      near: "warn",
      limit: "critical",
      unread: "unread",
      nospare: "neutral",
    };
    for (const condition of CONDITIONS) {
      const { unmount } = render(
        <TyreTile numberText="1" condition={condition} ariaLabel="tile" onClick={vi.fn()} />,
      );
      const tile = screen.getByRole("button", { name: "tile" });
      expect(tile).toHaveClass(`tr-tile--${tones[condition]}`);
      expect(tile.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
      unmount();
    }
  });

  it("draws a dashed edge, clear of the tone, round a condition that is no longer new", () => {
    const { rerender } = render(<TyreTile numberText="1" condition="limit" ariaLabel="tile" />);
    const tile = () => screen.getByRole("img", { name: "tile" });
    expect(tile()).not.toHaveClass("tr-tile--stale");
    rerender(<TyreTile numberText="1" condition="limit" ariaLabel="tile" stale />);
    expect(tile()).toHaveClass("tr-tile--critical", "tr-tile--stale");

    const rule = ruleBody(tileCss, ".tr-tile--stale");
    expect(rule).toMatch(/border: 2px dashed var\(--unmeasured\);/);
    expect(rule).toMatch(/background-clip: padding-box;/);
    for (const tone of ["ok", "warn", "critical"])
      expect(tileCss.indexOf(".tr-tile--stale")).toBeGreaterThan(
        tileCss.indexOf(`.tr-tile--${tone} {`),
      );
  });

  it("without an ariaLabel, its words are its name", () => {
    render(<TyreTile numberText="4" badgeText="Not done" onClick={vi.fn()} />);
    expect(screen.getByRole("button")).toHaveTextContent("4Not done");
    expect(screen.getByRole("button")).not.toHaveAttribute("aria-label");
  });

  it("is a named image, not a button, when it cannot be tapped", () => {
    render(<TyreTile numberText="2" valueText="11mm" ariaLabel="Position 2, 11mm" />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("img", { name: "Position 2, 11mm" })).toBeInTheDocument();
  });

  it("marks selection with aria-pressed and the open tile with data-active, and keeps the caller's class", () => {
    const { rerender } = render(
      <TyreTile numberText="1" ariaLabel="tile" onClick={vi.fn()} className="extra" />,
    );
    const tile = () => screen.getByRole("button", { name: "tile" });
    expect(tile()).not.toHaveAttribute("aria-pressed");
    expect(tile()).not.toHaveAttribute("data-active");
    expect(tile()).toHaveClass("tr-tile", "extra");

    rerender(<TyreTile numberText="1" ariaLabel="tile" onClick={vi.fn()} selected active />);
    expect(tile()).toHaveAttribute("aria-pressed", "true");
    expect(tile()).toHaveAttribute("data-active", "true");
  });

  it("keeps a caller's aria-label and role when no ariaLabel is given", () => {
    const { rerender } = render(
      <TyreTile numberText="1" aria-label="Position 1, from the caller" onClick={vi.fn()} />,
    );
    expect(screen.getByRole("button", { name: "Position 1, from the caller" })).toBeInTheDocument();

    rerender(<TyreTile numberText="1" aria-label="Position 1, static" />);
    expect(screen.getByRole("img", { name: "Position 1, static" })).toBeInTheDocument();

    rerender(
      <ul>
        <TyreTile numberText="1" role="listitem" />
      </ul>,
    );
    expect(screen.getByRole("listitem")).toHaveTextContent("1");
  });

  it("speaks no compliance word of its own", () => {
    const { container } = render(
      <TyreTile numberText="1" valueText="9mm" badgeText="OK" condition="ok" onClick={vi.fn()} />,
    );
    expectNothingForbiddenSpoken(container, /9mm/);
  });

  it("keeps keyboard focus visible on a selected tile", () => {
    const css = tileCss.replace(/\/\*[\s\S]*?\*\//g, "");
    const selected = /\.tr-tile\[aria-pressed="true"\] \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(selected).toMatch(/box-shadow:[^;]*var\(--interactive\)/);
    expect(selected).not.toMatch(/outline/);
    expect(css).toMatch(
      /\.tr-tile\[aria-pressed="true"\]:focus-visible \{[^}]*outline-offset: 7px;/,
    );
  });

  it("raises a focused tile over its neighbours", () => {
    const css = tileCss.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).toMatch(/\.tr-tile:focus-visible \{[^}]*z-index: 1;/);
  });

  it("never clips the value, so a half millimetre stays whole (TYRE-447)", () => {
    render(<TyreTile numberText="3" valueText="13.5mm" />);
    expect(screen.getByText("13.5mm")).toBeInTheDocument();
    const rule = ruleBody(tileCss, ".tr-tile__val");
    expect(rule).not.toMatch(/text-overflow: ellipsis/);
    expect(rule).not.toMatch(/overflow: hidden/);
    expect(tileCss).toMatch(
      /@media \(max-width: 480px\) \{\s*\.tr-tile__val \{\s*font-size: var\(--type-caption-size\);/,
    );
  });
});
