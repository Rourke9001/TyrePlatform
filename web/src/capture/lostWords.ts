import type { Draft } from "./draft";
import { absentCells, capturedCells } from "./payload";

const ALSO = "photo, damage note, tyre report or review comment";

export function lostWords(captured: number, absent: number): string {
  if (captured === 0 && absent === 0) {
    return `No positions captured yet. Any ${ALSO} will be lost.`;
  }
  const readings = captured > 0 ? `${captured} captured position${captured === 1 ? "" : "s"}` : "";
  const spares = absent > 0 ? `${absent} "No spare" mark${absent === 1 ? "" : "s"}` : "";
  const parts = [readings, spares].filter(Boolean);
  return `${parts.join(" and ")} will be lost. So will any ${ALSO}.`;
}

export function draftLostWords(draft: Draft): string {
  try {
    return lostWords(capturedCells(draft).size, absentCells(draft).size);
  } catch {
    return "Everything entered for it will be lost.";
  }
}
