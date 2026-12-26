import { ApiError } from "@web/api/apiError";

export type Answer =
  "missing" | "refused" | "signed out" | "no answer" | "failed";

export function answerOf(error: unknown): Answer {
  if (!(error instanceof ApiError)) return "no answer";
  const { status, code } = error;
  if (status === 401 || code === "auth_unavailable") return "signed out";
  if (status === 403) return "refused";
  if (status === 404 || (status === 400 && code === "bad_request"))
    return "missing";
  if (status >= 500 && code === null) return "no answer";
  return "failed";
}

export function mayBeSaved(error: unknown): boolean {
  return (
    answerOf(error) === "no answer" ||
    (error instanceof ApiError && error.code === "internal")
  );
}

export function askAgain(failures: number, error: unknown): boolean {
  if (failures >= 3) return false;
  if (!(error instanceof ApiError)) return true;
  return error.status >= 500 && answerOf(error) !== "signed out";
}
