export function diagramSide(side: string | null): "left" | "right" | undefined {
  if (side === "LEFT") return "left";
  if (side === "RIGHT") return "right";
  return undefined;
}
