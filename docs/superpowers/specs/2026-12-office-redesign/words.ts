// Every word both sets put on the screen for a tyre, a problem, a place or a day. One list, so the two sets can be
// compared on their shape and not on their wording, and so the driver's phone can use the same words later (decision 7).
import { formatMoney, type Money } from "@web/api/money";
import { formatCount, plural } from "@web/format/numbers";
import type { Condition } from "@web/ui/condition";
import type {
  Day,
  Position,
  Problem,
  ProblemKind,
  TyrePlace,
  TyreRow,
  Unit,
} from "./types";
import type { TruckView } from "./select";

export { formatCount as count, plural };

export const TODAY: Day = "2026-12-22";
export const NOW = "2026-12-22T14:00:00Z";
const DAY_MS = 86400000;
const parse = (d: string) => Date.parse(d.slice(0, 10));
export const daysBetween = (from: string, to: string) =>
  Math.round((parse(to) - parse(from)) / DAY_MS);
export const addDays = (d: Day, n: number): Day =>
  new Date(parse(d) + n * DAY_MS).toISOString().slice(0, 10);

const WEEK = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEK_LONG = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const MONTH = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
export const weekday = (d: Day, long = false) =>
  (long ? WEEK_LONG : WEEK)[new Date(parse(d)).getUTCDay()];

// "Fri 18 Dec", with the year only when it is not this year.
export function day(d: string): string {
  const at = new Date(parse(d));
  const year =
    at.getUTCFullYear() === 2026 || daysBetween(TODAY, d) > 0
      ? ""
      : ` ${at.getUTCFullYear()}`;
  return `${WEEK[at.getUTCDay()]} ${at.getUTCDate()} ${MONTH[at.getUTCMonth()]}${year}`;
}
// "15:18", in the fleet's own time zone (UTC+2 all year).
export const clock = (iso: string) =>
  new Date(Date.parse(iso) + 2 * 3600000).toISOString().slice(11, 16);

export function ago(d: string): string {
  const n = daysBetween(d, TODAY);
  return n <= 0 ? "today" : n === 1 ? "yesterday" : `${n} days ago`;
}
// "9 days late", "Due today", "Due tomorrow", "Due Fri 25 Dec"
export function due(d: Day): string {
  const n = daysBetween(TODAY, d);
  if (n < 0) return `${plural(-n, "day", "days")} late`;
  return n === 0 ? "Due today" : n === 1 ? "Due tomorrow" : `Due ${day(d)}`;
}
export const isLate = (d: Day) => d < TODAY;
// "tomorrow", "Thu 24 Dec"
export const forDay = (d: Day): string => {
  const n = daysBetween(TODAY, d);
  return n === 0 ? "today" : n === 1 ? "tomorrow" : day(d);
};
// A driver was asked to inspect a truck. Before that day there is nothing to do but wait, and after it a call helps. One line
// for it, the same on every page: "Asked for Sat 19 Dec, not done" beside the name, or the whole sentence.
export const askedShort = (d: Day) =>
  isLate(d) ? `Asked for ${day(d)}, not done` : `Asked for ${forDay(d)}`;
export const askedWords = (who: string, d: Day) =>
  isLate(d)
    ? `${who} was asked for ${day(d)} and has not done it.`
    : `${who} is asked for ${forDay(d)}.`;

export const mm = (x: number) => `${x.toFixed(1)} mm`;
export const kpa = (x: number) => `${formatCount(x)} kPa`;
export const km = (x: number) => `${formatCount(x)} km`;
export const rand = (x: string | null) =>
  x === null ? "Not valued" : formatMoney(x as Money, "ZAR");
// Which price a casing counts at. True for every worn one of this fleet, so one sentence says it for all (PR13). The server
// has to send it: the day a retreader's figure is among them, the split stands beside the sum.
export const CASING_PRICE =
  "Each casing counts at the price it was given when your tyres were first put into this app.";

// The five words for how a tyre is doing. The driver's phone and the office use the same five, given by the same tests.
export const CONDITION: Record<Condition, string> = {
  limit: "Urgent",
  near: "Watch",
  ok: "OK",
  unread: "Not read",
  nospare: "No spare",
};
export const levelCondition = (level: Problem["level"]): Condition =>
  level === "urgent" ? "limit" : "near";
export const levelWord = (level: Problem["level"]) =>
  CONDITION[levelCondition(level)];

// What is wrong, as a person would say it.
const TITLE: Record<ProblemKind, string> = {
  worn: "Tread too low",
  spareworn: "Spare's tread too low",
  flat: "Pressure very low",
  wearing: "Tread getting low",
  low: "Pressure low",
  uneven: "Uneven wear",
  twins: "Twin tyres don't match",
  damage: "Damage reported",
};
export const PROBLEM_KINDS = Object.keys(TITLE) as ProblemKind[];
export const kindTitle = (k: ProblemKind) => TITLE[k];
export const problemTitle = (p: Problem) => TITLE[p.kind];
export const foundWords = (p: Pick<Problem, "since">) =>
  `found ${ago(p.since)}`;
