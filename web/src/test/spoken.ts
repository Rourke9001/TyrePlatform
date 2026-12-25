import { expect } from "vitest";

const COMPLIANCE = ["legal", "roadworth", "statutory", "minimum"];

const POSITION = ["inner", "outer", "centre"];

const TREAD_LABELS = ".tr-tread, .cap-frame, .cap-glyph";

export function spokenText(root: Element): string {
  return [
    root.textContent ?? "",
    ...[root, ...Array.from(root.querySelectorAll("[aria-label]"))].map(
      (el) => el.getAttribute("aria-label") ?? "",
    ),
  ]
    .join(" ")
    .toLowerCase();
}

export function expectNothingForbiddenSpoken(container: HTMLElement, present: RegExp): void {
  const spoken = spokenText(container);
  expect(spoken).toMatch(present);
  for (const word of COMPLIANCE) {
    expect(spoken).not.toContain(word);
  }
  const treadLabels = Array.from(container.querySelectorAll(TREAD_LABELS))
    .map(spokenText)
    .join(" ");
  for (const word of POSITION) {
    expect(treadLabels).not.toContain(word);
  }
}
