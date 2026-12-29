import { onlineManager } from "@tanstack/react-query";

import { ApiError } from "./apiError";
import { TimedOut } from "./deadline";

export type Answer = "missing" | "refused" | "signed out" | "not renewed" | "no answer" | "failed";

const codeOf = (error: unknown) => (error instanceof ApiError ? error.code : null);
const statusOf = (error: unknown) => (error instanceof ApiError ? error.status : null);

export function answerOf(error: unknown): Answer {
  if (!(error instanceof ApiError)) {
    const silent =
      error instanceof TimedOut || error instanceof TypeError || error instanceof SyntaxError;
    return silent ? "no answer" : "failed";
  }
  switch (error.code) {
    case "signed_out":
      return "signed out";
    case "token_refused":
    case "auth_unavailable":
    case "not_renewed":
      return "not renewed";
  }
  if (error.status === 404 || error.status === 400) return "missing";
  if (error.status === 403) return "refused";
  return error.status >= 500 && error.code === null ? "no answer" : "failed";
}

export function unreached(error: unknown): boolean {
  return error instanceof TimedOut || error instanceof TypeError || codeOf(error) === "not_renewed";
}

export function askOnce(failures: number, error: unknown): boolean {
  const neverLeft = unreached(error) && !onlineManager.isOnline();
  return failures === 0 && (neverLeft || codeOf(error) === "token_refused");
}

export function askAgain(failures: number, error: unknown): boolean {
  if (askOnce(failures, error)) return true;
  if (failures >= 3 || codeOf(error) === "auth_unavailable") return false;
  return answerOf(error) === "no answer" || (statusOf(error) ?? 0) >= 500;
}

export function saidAtOnce(error: unknown): boolean {
  const noOtherTryComes = error !== null && !onlineManager.isOnline();
  return noOtherTryComes || error instanceof TimedOut || codeOf(error) === "not_renewed";
}

export function failureSoFar<E>(read: { error: E | null; failureReason: E | null }): E | null {
  return saidAtOnce(read.failureReason) ? read.failureReason : read.error;
}

export function unsetSetting(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.code !== "TY005") return null;
  const said = error.message.trim().replace(/\.+$/, "");
  return `${said.charAt(0).toUpperCase()}${said.slice(1)}.`;
}
