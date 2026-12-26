export type DiagramSide = "left" | "right";

export const TREAD_POSITIONS = {
  left: ["OUTER", "CENTRE", "INNER"],
  right: ["INNER", "CENTRE", "OUTER"],
} as const satisfies Record<DiagramSide, readonly string[]>;

export function diagramSide(side: string | null): DiagramSide | undefined {
  if (side === "LEFT") return "left";
  if (side === "RIGHT") return "right";
  return undefined;
}
