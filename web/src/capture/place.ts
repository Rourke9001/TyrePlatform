import type { RigPosition } from "./rig";

const SIDE_WORD: Record<"LEFT" | "RIGHT", string> = { LEFT: "left", RIGHT: "right" };
const SLOT_WORD: Record<"OUTER" | "INNER", string> = { OUTER: "outer", INNER: "inner" };

export function placeWords(rig: RigPosition): string | null {
  const { axleNumber, side, slot } = rig.position;
  if (rig.displayNumber === null || axleNumber === null || side === null) return null;
  const place = `axle ${axleNumber}, ${SIDE_WORD[side]}`;
  return slot === "OUTER" || slot === "INNER" ? `${place} ${SLOT_WORD[slot]}` : place;
}
