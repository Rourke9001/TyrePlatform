import type { RefusalCode } from "./refusalCode";

export type ErrorCode = RefusalCode | "signed_out" | "token_refused" | "not_renewed";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: ErrorCode | null = null,
    readonly detail: unknown = null,
  ) {
    super(message);
    this.name = "ApiError";
  }
}
