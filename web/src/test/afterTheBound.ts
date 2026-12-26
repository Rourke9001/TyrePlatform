import { vi } from "vitest";

import { REQUEST_TIMEOUT_SECONDS } from "../api/deadline";

export const BOUND_MS = REQUEST_TIMEOUT_SECONDS * 1000;
export const PENDING = Symbol("pending");

export async function after(ms: number, call: Promise<unknown>): Promise<unknown> {
  const settled = call.catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(ms);
  return Promise.race([settled, Promise.resolve(PENDING)]);
}

export function afterTheBound(call: Promise<unknown>): Promise<unknown> {
  return after(BOUND_MS, call);
}