// How far the treads of the two tyres of a pair are from each other: "19 mm".
export const gapOf = (p: Problem) =>
  `${Number(Math.abs(p.pair![0] - p.pair![1]).toFixed(1))} mm`;
// The same in two words, for a tyre on the drawing: a figure that looks fine still needs its reason (F35).
const ON_TYRE: Record<ProblemKind, string> = {
  worn: "Too low",
  spareworn: "Too low",
  flat: "Very low",
  wearing: "Getting low",
  low: "Low",
  uneven: "Uneven wear",
  twins: "Twins differ",
  damage: "Damage",
};
export const wordOnTyre = (p: Problem) => ON_TYRE[p.kind];

const list = (xs: number[]) =>
  xs.length < 2
    ? xs.join("")
    : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`;
// The figures behind it, each with what it is and what it should be.
export function problemFact(p: Problem): string {
  switch (p.kind) {
    case "worn":
    case "spareworn":
    case "wearing":
      return `${mm(p.mm!)} left, take off at ${mm(p.limit!)}`;
    case "flat":
    case "low":
      return `${kpa(p.kpa!)}, should be ${kpa(p.target!)}`;
    case "uneven":
      return `${list(p.read!)} mm across one tyre`;
    case "twins":
      return `${mm(p.pair![0])} next to ${mm(p.pair![1])}`;
    case "damage":
      return `${p.damage}, reported by the driver`;
  }
}
// What to do about it. Said as a job, never as a judgement on whether the truck may drive.
const NEED: Record<ProblemKind, string> = {
  worn: "Change this tyre",
  spareworn: "Change the spare",
  flat: "Pump it up and look for a leak",
  wearing: "Plan a change",
  low: "Pump it up",
  uneven: "Have the wheel checked",
  twins: "Match the pair at the next change",
  damage: "Have it looked at",
};
export const problemNeed = (p: Problem) => NEED[p.kind];

// The driver's phone says the same: "axle 2, left outer" (web/src/capture/place.ts).
export function placeWords(p: Position): string {
  if (p.spare || p.axle === null) return "Spare";
  return `Axle ${p.axle}, ${p.side}${p.slot === "single" || p.slot === null ? "" : ` ${p.slot}`}`;
}
// The names of a tyre's three readings, in the order they are kept. Outer and inner are counted from the middle of the
// vehicle, so a spare has neither, and nor has an old reading whose side nobody wrote down. Those are only numbered, as
// the product does (CHG-010, web/src/fleet/unit/inspection.view.ts readingCells).
export const ACROSS = ["Outer", "Centre", "Inner"];
export const acrossNames = (p: Position): string[] =>
  p.spare || p.read?.sideUnknown ? ["1", "2", "3"] : ACROSS;

export const positionOf = (u: Unit, n: string) =>
  u.positions.find((p) => p.n === n)!;
// "Position 3", and the number the driver sees when it is another one.
export function positionWords(p: Position): string {
  if (p.spare) return "Spare";
  return p.no === null || String(p.no) === p.n
    ? `Position ${p.n}`
    : `Position ${p.n} (${p.no} on the driver's phone)`;
}

// The numbers the driver's phone gives the wheels of a trailer, where they are not the ones on the drawing: a phone counts
// on from the truck.
export function driversNumbers(u: Unit): string | null {
  const other = u.positions.filter(
    (p) => p.no !== null && String(p.no) !== p.n,
  );
  if (!other.length) return null;
  const nos = other.map((p) => p.no!).sort((a, b) => a - b);
  return `On the driver's phone these are ${nos[0]} to ${nos.at(-1)}`;
}

// A tread that asks for a second look before it goes on record, because nobody can change it afterwards (TYRE-441). Tread
// only gets less, and a tyre in stock does not wear at all. "knew" is the figure on record.
export function treadDoubt(
  typed: number,
  knew: number | null,
  where: { on: Day } | "stock",
): string | null {
  if (knew === null || typed === knew) return null;
  const gap = mm(Math.abs(typed - knew));
  if (where === "stock")
    return `${mm(typed)} is ${gap} ${typed > knew ? "more" : "less"} than this tyre had when it came into stock. Is that right?`;
  return typed > knew
    ? `${mm(typed)} is ${gap} more than on ${day(where.on)}, and tread does not grow. Is that right?`
    : null;
}

