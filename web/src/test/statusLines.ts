import { waitFor, within } from "@testing-library/react";
import { expect } from "vitest";

export function statusLines(place: HTMLElement = document.body): HTMLElement[] {
  return within(place)
    .queryAllByRole("status")
    .filter((line) => line.textContent !== "");
}

export function statusLine(place?: HTMLElement): Promise<HTMLElement> {
  return waitFor(() => {
    const lines = statusLines(place);
    expect(lines).toHaveLength(1);
    return lines[0];
  });
}
