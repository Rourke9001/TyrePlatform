import { ApiError } from "../api/apiError";

export const WHY_REQUIRED = "Say why this movement is recorded for an earlier day.";

export function isEarlierDay(day: string, today: string): boolean {
  return day !== "" && day < today;
}

export function occurredOnBody(
  day: string,
  why: string,
  today: string,
): { missingReason: true } | { body: { occurredOn?: string; backdateReason?: string } } {
  const backdateReason = why.trim();
  if (isEarlierDay(day, today) && backdateReason === "") return { missingReason: true };
  if (day === "") return { body: {} };
  return {
    body: backdateReason === "" ? { occurredOn: day } : { occurredOn: day, backdateReason },
  };
}

const LATE_WITHOUT_WHY = "a movement recorded for an earlier day records why";

export function askWhy(day: string, today: string, error: unknown): boolean {
  return (
    isEarlierDay(day, today) ||
    (day !== "" &&
      error instanceof ApiError &&
      (error.code === "TY040" || (error.code === "TY014" && error.message === LATE_WITHOUT_WHY)))
  );
}
