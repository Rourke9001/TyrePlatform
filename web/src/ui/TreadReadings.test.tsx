import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { expectNothingForbiddenSpoken } from "../test/spoken";
import { TreadReadings } from "./TreadReadings";

const cell = (n: number, of = 3) =>
  screen.getByRole("button", { name: `Tread reading ${n} of ${of}` });

describe("TreadReadings", () => {
  it("TreadReadings names cells Tread reading N of M and marks the active one with aria-current", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn<(i: number) => void>();
    render(<TreadReadings readings={["13", "", ""]} activeIndex={1} onSelect={onSelect} />);
    expect(cell(1)).not.toHaveAttribute("aria-current");
    expect(cell(2)).toHaveAttribute("aria-current", "true");
    expect(cell(3)).not.toHaveAttribute("aria-current");

    await user.click(cell(3));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(2);
  });

  it("TreadReadings shows a dash in an empty cell", () => {
    render(<TreadReadings readings={["13", ""]} onSelect={vi.fn()} />);
    expect(cell(2, 2)).toHaveTextContent("–");
    expect(cell(1, 2)).toHaveTextContent("13");
    expect(cell(1, 2)).not.toHaveTextContent("–");
  });

  it("shows the caller's unit under every tread cell and no unit of its own", () => {
    const { rerender } = render(
      <TreadReadings readings={["13", ""]} onSelect={vi.fn()} unitText="mm" />,
    );
    expect(cell(1, 2)).toHaveTextContent("mm");
    expect(cell(2, 2)).toHaveTextContent("mm");

    rerender(<TreadReadings readings={["13", ""]} onSelect={vi.fn()} />);
    expect(cell(1, 2).textContent).toBe("113");
    expect(cell(2, 2).textContent).toBe("2–");
  });

  it("TreadReadings renders a Pressure cell when given", async () => {
    const user = userEvent.setup();
    const onPressure = vi.fn<() => void>();
    const { container, rerender } = render(
      <TreadReadings
        readings={["13", "13", "14"]}
        onSelect={vi.fn()}
        unitText="mm"
        pressure={{
          value: "",
          caption: "Press.",
          unitText: "kPa",
          ariaLabel: "Pressure",
          active: true,
          onSelect: onPressure,
        }}
      />,
    );
    const pressure = screen.getByRole("button", { name: "Pressure" });
    expect(pressure).toHaveAttribute("aria-current", "true");
    expect(pressure).toHaveTextContent("Press.");
    expect(pressure).toHaveTextContent("kPa");
    expect(pressure).toHaveTextContent("–");
    expect(pressure.parentElement).toBe(cell(1).parentElement);
    expect(pressure.parentElement?.lastElementChild).toBe(pressure);
    await user.click(pressure);
    expect(onPressure).toHaveBeenCalledOnce();
    expect(container.querySelectorAll("[aria-current]")).toHaveLength(1);

    rerender(<TreadReadings readings={["13", "13", "14"]} onSelect={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Pressure" })).toBeNull();
  });

  it("numbers its cells and speaks no side word", () => {
    const { container } = render(
      <TreadReadings readings={["13", "12", "14"]} onSelect={vi.fn()} />,
    );
    expect([1, 2, 3].map((n) => cell(n).textContent)).toEqual(["113", "212", "314"]);
    expectNothingForbiddenSpoken(container, /tread reading 1 of 3/);
  });

  it("passes unknown props to its root", () => {
    const { container } = render(
      <TreadReadings readings={["13", "12"]} onSelect={vi.fn()} data-testid="treads" />,
    );
    expect(container.firstElementChild).toHaveAttribute("data-testid", "treads");
  });

  it("marks a value of five glyphs long, and none shorter", () => {
    const { container } = render(
      <TreadReadings
        readings={["13.5", "12"]}
        onSelect={vi.fn()}
        pressure={{ value: "1,200", caption: "Press.", onSelect: vi.fn() }}
      />,
    );
    const vals = [...container.querySelectorAll(".tr-tread__val")];
    expect(vals.map((v) => [v.textContent, v.getAttribute("data-long")])).toEqual([
      ["13.5", null],
      ["12", null],
      ["1,200", "true"],
    ]);
  });

  describe("needsReading", () => {
    it("marks the cell a Next stayed on and says it is empty, in the cell's own name", () => {
      render(
        <TreadReadings
          readings={["13", "", ""]}
          activeIndex={1}
          onSelect={vi.fn()}
          needsReading={{ index: 1, replayCount: 1 }}
        />,
      );
      expect(cell(2)).toHaveAttribute("data-needs", "b");
      expect(cell(1)).not.toHaveAttribute("data-needs");
      expect(cell(3)).not.toHaveAttribute("data-needs");
      expect(screen.getByText("Tread reading 2 of 3 is empty.")).toBeInTheDocument();
    });

    it("marks the pressure cell at index readings.length", () => {
      render(
        <TreadReadings
          readings={["13", "12", "12"]}
          onSelect={vi.fn()}
          pressure={{ value: "", caption: "kPa", ariaLabel: "Pressure", onSelect: vi.fn() }}
          needsReading={{ index: 3, replayCount: 2 }}
        />,
      );
      expect(screen.getByRole("button", { name: "Pressure" })).toHaveAttribute("data-needs", "a");
      expect(screen.getByText("Pressure is empty.")).toBeInTheDocument();
    });

    it("a new replay count swaps the shake and says it again", () => {
      const props = { readings: ["13", "", ""], onSelect: vi.fn() };
      const { rerender } = render(
        <TreadReadings {...props} activeIndex={1} needsReading={{ index: 1, replayCount: 1 }} />,
      );
      const first = screen.getByText("Tread reading 2 of 3 is empty.");
      expect(cell(2)).toHaveAttribute("data-needs", "b");
      rerender(
        <TreadReadings {...props} activeIndex={1} needsReading={{ index: 1, replayCount: 2 }} />,
      );
      expect(cell(2)).toHaveAttribute("data-needs", "a");
      expect(screen.getByText("Tread reading 2 of 3 is empty.")).not.toBe(first);
    });

    it("keeps an empty live region with no mark", () => {
      const { container } = render(<TreadReadings readings={["13", "", ""]} onSelect={vi.fn()} />);
      expect(container.querySelector("[data-needs]")).toBeNull();
      const region = container.querySelector("[aria-live='polite']");
      expect(region).not.toBeNull();
      expect(region).toHaveTextContent("");
    });
  });
});
