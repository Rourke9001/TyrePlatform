import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ProvenanceBar } from "./ProvenanceBar";

describe("ProvenanceBar", () => {
  it("names the bar with every segment and hides the legend", () => {
    render(
      <ProvenanceBar
        caption="How the value at risk was valued"
        segments={[
          { key: "audit", label: "audit", count: 9 },
          { key: "estimated", label: "estimated", count: 1200 },
          { key: "unvalued", label: "not valued", count: 2 },
        ]}
        data-testid="split"
      />,
    );
    const bar = screen.getByRole("img", {
      name: "How the value at risk was valued: audit 9, estimated 1,200, not valued 2",
    });
    expect(bar.closest("figure")).toHaveAttribute("data-testid", "split");
    expect(bar.querySelector("[data-segment='estimated']")).toHaveStyle({ flexGrow: "1200" });
    const legend = screen.getByText("estimated").closest("ul");
    expect(legend).toHaveAttribute("aria-hidden", "true");
    expect(legend?.querySelectorAll("li")).toHaveLength(3);
  });

  it("draws no segment for a zero count but keeps its legend entry", () => {
    render(
      <ProvenanceBar
        caption="Valued"
        segments={[
          { key: "actual", label: "actual", count: 0 },
          { key: "audit", label: "audit", count: 9 },
        ]}
      />,
    );
    const bar = screen.getByRole("img", { name: "Valued: actual 0, audit 9" });
    expect(Array.from(bar.children, (s) => s.getAttribute("data-segment"))).toEqual(["audit"]);
    expect(screen.getByText("actual").closest("ul")?.querySelectorAll("li")).toHaveLength(2);
  });

  it("says so when there is nothing to split", () => {
    render(
      <ProvenanceBar
        caption="Valued"
        segments={[{ key: "audit", label: "audit", count: 0 }]}
        data-requirement="FR-DSH-017"
      />,
    );
    expect(screen.getByText("No tyres to split.")).toHaveAttribute(
      "data-requirement",
      "FR-DSH-017",
    );
    expect(screen.queryByRole("img")).toBeNull();
  });
});
