import { useState, type ReactElement } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { EmptyState } from "./EmptyState";
import { Icon } from "./Icon";
import { CheckIcon } from "./icons/Check";
import { TruckIcon } from "./icons/Truck";

describe("EmptyState", () => {
  it("titles itself at level 3 by default, with a body and an action", () => {
    const { container } = render(
      <EmptyState
        kind="nothing to do"
        title="No exceptions"
        action={<button type="button">Refresh</button>}
      >
        Every tyre is inside the fleet's policy.
      </EmptyState>,
    );
    expect(screen.getByRole("heading", { level: 3, name: "No exceptions" })).toBeInTheDocument();
    expect(screen.getByText("Every tyre is inside the fleet's policy.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeInTheDocument();
    expect(container.querySelector(".tr-empty__icon")).toHaveAttribute("aria-hidden", "true");
  });

  it("takes the heading level and glyph it is given and passes unknown props on", () => {
    const { container } = render(
      <EmptyState
        kind="nothing yet"
        icon={TruckIcon}
        title="No vehicles"
        headingLevel={2}
        data-testid="empty"
      />,
    );
    expect(screen.getByRole("heading", { level: 2, name: "No vehicles" })).toBeInTheDocument();
    expect(screen.getByTestId("empty")).toHaveClass("tr-empty");
    expect(screen.getByTestId("empty")).not.toHaveAttribute("kind");
    expect(container.querySelector(".tr-empty__body")).toBeNull();
    expect(container.querySelectorAll("svg circle")).toHaveLength(2);
  });

  it("holds a block body in valid markup", () => {
    const { container } = render(
      <EmptyState kind="nothing to do" title="Nothing to send">
        <p>The outbox is empty.</p>
        <ul>
          <li>Readings send as you capture them.</li>
        </ul>
      </EmptyState>,
    );
    const body = container.querySelector(".tr-empty__body");
    expect(body?.tagName).toBe("DIV");
    expect(body?.querySelector("p, ul")).not.toBeNull();
  });

  it("names what may hide the rest, and clears it", async () => {
    const onClear = vi.fn();
    render(
      <EmptyState
        kind="nothing matches"
        hiding={["Critical", "Assigned to me"]}
        onClear={onClear}
        data-testid="empty"
      />,
    );
    expect(screen.getByRole("heading", { level: 3, name: "Nothing matches" })).toBeVisible();
    expect(screen.getByText("Critical and Assigned to me may be hiding the rest.")).toBeVisible();
    for (const own of ["kind", "hiding"]) {
      expect(screen.getByTestId("empty")).not.toHaveAttribute(own);
    }
    await userEvent.click(screen.getByRole("button", { name: "Clear them" }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("leads to the page's heading once it is cleared, also inside a card", async () => {
    function List() {
      const [closed, setClosed] = useState(true);
      return (
        <section>
          <h2>Problems</h2>
          <input aria-label="Find" />
          {closed && (
            <EmptyState
              kind="nothing matches"
              hiding={["Closed"]}
              onClear={() => setClosed(false)}
            />
          )}
          <input aria-label="Note" />
        </section>
      );
    }
    render(
      <main>
        <h1>Dashboard</h1>
        <List />
      </main>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Clear it" }));
    expect(screen.getByRole("heading", { name: "Dashboard" })).toHaveFocus();
  });

  it("speaks of one name in the singular", () => {
    render(<EmptyState kind="nothing matches" hiding={["Closed"]} onClear={vi.fn()} />);
    expect(screen.getByText("Closed may be hiding the rest.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Clear it" })).toBeVisible();
  });

  it("draws the tick only when there is nothing to do", () => {
    const drawn = (ui: ReactElement) => {
      const { container, unmount } = render(ui);
      const glyph = container.querySelector("svg")?.innerHTML;
      unmount();
      return glyph;
    };
    const tick = drawn(<Icon icon={CheckIcon} />);
    expect(drawn(<EmptyState kind="nothing to do" title="Done" />)).toBe(tick);
    expect(drawn(<EmptyState kind="nothing yet" icon={TruckIcon} title="No units" />)).not.toBe(
      tick,
    );
    expect(
      drawn(<EmptyState kind="nothing matches" hiding={["Closed"]} onClear={vi.fn()} />),
    ).not.toBe(tick);
  });

  it("cannot be drawn without saying which kind of empty it is", () => {
    // @ts-expect-error a kind is needed
    const unnamed = <EmptyState title="No exceptions" />;
    // @ts-expect-error the thing's icon is needed
    const noIcon = <EmptyState kind="nothing yet" title="No units" />;
    // @ts-expect-error its words are its own
    const ownWords = <EmptyState kind="nothing matches" title="No" hiding={[]} onClear={vi.fn()} />;
    expect([unnamed, noIcon, ownWords]).toHaveLength(3);
  });
});
