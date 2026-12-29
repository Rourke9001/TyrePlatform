import type { Unit, UnitChanged, UnitDetails, UnitEdits } from "../../api/units";

export type Box = keyof UnitDetails;

interface Entry {
  value: string;
  from: string;
  overtakenBy?: string;
}

export type Typed = Partial<Record<Box, Entry>>;
type Boxes = Record<Box, string>;

export interface Changes {
  edits: UnitEdits;
  sent: Typed;
  emptied: { label: string; value: string }[];
}

export const LABELS: Record<Box, string> = {
  fleetNumber: "Fleet number",
  registration: "Registration",
  description: "Description",
  bodyType: "Body type",
  unitDescriptor: "Unit descriptor",
  homeDepotId: "Home depot",
  operatingGroupId: "Operating group",
  tags: "Tags",
};

const MAY_BE_EMPTIED = ["registration", "description", "bodyType", "unitDescriptor"] as const;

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

function wordsOf(unit: Unit): Boxes {
  return {
    ...boxesOf(unit),
    homeDepotId: unit.homeDepotName ?? "None",
    operatingGroupId: unit.operatingGroupName ?? "None",
  };
}

const edited = (entry: Entry | undefined) =>
  entry !== undefined && entry.value !== entry.from ? entry : null;

const entriesOf = (typed: Typed) => Object.entries(typed) as [Box, Entry][];

export function shownIn(typed: Typed, newest: Boxes, box: Box): string {
  return edited(typed[box])?.value ?? newest[box];
}

export function overtakenWords(typed: Typed, box: Box, what = "This"): string | undefined {
  const now = edited(typed[box])?.overtakenBy;
  if (now === undefined) return undefined;
  return now === ""
    ? `${what} was emptied after you began, so nothing was saved. Save again to put yours in.`
    : `${what} was changed to "${now}" after you began, so nothing was saved. Save again to replace it with yours.`;
}

export function typedIn(typed: Typed, newest: Boxes, box: Box, value: string): Typed {
  return { ...typed, [box]: { from: newest[box], ...edited(typed[box]), value } };
}

const tagsIn = (text: string) =>
  text
    .split(",")
    .map((tag) => tag.trim())
    .filter((tag) => tag !== "");

const sameTags = (a: string, b: string) => tagsIn(a).join() === tagsIn(b).join();

export function changesIn(typed: Typed, newest: Boxes): Changes {
  const edits: UnitEdits = {};
  const sent: Typed = {};
  for (const [box, entry] of entriesOf(typed)) {
    const { value, from } = entry;
    if (box === "tags" ? sameTags(value, from) : value.trim() === from.trim()) continue;
    sent[box] = entry;
    if (box === "tags") edits.tags = { seen: tagsIn(from), to: tagsIn(value) };
    else edits[box] = { seen: from, to: value.trim() };
  }
  const emptied = MAY_BE_EMPTIED.filter((box) => edits[box]?.to === "" && newest[box] !== "");
  for (const box of emptied) edits[box] = { seen: newest[box], to: "" };
  return {
    edits,
    sent,
    emptied: emptied.map((box) => ({ label: LABELS[box], value: newest[box] })),
  };
}

export function afterSaving(typed: Typed, sent: Typed): Typed {
  const now = { ...typed };
  for (const [box, { value: from }] of entriesOf(sent)) {
    now[box] = { value: typed[box]?.value ?? from, from };
  }
  return now;
}

export function afterOvertaken(typed: Typed, { changed, unit }: UnitChanged): Typed {
  const now = { ...typed };
  for (const box of changed) {
    const entry = edited(typed[box]);
    if (entry === null) continue;
    now[box] = { ...entry, from: boxesOf(unit)[box], overtakenBy: wordsOf(unit)[box] };
  }
  return now;
}
