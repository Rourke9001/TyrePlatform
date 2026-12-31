import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import unitCss from "./unit.css?raw";
import { UnitPlan } from "./UnitPlan";
import { ruleBody } from "../../test/cssRules";
import { openFitment, unit, unitPosition } from "../../test/fixtures";

describe("the unit plan's sheet", () => {
  const code = unitCss.replace(/\/\*[\s\S]*?\*\//g, "");

  it("sets the plan beside the panel only from 1280px, the plan wider", () => {
    expect(code).toMatch(
      /@media \(min-width: 1280px\) \{\s*\.unit-detail-cols \{\s*grid-template-columns: minmax\(0, 7fr\) minmax\(0, 5fr\);/,
    );
  });

  it("shows a tile's code at caption size, and wraps it inside the tile at every width", () => {
    const anyWidth = /^\.unit-plan \.tr-tile__val \{([^}]*)\}/m.exec(code)?.[1] ?? "";
    expect(anyWidth).toMatch(/font-size: var\(--type-caption-size\);/);
    expect(anyWidth).toMatch(/white-space: normal;\s*overflow-wrap: anywhere;/);
  });

  it("keeps a tile's words clear of its edge on a phone", () => {
    expect(code).toMatch(
      /@media \(max-width: 640px\) \{\s*\.unit-plan \.tr-tile \{\s*padding-inline: 2px;/,
    );
  });

  it("gives the tiles of an axle, and the spares, one height with their codes on one line", () => {
    expect(ruleBody(unitCss, ".unit-plan .tr-axle")).toMatch(/align-items: stretch;/);
    expect(ruleBody(unitCss, ".unit-plan .tr-spares")).toMatch(/align-items: stretch;/);
    expect(ruleBody(unitCss, ".unit-plan .tr-tile")).toMatch(/grid-template-rows: auto auto 1fr;/);
    expect(ruleBody(unitCss, ".unit-plan .tr-tile__val")).toMatch(/align-self: start;/);
  });
});

const POSITIONS = [
  unitPosition({ id: "p1", code: "POS1", axleNumber: 1, side: "LEFT", slot: "SINGLE" }),
  unitPosition({ id: "p2", code: "POS2", axleNumber: 1, side: "RIGHT", slot: "SINGLE" }),
  unitPosition({
    id: "p3",
    code: "POS3",
    axleNumber: 2,
    side: "LEFT",
    slot: "OUTER",
    fitment: openFitment({ displayCode: "TY100" }),
  }),
  unitPosition({ id: "p4", code: "POS4", axleNumber: 2, side: "LEFT", slot: "INNER" }),
  unitPosition({ id: "p5", code: "POS5", axleNumber: 3, side: "RIGHT", slot: "OUTER" }),
  unitPosition({ id: "p6", code: "POS6", axleNumber: 4, side: "RIGHT", slot: "INNER" }),
  unitPosition({
    id: "sp",
    code: "SPARE1",
    axleNumber: null,
    side: null,
    slot: null,
    axleClass: "SPARE",
    isSpare: true,
  }),
];
const UNIT = unit({ positions: POSITIONS });

describe("the unit plan", () => {
  it("draws one button per position, spare included, however many axles there are", () => {
    render(<UnitPlan unit={UNIT} selectedId={null} onSelect={vi.fn()} />);

    expect(screen.getAllByRole("button")).toHaveLength(POSITIONS.length);
    expect(screen.getByRole("button", { name: "Position SPARE1: empty" })).toBeTruthy();
  });

  it("names each position by its occupant, or says it is empty", () => {
    render(<UnitPlan unit={UNIT} selectedId={null} onSelect={vi.fn()} />);

    expect(screen.getByRole("button", { name: "Position POS3: TY100" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Position POS4: empty" })).toBeTruthy();
  });

  it("states every position unpressed until one is picked", () => {
    render(<UnitPlan unit={UNIT} selectedId={null} onSelect={vi.fn()} />);

    for (const button of screen.getAllByRole("button")) {
      expect(button.getAttribute("aria-pressed")).toBe("false");
    }
  });

  it("marks the selected position and no other", () => {
    render(<UnitPlan unit={UNIT} selectedId="p3" onSelect={vi.fn()} />);

    const pressed = screen
      .getAllByRole("button")
      .filter((el) => el.getAttribute("aria-pressed") === "true");
    expect(pressed).toHaveLength(1);
    expect(pressed[0].getAttribute("data-position-id")).toBe("p3");
  });

  it("selects on click, on Enter and on Space, so the plan needs no mouse", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<UnitPlan unit={UNIT} selectedId={null} onSelect={onSelect} />);

    await user.click(screen.getByRole("button", { name: "Position POS2: empty" }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("p2");

    onSelect.mockClear();
    screen.getByRole("button", { name: "Position POS5: empty" }).focus();
    await user.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("p5");

    onSelect.mockClear();
    screen.getByRole("button", { name: "Position POS6: empty" }).focus();
    await user.keyboard(" ");
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("p6");
  });

  it("draws every spare as a button in the spares group, however many there are", () => {
    const spares = [1, 2, 3, 4].map((n) =>
      unitPosition({
        id: `sp${n}`,
        code: `SPARE${n}`,
        axleNumber: null,
        side: null,
        slot: null,
        axleClass: "SPARE",
        isSpare: true,
      }),
    );
    render(
      <UnitPlan
        unit={unit({ positions: [...POSITIONS, ...spares] })}
        selectedId={null}
        onSelect={vi.fn()}
      />,
    );

    const plan = screen.getByRole("group", { name: "Unit plan view" });
    const group = within(plan).getByRole("group", { name: "Spares" });
    expect(
      within(group)
        .getAllByRole("button")
        .map((b) => b.getAttribute("data-position-id")),
    ).toEqual(["sp", ...spares.map((s) => s.id)]);
  });

  it("labels each axle group so a reader can tell axle 2 from axle 3", () => {
    render(<UnitPlan unit={UNIT} selectedId={null} onSelect={vi.fn()} />);

    const axle2 = screen.getByRole("group", { name: "Axle 2" });
    expect(within(axle2).getAllByRole("button")).toHaveLength(2);
  });
});
