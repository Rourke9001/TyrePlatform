import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FilterSelect } from "./FilterSelect";

const proto = HTMLSelectElement.prototype as Partial<HTMLSelectElement>;
const showPicker = vi.fn();
let original: (() => void) | undefined;

beforeEach(() => {
  original = proto.showPicker;
  proto.showPicker = showPicker.mockReset();
});

afterEach(() => {
  if (original) proto.showPicker = original;
  else delete proto.showPicker;
});

function renderFilter() {
  const onValueChange = vi.fn();
  render(
    <FilterSelect
      aria-label="Severity"
      value=""
      onValueChange={onValueChange}
      options={[
        { value: "", label: "All severities" },
        { value: "CRITICAL", label: "Critical" },
      ]}
    />,
  );
  return onValueChange;
}

describe("FilterSelect", () => {
  it("reports the value chosen", async () => {
    const onValueChange = renderFilter();
    await userEvent.selectOptions(screen.getByRole("combobox"), "Critical");
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith("CRITICAL");
  });

  it.each(["Enter", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"])(
    "opens the list on %s, and chooses nothing",
    async (key) => {
      const onValueChange = renderFilter();
      screen.getByRole("combobox").focus();
      await userEvent.keyboard(`{${key}}`);
      expect(showPicker).toHaveBeenCalledOnce();
      expect(onValueChange).not.toHaveBeenCalled();
    },
  );

  it("leaves other keys to the browser, and every key where the list cannot be opened", async () => {
    renderFilter();
    screen.getByRole("combobox").focus();
    await userEvent.keyboard("c");
    expect(showPicker).not.toHaveBeenCalled();
    delete proto.showPicker;
    await userEvent.keyboard("{ArrowDown}");
    expect(showPicker).not.toHaveBeenCalled();
  });
});
