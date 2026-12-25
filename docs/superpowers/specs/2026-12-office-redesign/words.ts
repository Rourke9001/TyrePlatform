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

export function day(d: string): string {
  const at = new Date(parse(d));
  const year =
    at.getUTCFullYear() === 2026 || daysBetween(TODAY, d) > 0
      ? ""
      : ` ${at.getUTCFullYear()}`;
  return `${WEEK[at.getUTCDay()]} ${at.getUTCDate()} ${MONTH[at.getUTCMonth()]}${year}`;
}
export const clock = (iso: string) =>
  new Date(Date.parse(iso) + 2 * 3600000).toISOString().slice(11, 16);

export function ago(d: string): string {
  const n = daysBetween(d, TODAY);
  return n <= 0 ? "today" : n === 1 ? "yesterday" : `${n} days ago`;
}
export function due(d: Day): string {
  const n = daysBetween(TODAY, d);
  if (n < 0) return `${plural(-n, "day", "days")} late`;
  return n === 0 ? "Due today" : n === 1 ? "Due tomorrow" : `Due ${day(d)}`;
}
export const isLate = (d: Day) => d < TODAY;
export const forDay = (d: Day): string => {
  const n = daysBetween(TODAY, d);
  return n === 0 ? "today" : n === 1 ? "tomorrow" : day(d);
};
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
export const CASING_PRICE =
  "Each casing counts at the price it was given when your tyres were first put into this app.";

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
export const gapOf = (p: Problem) =>
  `${Number(Math.abs(p.pair![0] - p.pair![1]).toFixed(1))} mm`;
const ON_TYRE: Record<Exclude<ProblemKind, "twins">, string> = {
  worn: "Too low",
  spareworn: "Too low",
  flat: "Very low",
  wearing: "Getting low",
  low: "Low",
  uneven: "Uneven wear",
  damage: "Damage",
};
export const wordOnTyre = (p: Problem) =>
  p.kind === "twins" ? `${gapOf(p)} apart` : ON_TYRE[p.kind];

const list = (xs: number[]) =>
  xs.length < 2
    ? xs.join("")
    : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`;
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

export function placeWords(p: Position): string {
  if (p.spare || p.axle === null) return "Spare";
  return `Axle ${p.axle}, ${p.side}${p.slot === "single" || p.slot === null ? "" : ` ${p.slot}`}`;
}
// Outer and inner are counted from the middle of the vehicle, so a spare has
// neither and its readings are only numbered.
export const ACROSS = ["Outer", "Centre", "Inner"];
export const acrossNames = (p: Position): string[] =>
  p.spare || p.read?.sideUnknown ? ["1", "2", "3"] : ACROSS;

export const positionOf = (u: Unit, n: string) =>
  u.positions.find((p) => p.n === n)!;
export function positionWords(p: Position): string {
  if (p.spare) return "Spare";
  return p.no === null || String(p.no) === p.n
    ? `Position ${p.n}`
    : `Position ${p.n} (${p.no} on the driver's phone)`;
}

export function driversNumbers(u: Unit): string | null {
  const other = u.positions.filter(
    (p) => p.no !== null && String(p.no) !== p.n,
  );
  if (!other.length) return null;
  const nos = other.map((p) => p.no!).sort((a, b) => a - b);
  return `On the driver's phone these are ${nos[0]} to ${nos.at(-1)}`;
}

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

export interface TripWarning {
  short: string;
  text: string;
  tyres?: { id: string; where: string; what: string }[];
}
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

export const MARK_ASK = "Which side is the maker's mark on?";
export const MARK_SIDES: { value: string; label: string }[] = [
  { value: "UNKNOWN", label: "Not known" },
  { value: "MARK_OUTBOARD", label: "On the outside" },
  { value: "MARK_INBOARD", label: "On the inside" },
];
export const NOT_AT_A_DEPOT =
  "If it is at a breakdown supplier, or thrown away, choose a depot now. After you save, its own page asks where it went.";

export const STOCK_SIZE = "315/80R22.5";
export const stockChoice = (row: TyreRow, depot: string) =>
  row[4] === null
    ? `${row[0]}, new, ${mm(20)}, ${depot}`
    : `${row[0]}, ${mm(row[4])}, ${depot}`;
