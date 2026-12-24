import { QueryClient } from "@tanstack/react-query";
import { vi } from "vitest";

import { requestedUrl, respond } from "@web/test/fixtures";
import { askAgain } from "./office/answerOf";

type Reply = () => Response | Promise<Response>;

export const ok =
  (body: unknown): Reply =>
  () =>
    respond(200, body);
export const noContent = (): Response => new Response(null, { status: 204 });
export const refuse =
  (status: number, code: string, message = "the server's own words"): Reply =>
  () =>
    respond(status, { code, message });
export const dropped = (): Promise<Response> =>
  Promise.reject(new TypeError("Failed to fetch"));

// A made-up server under web/src/api/client.ts. An address keeps its answer
// until it is told another.
export function server(replies: Record<string, Reply>) {
  const lines: string[] = [];
  const bodies: Record<string, unknown> = {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const line = `${init?.method ?? "GET"} ${requestedUrl(input)}`;
      lines.push(line);
      if (typeof init?.body === "string") bodies[line] = JSON.parse(init.body);
      if (!Object.hasOwn(replies, line))
        console.error(`the test gave no answer for ${line}`);
      return replies[line]();
    }),
  );
  return {
    now: (line: string, reply: Reply) => {
      replies[line] = reply;
    },
    times: (line: string) => lines.filter((asked) => asked === line).length,
    sent: (line: string) => bodies[line],
  };
}

// An answer that waits until the test lets it go.
export function held() {
  let settle: (response: Response) => void = () => undefined;
  let fail: (error: Error) => void = () => undefined;
  const waiting = new Promise<Response>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  return { reply: () => waiting, settle, fail };
}

// The client main.tsx would build, with no pause between tries.
export function officeClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: askAgain, retryDelay: 0 } },
  });
}

export function signal(on: boolean): void {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(on);
  window.dispatchEvent(new Event(on ? "online" : "offline"));
}