// What a person should know before a truck leaves. The server refuses a trip for none of this (only for an inspection that
// is due, U148), so the form says it before the press and leaves the decision to them. "short" is for the list of trucks to
// choose from. The set knows whether the truck is in the workshop.
export interface TripWarning {
  short: string;
  text: string;
  tyres?: { id: string; where: string; what: string }[]; // one line for each wheel, the longest wait first
}
// "Trailer SBX-T35, axle 2, left outer", and all that is urgent about that wheel: "3.0 mm left, take off at 4.0 mm".
const urgentWheels = (t: TruckView) => {
  const by = new Map<string, { id: string; where: string; what: string }>();
  for (const p of t.urgent) {
    const unit = t.units.find((u) => u.id === p.unit);
    const at = unit?.positions.find((x) => x.n === p.pos);
    if (!unit || !at) continue;
    const key = `${p.unit}/${p.pos}`;
    const was = by.get(key);
    by.set(key, {
      id: was?.id ?? p.id,
      where: `${unit.kind === "trailer" ? "Trailer " : ""}${unit.id}, ${placeWords(at).toLowerCase()}`,
      what: was ? `${was.what}. ${problemFact(p)}` : problemFact(p),
    });
  }
  return [...by.values()];
};
export function tripWarnings(t: TruckView, inWorkshop = false): TripWarning[] {
  const out: TripWarning[] = [];
  if (inWorkshop)
    out.push({ short: "in the workshop", text: `${t.id} is in the workshop.` });
  for (const u of t.units) {
    const wheels = u.positions.filter((p) => !p.spare);
    const bare = wheels.filter((p) => !p.tyre);
    if (!bare.length) continue;
    out.push(
      bare.length === wheels.length
        ? {
            short: `tyres of ${u.id} not known`,
            text: `The app does not know which tyres are on ${u.id}. Nobody has inspected it yet.`,
          }
        : {
            short: `${plural(bare.length, "wheel", "wheels")} of ${u.id} without a tyre`,
            text: `${u.id} has no tyre in the app on ${bare.map((p) => placeWords(p).toLowerCase()).join(" and on ")}.`,
          },
    );
  }
  const urgent = t.units.flatMap((u) => {
    const tyres = new Set(
      t.urgent.filter((p) => p.unit === u.id).map((p) => p.pos),
    ).size;
    return tyres ? [{ id: u.id, tyres }] : [];
  });
  const n = urgent.reduce((sum, x) => sum + x.tyres, 0);
  const need = n === 1 ? "needs work now" : "need work now";
  if (n)
    out.push({
      short: plural(n, "urgent tyre", "urgent tyres"),
      text:
        urgent.length === 1
          ? `${plural(n, "tyre", "tyres")} on ${urgent[0].id} ${need}.`
          : `${plural(n, "tyre", "tyres")} ${need}: ${urgent.map((x) => `${x.tyres} on ${x.id}`).join(", ")}.`,
      tyres: urgentWheels(t),
    });
  return out;
}

export function stateWords(p: Problem): string {
  if (p.state === "closed") return "Closed";
  // An inspection ends every problem but damage. That one ends when the tyre comes off, or when a person closes it (U264).
  if (p.state === "done")
    return p.kind === "damage"
      ? "Fixed, not closed yet"
      : "Fixed, waiting for the next inspection";
  if (p.who) return `With ${p.who}`;
  return p.state === "seen"
    ? "Seen, nobody is dealing with it"
    : "Nobody is dealing with it yet";
}

export const PLACE: Record<"all" | TyrePlace, string> = {
  all: "All tyres",
  on: "On trucks",
  stock: "In stock",
  off: "Taken off, needs a decision",
  retread: "At the retreader",
  roadside: "At a breakdown supplier",
  scrapped: "Scrapped",
  sold: "Sold",
  lost: "Lost",
};
export const WHY_OFF: Record<string, string> = {
  worn_to_threshold: "Worn",
  damage: "Damaged",
  irregular_wear: "Uneven wear",
  casing_failure: "Burst or casing broke",
  puncture: "Puncture",
  rotation: "Moved to another wheel",
  vehicle_disposal: "Truck sold",
  correction: "Entered by mistake",
};
export const whyOff = (w: string | null) =>
  w ? (WHY_OFF[w] ?? w) : "Not known";

// Which way round a tyre is on its wheel, asked by what a person can see. The server takes "not known" (FR-FIT-011).
export const MARK_ASK = "Which side is the maker's mark on?";
export const MARK_SIDES: { value: string; label: string }[] = [
  { value: "UNKNOWN", label: "Not known" },
  { value: "MARK_OUTBOARD", label: "On the outside" },
  { value: "MARK_INBOARD", label: "On the inside" },
];
// A tyre that came off is at a depot in the app. Where else it can be is a save of its own (app.dispatch_tyre).
export const NOT_AT_A_DEPOT =
  "If it is at a breakdown supplier, or thrown away, choose a depot now. After you save, its own page asks where it went.";

// The most a truck drives in a day, a setting of the fleet (odometer_max_daily_km). The server refuses an odometer reading
// that climbs faster. A tyre form asks about one (slice 10).
export const KM_A_DAY = 1600;

// What a person needs to pick a tyre from stock: how much tread, whether it is new, and where it is (F36). Read from the
// database on 22 December: all 35 tyres in stock in this fleet are new, 20.0 mm and 315/80R22.5, the size on every truck.
// One that was put back in stock carries the tread it came off with, or the one the retreader gave it.
// Today's list of tyres does not send the tread, so slice 10 of the plan asks the server for it.
export const STOCK_SIZE = "315/80R22.5";
export const stockChoice = (row: TyreRow, depot: string) =>
  row[4] === null
    ? `${row[0]}, new, ${mm(20)}, ${depot}`
    : `${row[0]}, ${mm(row[4])}, ${depot}`;
