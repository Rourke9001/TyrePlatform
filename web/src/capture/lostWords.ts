import type { Draft } from "./draft";
import { absentCells, capturedCells } from "./payload";

// What the discard deletes beyond readings and spare marks: a damage type or
// the tyre report on any tyre, read or not, and the review's two boxes, which
// the draft holds, and the photographs held for it, which discardDraft
// deletes in the same transaction (TYRE-448).
const ALSO = "photo, damage note, tyre report or review comment";

// TYRE-146: a "No spare" mark is an observation, not a reading, and
// clearDraft discards it too. A draft holding only that mark is not empty.
export function lostWords(captured: number, absent: number): string {
  if (captured === 0 && absent === 0) {
    return `No positions captured yet. Any ${ALSO} will be lost.`;
  }
  const readings = captured > 0 ? `${captured} captured position${captured === 1 ? "" : "s"}` : "";
  const spares = absent > 0 ? `${absent} "No spare" mark${absent === 1 ? "" : "s"}` : "";
  const parts = [readings, spares].filter(Boolean);
  return `${parts.join(" and ")} will be lost. So will any ${ALSO}.`;
}

// TYRE-333: the draft is the suspect on the error screen, and counting a
// shape that broke the page can throw, which must not break the screen that
// offers the way out.
export function draftLostWords(draft: Draft): string {
  try {
    return lostWords(capturedCells(draft).size, absentCells(draft).size);
  } catch {
    return "Everything entered for it will be lost.";
  }
}
