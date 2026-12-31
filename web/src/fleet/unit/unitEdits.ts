import type { Unit, UnitDetails, UnitEdits } from "../../api/units";

export type Box = keyof UnitDetails;

interface Entry {
  value: string;
  words: string;
  from: string;
  typedOver: boolean;
}

export type Typed = Partial<Record<Box, Entry>>;
type Boxes = Record<Box, string>;

export interface Changes {
  edits: UnitEdits;
  sent: Typed;
  replaced: { label: string; value: string }[];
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
  entry !== undefined && (entry.typedOver || entry.value !== entry.from) ? entry : null;

const entriesOf = (typed: Typed) => Object.entries(typed) as [Box, Entry][];

export function shownIn(typed: Typed, newest: Boxes, box: Box): string {
  return edited(typed[box])?.value ?? newest[box];
}

const same = (a: string, b: string) => a.trim() === b.trim();

function wordsOver(typed: Typed, newest: Unit, box: Box): string | undefined {
  const entry = typed[box];
  if (box === "tags" || entry === undefined) return undefined;
  if (!entry.typedOver && same(entry.value, entry.from)) return undefined;
  const now = boxesOf(newest)[box];
  return same(now, entry.from) || same(now, entry.value) ? undefined : wordsOf(newest)[box];
}

export function overtakenWords(typed: Typed, newest: Unit, box: Box): string | undefined {
  const tags = box === "tags";
  const now = tags ? tagsOver(typed.tags, newest) : wordsOver(typed, newest, box);
  if (now === undefined) return undefined;
  const meanwhile = now === "" ? "This was emptied" : `This was changed to "${now}"`;
  if (tags)
    return `${meanwhile} after you began. Save changes adds or takes off only what you changed.`;
  return `${meanwhile} after you began. Save changes asks before yours ${now === "" ? "goes in" : "replaces it"}.`;
}

export function overtakenIn(typed: Typed, newest: Unit): string[] {
  return entriesOf(typed).flatMap(([box]) => {
    const theirs = wordsOver(typed, newest, box);
    if (theirs === undefined) return [];
    return [`${LABELS[box]} is now ${theirs === "" ? "empty" : `"${theirs}"`}.`];
  });
}

export function typedIn(
  typed: Typed,
  newest: Boxes,
  box: Box,
  value: string,
  words: string,
): Typed {
  const from = edited(typed[box])?.from ?? newest[box];
  return { ...typed, [box]: { value, words, from, typedOver: from !== newest[box] } };
}

const tagsIn = (text: string) =>
  text
    .split(",")
    .map((tag) => tag.trim())
    .filter((tag) => tag !== "");

const sameTags = (a: string, b: string) => tagsIn(a).sort().join() === tagsIn(b).sort().join();

function tagsOver(typed: Entry | undefined, newest: Unit): string | undefined {
  const entry = edited(typed);
  const now = boxesOf(newest).tags;
  if (entry === null || sameTags(now, entry.from) || sameTags(now, entry.value)) return undefined;
  return now;
}

export function changesIn(typed: Typed, unit: Unit): Changes {
  const newest = boxesOf(unit);
  const edits: UnitEdits = {};
  const sent: Typed = {};
  for (const [box, entry] of entriesOf(typed)) {
    const { value, from } = entry;
    const asBefore = box === "tags" ? sameTags(value, from) : same(value, from);
    if (asBefore && wordsOver(typed, unit, box) === undefined) continue;
    sent[box] = entry;
    if (box === "tags") edits.tags = { seen: tagsIn(from), to: tagsIn(value) };
    else edits[box] = { seen: from, to: value.trim() };
  }
  const emptied = MAY_BE_EMPTIED.filter((box) => edits[box]?.to === "" && newest[box] !== "");
  for (const box of emptied) edits[box] = { seen: newest[box], to: "" };
  const replaced = entriesOf(sent).flatMap(([box, { words }]) => {
    const theirs = wordsOver(typed, unit, box);
    if (box === "tags" || theirs === undefined || emptied.some((one) => one === box)) return [];
    edits[box] = { seen: newest[box], to: edits[box]?.to ?? "" };
    const from = theirs === "" ? "Empty now," : `"${theirs}"`;
    return [{ label: LABELS[box], value: `${from} becomes "${words.trim()}"` }];
  });
  return {
    edits,
    sent,
    replaced,
    emptied: emptied.map((box) => ({ label: LABELS[box], value: newest[box] })),
  };
}

export function afterSaving(typed: Typed, sent: Typed): Typed {
  const now = { ...typed };
  for (const [box, entry] of entriesOf(sent)) {
    const { value, words } = typed[box] ?? entry;
    now[box] = { value, words, from: entry.value, typedOver: false };
  }
  return now;
}
