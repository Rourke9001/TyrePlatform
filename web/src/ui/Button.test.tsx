import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";

import { cssRules, declarations } from "../test/cssRules";
import { Button } from "./Button";
import buttonCss from "./Button.css?raw";
import { PlusIcon } from "./icons/Plus";

describe("Button", () => {
  it("defaults to type=button so a stray click never submits a form", () => {
    render(<Button>Refresh</Button>);
    expect(screen.getByRole("button", { name: "Refresh" })).toHaveAttribute("type", "button");
  });

  it("carries its variant, size and block classes", () => {
    render(
      <Button variant="primary" size="glove" block>
        Start inspection
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Start inspection" });
    expect(button).toHaveClass("tr-btn", "tr-btn--primary", "tr-btn--glove", "tr-btn--block");
  });

  it("defaults to a secondary button at the 44px floor", () => {
    render(<Button>Cancel</Button>);
    const button = screen.getByRole("button", { name: "Cancel" });
    expect(button).toHaveClass("tr-btn--secondary");
    expect(button.className).not.toMatch(/tr-btn--(md|lg|glove)/);
  });

  it("Button renders a Link when given to", () => {
    render(
      <MemoryRouter>
        <Button to="/exceptions" variant="ghost" data-requirement="FR-DSH-002">
          See the list
        </Button>
      </MemoryRouter>,
    );
    const link = screen.getByRole("link", { name: "See the list" });
    expect(link).toHaveAttribute("href", "/exceptions");
    expect(link).toHaveClass("tr-btn", "tr-btn--ghost");
    expect(link).toHaveAttribute("data-requirement", "FR-DSH-002");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("names itself by its words, with its icons hidden", () => {
    const { container } = render(
      <Button icon={PlusIcon} iconEnd={PlusIcon}>
        Add tyre
      </Button>,
    );
    expect(screen.getByRole("button", { name: "Add tyre" })).toBeInTheDocument();
    const icons = container.querySelectorAll("svg");
    expect(icons).toHaveLength(2);
    for (const icon of icons) expect(icon).toHaveAttribute("aria-hidden", "true");
  });

  it("is busy while loading, with the spinner in place of the icon", () => {
    const { container } = render(
      <Button icon={PlusIcon} loading>
        Send
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Send" });
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(container.querySelector(".tr-btn__spinner")).not.toBeNull();
    expect(container.querySelector("svg")).toBeNull();
  });

  it("keeps the icon after its words while loading", () => {
    const { container } = render(
      <Button iconEnd={PlusIcon} loading>
        Send
      </Button>,
    );
    expect(container.querySelector(".tr-btn__spinner")).not.toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
  });

  it("keeps focus when it starts loading, and does not fire on click or Enter", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    const { rerender } = render(<Button onClick={onClick}>Send</Button>);
    const button = screen.getByRole("button", { name: "Send" });
    await user.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(
      <Button onClick={onClick} loading>
        Send
      </Button>,
    );
    expect(button).not.toBeDisabled();
    expect(button).toHaveFocus();
    await user.click(button);
    await user.keyboard("{Enter}");
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("does not submit its form while loading, by click or by Enter in a field", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    const form = (loading: boolean) => (
      <form onSubmit={onSubmit}>
        <input aria-label="Name" />
        <Button type="submit" loading={loading}>
          Save
        </Button>
      </form>
    );
    const { rerender } = render(form(false));
    await user.type(screen.getByLabelText("Name"), "{Enter}");
    expect(onSubmit).toHaveBeenCalledTimes(1);

    rerender(form(true));
    await user.type(screen.getByLabelText("Name"), "{Enter}");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("draws a loading button as disabled, over its hover and pressed looks", () => {
    const rules = cssRules(buttonCss);
    const at = rules.findIndex((rule) =>
      rule.selectors.includes('.tr-btn[aria-disabled="true"][aria-busy="true"]'),
    );
    expect(declarations(rules[at]?.body ?? "")).toEqual(
      expect.arrayContaining([
        { property: "background", value: "var(--surface-muted)" },
        { property: "color", value: "var(--ink-secondary)" },
      ]),
    );
    const later = rules.slice(at + 1).flatMap((rule) => rule.selectors);
    expect(later.filter((selector) => /:hover|:active/.test(selector))).toEqual([]);
  });

  it("passes unknown props to the button", () => {
    render(
      <Button id="save" data-testid="save" aria-describedby="hint" type="submit">
        Save
      </Button>,
    );
    const button = screen.getByTestId("save");
    expect(button).toHaveAttribute("id", "save");
    expect(button).toHaveAttribute("aria-describedby", "hint");
    expect(button).toHaveAttribute("type", "submit");
  });

  it("a caller's aria-busy survives when not loading", () => {
    render(
      <>
        <Button aria-busy="true">Saving draft</Button>
        <Button aria-busy loading={false}>
          Refreshing
        </Button>
      </>,
    );
    expect(screen.getByRole("button", { name: "Saving draft" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    expect(screen.getByRole("button", { name: "Refreshing" })).toHaveAttribute("aria-busy", "true");
  });
});
