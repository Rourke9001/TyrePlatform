import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { cssRules } from "../test/cssRules";
import { Banner } from "./Banner";
import bannerCss from "./Banner.css?raw";

describe("Banner", () => {
  it("Banner critical and warning are alerts, info and success status", () => {
    render(
      <>
        <Banner tone="critical" title="Two inspections need the office" />
        <Banner tone="warning" title="Held for two days" />
        <Banner tone="info" title="Sandbox data" />
        <Banner tone="success" title="Inspection sent" />
      </>,
    );
    expect(screen.getAllByRole("alert").map((el) => el.textContent)).toEqual([
      "Two inspections need the office",
      "Held for two days",
    ]);
    expect(screen.getAllByRole("status").map((el) => el.textContent)).toEqual([
      "Sandbox data",
      "Inspection sent",
    ]);
  });

  it.each([
    ["beside", {}],
    ["below", { actionBelow: true }],
  ] as const)(
    "holds the words in the alert, and leaves an action %s them outside it",
    (_, placement) => {
      render(
        <Banner
          tone="critical"
          title="Units didn't load"
          action={<button type="button">Retry</button>}
          {...placement}
        >
          Check your connection.
        </Banner>,
      );
      const alert = screen.getByRole("alert");
      expect(alert).toHaveTextContent("Units didn't load");
      expect(alert).toHaveTextContent("Check your connection.");
      expect(alert).not.toContainElement(screen.getByRole("button", { name: "Retry" }));
    },
  );

  it("keeps its live region while it says nothing, for the words to come", () => {
    const { rerender } = render(<Banner tone="success" title={null} />);
    const line = screen.getByRole("status");
    expect(line).toBeEmptyDOMElement();
    rerender(<Banner tone="success" title="Inspection sent" />);
    expect(screen.getByRole("status")).toBe(line);
    expect(line).toHaveTextContent("Inspection sent");
  });

  it("breaks a long word that it quotes, which would widen the page", () => {
    render(<Banner title="Changed to W">Now W</Banner>);
    const breaks = cssRules(bannerCss).filter((r) => r.body.includes("overflow-wrap: anywhere"));
    for (const words of [screen.getByText("Changed to W"), screen.getByText("Now W")]) {
      expect(breaks.some((r) => r.selectors.some((s) => words.matches(s)))).toBe(true);
    }
  });

  it("refuses a place for an action it does not have", () => {
    // @ts-expect-error -- there is no action to place
    render(<Banner title="Sandbox data" actionBelow />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("lets a caller clear the role", () => {
    render(<Banner tone="critical" title="Already announced" role={undefined} />);
    expect(screen.getByText("Already announced")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is info by default, with a body and one action", () => {
    const { container } = render(
      <Banner title="Readings saved" action={<button type="button">Sync now</button>}>
        They send when the signal returns.
      </Banner>,
    );
    expect(container.firstElementChild).toHaveClass("tr-banner", "tr-banner--info");
    expect(screen.getByRole("status")).toHaveTextContent("They send when the signal returns.");
    expect(screen.getByRole("button", { name: "Sync now" })).toBeInTheDocument();
    expect(container.querySelector(".tr-banner__icon")).toHaveAttribute("aria-hidden", "true");
  });

  it("passes unknown props to its root, and what names or times the message to the message", () => {
    render(
      <Banner
        tone="warning"
        title={<span id="stale-title">Stale</span>}
        data-testid="stale"
        aria-live="polite"
        aria-labelledby="stale-title"
      />,
    );
    expect(screen.getByTestId("stale")).toHaveClass("tr-banner");
    expect(screen.getByRole("alert", { name: "Stale" })).toHaveAttribute("aria-live", "polite");
  });
});
