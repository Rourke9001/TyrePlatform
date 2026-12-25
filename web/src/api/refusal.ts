import { ApiError } from "./client";

export const ALWAYS_SPEAKABLE = ["invalid_submission", "conflict"] as const;

export interface RefusalWording {
  speakable: readonly string[];
  forbidden: string;
  fallback: string;
}

export function refusalMessage(error: unknown, wording: RefusalWording): string {
  if (error instanceof ApiError && error.code !== null) {
    const speakable: readonly string[] = [...ALWAYS_SPEAKABLE, ...wording.speakable];
    if (speakable.includes(error.code) && error.message !== "") {
      return error.message;
    }
    if (error.code === "forbidden") {
      return wording.forbidden;
    }
  }
  return wording.fallback;
}
