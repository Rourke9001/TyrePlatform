import { cellKey, type CellKey, type Draft, type DraftPosition } from "./draft";
import type { CellPhotoCount } from "./photoQueue";
import type { RigPosition } from "./rig";
import { PHOTO_ASKED, treadsRead } from "./warnings";

export interface ReviewRow {
  key: string;
  cell: CellKey;
  vehicleId: string;
  where: string;
  words: string;
}

function listed(items: string[]): string {
  if (items.length < 2) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function rowsAt(
  cell: CellKey,
  vehicleId: string,
  p: DraftPosition | undefined,
  photos: number,
  where: string,
): ReviewRow[] {
  const row = (kind: string, words: string) => ({
    key: `${cell}-${kind}`,
    cell,
    vehicleId,
    where,
    words,
  });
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
  photos: ReadonlyMap<CellKey, CellPhotoCount>,
  whereOf: (cell: CellKey, vehicleId: string) => string,
): ReviewRow[] {
  const held = new Map<CellKey, string>([
    ...Object.values(draft.positions).map(
      (p) => [cellKey(p.vehicleId, p.positionId), p.vehicleId] as const,
    ),
    ...[...photos].map(([cell, { vehicleId }]) => [cell, vehicleId] as const),
  ]);
  const inRig = new Set(rig.map((r) => r.key));
  const cells = [
    ...rig.filter((r) => held.has(r.key)).map((r) => [r.key, r.position.vehicleId] as const),
    ...[...held].filter(([cell]) => !inRig.has(cell)).sort(([a], [b]) => (a < b ? -1 : 1)),
  ];
  return cells.flatMap(([cell, vehicleId]) =>
    rowsAt(
      cell,
      vehicleId,
      draft.positions[cell],
      photos.get(cell)?.count ?? 0,
      whereOf(cell, vehicleId),
    ),
  );
}
