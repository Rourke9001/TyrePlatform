import { screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";

import { fakeServer, held, ok, refuse, type Answer } from "../test/fakeServer";
import { dashboardBody, onboardingProgress, renderWithActor } from "../test/fixtures";
import AtRisk from "./AtRisk";
import Dashboard from "./Dashboard";
import Exceptions from "./Exceptions";

const PROGRESS = "GET /api/onboarding-progress";
const OFFICE = ["ViewFleet", "ViewValuation"];
const body = dashboardBody();
const { scope } = body;
const none = { ...body.valueAtRisk.running, tyreCount: 0, casingValueAtRisk: null };

const EMPTY_LISTS = {
  "GET /api/exceptions": ok({ scope, judgedAt: "SUBMITTED_AT", exceptions: [] }),
  "GET /api/valuation/at-risk": ok({
    scope,
    judgedAt: "TODAY",
    running: none,
    spare: none,
    tyres: [],
  }),
  "GET /api/dashboard": ok(body),
  "GET /api/spares": ok({ scope, judgedAt: "TENANT_TODAY", spares: [] }),
  "GET /api/depots": ok([]),
};

const LISTS = [
  ["the exceptions", <Exceptions key="e" />, "No open exceptions"],
  ["the tyres at risk", <AtRisk key="a" />, "Nothing at or below the removal threshold"],
  ["the spares", <Dashboard key="d" />, "No spares"],
] as const;

const open = (page: ReactElement, progress: Answer, capabilities = OFFICE) => {
  const server = fakeServer({ ...EMPTY_LISTS, [PROGRESS]: progress });
  renderWithActor(page, { capabilities, withRouter: true });
  return server;
};

describe("an empty list with no filter on", () => {
  it.each(LISTS)("never says of a new fleet that %s need nothing", async (_, page, allIsWell) => {
    open(page, ok(onboardingProgress({ tyresFitted: 0, pctFitted: 0 })));
    expect(await screen.findByRole("heading", { name: "Nothing added yet" })).toBeVisible();
    expect(screen.getByText("No tyre is fitted yet.")).toBeVisible();
    expect(screen.queryByText(allIsWell)).toBeNull();
    expect(screen.queryByRole("link", { name: "Receive tyres" })).toBeNull();
  });

  it.each(LISTS)("claims nothing about %s until it knows", async (_, page, allIsWell) => {
    const slow = held();
    open(page, slow.answer);
    expect(await screen.findByText("Loading how many tyres are fitted…")).toBeVisible();
    expect(screen.queryByText(allIsWell)).toBeNull();
    slow.settle(ok(onboardingProgress()));
    expect(await screen.findByRole("heading", { name: allIsWell })).toBeVisible();
  });

  it.each(LISTS)("says that it does not know, for %s", async (_, page, allIsWell) => {
    open(page, refuse(500, "internal", "no"));
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("We could not load how many tyres are fitted.")).toBeVisible();
    expect(screen.queryByText(allIsWell)).toBeNull();
  });

  it.each([
    [0, "Add a unit", "/admin/units/new"],
    [3, "Receive tyres", "/fleet/tyres/new"],
  ])("offers the first step to a fleet with %i units", async (unitCount, name, to) => {
    open(<Exceptions />, ok(onboardingProgress({ unitCount, tyresFitted: 0 })), [
      ...OFFICE,
      "ManageAssets",
    ]);
    expect(await screen.findByRole("link", { name })).toHaveAttribute("href", to);
  });
});
