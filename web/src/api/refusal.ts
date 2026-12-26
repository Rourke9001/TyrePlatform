import { ApiError, type ErrorCode } from "./apiError";
import type { RefusalCode } from "./refusalCode";

const ALWAYS_SPEAKABLE: readonly RefusalCode[] = ["invalid_submission", "conflict"];

export interface RefusalWording {
  speakable: readonly RefusalCode[];
  forbidden: string;
  fallback: string;
}

export function refusalMessage(error: unknown, wording: RefusalWording): string {
  if (error instanceof ApiError && error.code !== null) {
    const speakable: readonly ErrorCode[] = [...ALWAYS_SPEAKABLE, ...wording.speakable];
    if (speakable.includes(error.code) && error.message !== "") {
      return error.message;
    }
    if (error.code === "forbidden") {
      return wording.forbidden;
    }
  }
  return wording.fallback;
}
