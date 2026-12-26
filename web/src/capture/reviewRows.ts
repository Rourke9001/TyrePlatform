import { cellKey, type Draft, type DraftPosition } from "./draft";
import type { RigPosition } from "./rig";
import { PHOTO_ASKED, treadsRead } from "./warnings";

export interface ReviewRow {
  key: string;
  cell: string;
  where: string;
  words: string;
}

function listed(items: string[]): string {
  if (items.length < 2) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function rowsAt(
  cell: string,
  p: DraftPosition | undefined,
  photos: number,
  where: string,
): ReviewRow[] {
  const row = (kind: string, words: string) => ({ key: `${cell}-${kind}`, cell, where, words });
  if (p === undefined || !treadsRead(p.treads)) {
    const items = [
      ...(p?.damageType != null ? ["damage note"] : []),
      ...(p?.tyreDiffers === true ? ["tyre report"] : []),
      ...(photos === 1 ? ["photo"] : photos > 1 ? ["photos"] : []),
    ];
    return items.length === 0
      ? []
      : [row("unsent", `no tread readings, so its ${listed(items)} will not be sent`)];
  }
  return [
    ...(p.damageType !== null ? [row("damage", `damage, ${p.damageType}`)] : []),
    ...(p.tyreDiffers ? [row("differs", "not the tyre expected")] : []),
    ...(p.warnings.some((w) => w.code === PHOTO_ASKED) && photos === 0
      ? [row("photo", "photo asked for, none taken")]
      : []),
  ];
}

export function reviewRows(
  rig: readonly RigPosition[],
  draft: Draft,
  photos: ReadonlyMap<string, number>,
  whereOf: (cell: string) => string,
): ReviewRow[] {
  const held = new Set([
    ...Object.values(draft.positions).map((p) => cellKey(p.vehicleId, p.positionId)),
    ...photos.keys(),
  ]);
  const inRig = new Set(rig.map((r) => r.key));
  const cells = [
    ...rig.map((r) => r.key).filter((c) => held.has(c)),
    ...[...held].filter((c) => !inRig.has(c)).sort(),
  ];
  return cells.flatMap((cell) =>
    rowsAt(cell, draft.positions[cell], photos.get(cell) ?? 0, whereOf(cell)),
  );
}
