import type { Unit, UnitPatch } from "../../api/units";

export type Box =
  | "fleetNumber"
  | "registration"
  | "description"
  | "bodyType"
  | "unitDescriptor"
  | "homeDepotId"
  | "operatingGroupId"
  | "tags";

interface Entry {
  value: string;
  from: string;
}

export type Typed = Partial<Record<Box, Entry>>;
type Boxes = Record<Box, string>;

const MAY_BE_EMPTIED: readonly { box: Box; label: string }[] = [
  { box: "registration", label: "Registration" },
  { box: "description", label: "Description" },
  { box: "bodyType", label: "Body type" },
  { box: "unitDescriptor", label: "Unit descriptor" },
];

export function boxesOf(unit: Unit): Boxes {
  return {
    fleetNumber: unit.fleetNumber,
    registration: unit.registration ?? "",
    description: unit.description ?? "",
    bodyType: unit.bodyType ?? "",
    unitDescriptor: unit.unitDescriptor ?? "",
    homeDepotId: unit.homeDepotId ?? "",
    operatingGroupId: unit.operatingGroupId ?? "",
    tags: unit.tags.join(", "),
  };
}

const edited = (entry: Entry | undefined) =>
  entry !== undefined && entry.value !== entry.from ? entry : null;

export function shownIn(typed: Typed, newest: Boxes, box: Box): string {
  return edited(typed[box])?.value ?? newest[box];
}

export function typedIn(typed: Typed, newest: Boxes, box: Box, value: string): Typed {
  return { ...typed, [box]: { value, from: edited(typed[box])?.from ?? newest[box] } };
}

const tagsIn = (text: string) =>
  text
    .split(",")
    .map((tag) => tag.trim())
    .filter((tag) => tag !== "");

const sameTags = (a: string, b: string) => tagsIn(a).join() === tagsIn(b).join();

function mergedTags({ value, from }: Entry, newest: string): string[] {
  const typed = tagsIn(value);
  if (from === newest) return typed;
  const seen = tagsIn(from);
  const kept = tagsIn(newest).filter((tag) => typed.includes(tag) || !seen.includes(tag));
  return [...kept, ...typed.filter((tag) => !seen.includes(tag) && !kept.includes(tag))];
}

export function changesIn(
  typed: Typed,
  newest: Boxes,
): { body: UnitPatch; sent: Typed; emptied: { label: string; value: string }[] } {
  const body: UnitPatch = {};
  const sent: Typed = {};
  for (const [box, entry] of Object.entries(typed) as [Box, Entry][]) {
    const { value, from } = entry;
    if (box === "tags" ? sameTags(value, from) : value.trim() === from.trim()) continue;
    sent[box] = entry;
    if (box === "tags") body.tags = mergedTags(entry, newest.tags);
    else body[box] = value.trim();
  }
  const emptied = MAY_BE_EMPTIED.filter(
    ({ box }) => sent[box]?.value.trim() === "" && newest[box] !== "",
  ).map(({ box, label }) => ({ label, value: newest[box] }));
  return { body, sent, emptied };
}

export function afterSaving(typed: Typed, sent: Typed): Typed {
  const now = { ...typed };
  for (const [box, { value: from }] of Object.entries(sent) as [Box, Entry][]) {
    now[box] = { value: typed[box]?.value ?? from, from };
  }
  return now;
}
