import type { Answer } from "../api/answerOf";

export type Trouble = Answer | "no signal";
export type TroubleInHand = "not renewed" | "no signal" | "no answer" | "failed";

interface Said {
  lead: string;
  rest: string;
}

interface Manner {
  still?: boolean;
  says?: string | null;
}

const UNREACHED = "The server could not be reached.";

const sentences = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" ");

function couldNot(verb: "load" | "check", things: string, trouble: Trouble, still?: boolean) {
  const we = still ? "We still could not" : "We could not";
  return trouble === "not renewed"
    ? `${we} confirm your sign-in, so we could not ${verb} ${things}.`
    : `${we} ${verb} ${things}.`;
}

export function nothingInHand(
  what: string,
  trouble: Trouble,
  { verb = "load", still, says }: Manner & { verb?: "load" | "check" } = {},
): Said & { button: boolean } {
  const lead = couldNot(verb, what, trouble, still);
  switch (trouble) {
    case "no signal":
      return {
        lead: "You have no signal.",
        rest: `We will ${verb} ${what} when it is back.`,
        button: false,
      };
    case "refused":
      return {
        lead: `You are not allowed to see ${what}.`,
        rest: "Ask a controller if you need it.",
        button: false,
      };
    case "missing":
      return {
        lead: `We could not find ${what}.`,
        rest: "It may have been removed, or it may be outside your depots.",
        button: false,
      };
    case "signed out":
      return { lead, rest: "", button: false };
    case "not renewed":
      return { lead, rest: "", button: true };
    case "no answer":
      return { lead, rest: `${UNREACHED} Check your connection, then try again.`, button: true };
    case "failed":
      return { lead, rest: says ?? "Something went wrong on our side.", button: true };
  }
}

function named(whats: readonly string[]): string {
  const all = whats.length > 3 ? [...whats.slice(0, 3), `${whats.length - 3} more`] : whats;
  if (all.length < 2) return all.join("");
  return `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}`;
}

export function inHand(
  whats: readonly string[],
  trouble: TroubleInHand,
  at: string,
  { still, says }: Manner = {},
): Said {
  const read = `What you see was read ${at}.`;
  if (trouble === "no signal") return { lead: "You have no signal.", rest: read };
  return {
    lead: couldNot("check", named(whats), trouble, still),
    rest: sentences(trouble === "no answer" ? UNREACHED : says, read),
  };
}

export function inHandShortly(trouble: TroubleInHand, at: string, still: boolean): Said {
  const lead =
    trouble === "no signal"
      ? "No signal."
      : trouble === "not renewed"
        ? "Sign-in not confirmed."
        : still
          ? "Still not checked."
          : "Not checked.";
  return { lead, rest: `Read ${at}.` };
}

export const loading = (what: string) => `Loading ${what}…`;
export const inAnotherDepot = (what: string) => `${what} (belongs to another depot)`;

export const boxSays = (waits: string | null, otherwise = "Choose…") =>
  waits === null ? otherwise : "Loading…";
export const backTo = (place: string) => `Back to ${place}`;
