import { describe, expect, it } from "vitest";

import analyticsCss from "./analytics.css?raw";
import unitListCss from "./dashboard.css?raw";
import pageHeadCss from "../ui/PageHeader.css?raw";

function ruleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const code = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(code)?.[1] ?? "";
}

describe("the unit list's sheet", () => {
  it("never clips a row's focus ring, and rounds the end rows to the card", () => {
    const code = unitListCss.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/overflow\s*:\s*(hidden|clip)/);
    expect(ruleBody(unitListCss, ".vehicle-rows > li:first-child > .tr-row")).toMatch(
      /border-radius:\s*var\(--radius-lg\)\s+var\(--radius-lg\)\s+0\s+0/,
    );
    expect(ruleBody(unitListCss, ".vehicle-rows > li:last-child > .tr-row")).toMatch(
      /border-radius:\s*0\s+0\s+var\(--radius-lg\)\s+var\(--radius-lg\)/,
    );
    expect(ruleBody(unitListCss, ".vehicle-rows > li:only-child > .tr-row")).toMatch(
      /border-radius:\s*var\(--radius-lg\);/,
    );
    expect(code.indexOf("li:only-child")).toBeGreaterThan(code.indexOf("li:last-child"));
  });
});

describe("the unit search", () => {
  it("takes a definite width that a phone's header can shrink", () => {
    expect(ruleBody(unitListCss, ".unit-search")).toMatch(/width:\s*24rem;\s*max-width:\s*100%/);
    expect(ruleBody(pageHeadCss, ".tr-pagehead__actions")).toMatch(/min-width:\s*0/);
  });
});

describe("the overview's sheet", () => {
  it("draws a busy Refresh as disabled", () => {
    const body = ruleBody(
      analyticsCss,
      '.list-filters .tr-btn.tr-btn--secondary[aria-disabled="true"]',
    );
    expect(body).toMatch(/border-style:\s*dashed/);
    expect(body).toMatch(/background:\s*var\(--surface-muted\)/);
  });

  it("gives each severity link the 44px floor", () => {
    const body = ruleBody(analyticsCss, ".severity-lines a");
    expect(body).toMatch(/display:\s*inline-flex/);
    expect(body).toMatch(/align-items:\s*center/);
    expect(body).toMatch(/min-height:\s*var\(--target-min\)/);
  });
});
