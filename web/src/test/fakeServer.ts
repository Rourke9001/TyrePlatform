import { afterEach, beforeEach, vi } from "vitest";

import { requestedUrl, respond, respondNoContent } from "./fixtures";

export type Answer = () => Response | Promise<Response>;

interface Line {
  answers: Answer[];
  sent: unknown[];
}

export interface FakeServer {
  now: (line: string, answers: Answer | Answer[]) => void;
  sent: (line: string) => unknown[];
}

export const ok =
  (body: unknown): Answer =>
  () =>
    respond(200, body);

export const noContent: Answer = () => respondNoContent();

export const refuse =
  (status: number, code: string, message: string, detail?: unknown): Answer =>
  () =>
    respond(status, { code, message, detail });

export const dropped: Answer = () => Promise.reject(new TypeError("Failed to fetch"));

export function held(): { answer: Answer; settle: (answer: Answer) => void } {
  let settle!: (answer: Answer) => void;
  const waiting = new Promise<Response>((resolve) => {
    settle = (answer) => resolve(answer());
  });
  return { answer: () => waiting, settle };
}

let unplanned: string[] = [];

export function takeUnplanned(): string[] {
  const seen = unplanned;
  unplanned = [];
  return seen;
}

function bodyOf(init: RequestInit | undefined): unknown {
  return typeof init?.body === "string" ? JSON.parse(init.body) : (init?.body ?? undefined);
}

export function fakeServer(plan: Record<string, Answer | Answer[]>): FakeServer {
  const lines = new Map<string, Line>();
  const now: FakeServer["now"] = (line, answers) => {
    const given = Array.isArray(answers) ? [...answers] : [answers];
    if (given.length === 0) throw new Error(`the test gave ${line} no answer`);
    lines.set(line, { answers: given, sent: lines.get(line)?.sent ?? [] });
  };
  for (const [line, answers] of Object.entries(plan)) now(line, answers);

  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const asked = `${init?.method ?? "GET"} ${requestedUrl(input)}`;
    const line = lines.get(asked);
    if (line === undefined) {
      unplanned.push(asked);
      throw new Error(`the test planned no answer for ${asked}`);
    }
    line.sent.push(bodyOf(init));
    const answer = line.answers.length > 1 ? line.answers.shift() : line.answers[0];
    return answer!();
  });

  return {
    now,
    sent: (line) => {
      const planned = lines.get(line);
      if (planned === undefined) throw new Error(`the test planned no answer for ${line}`);
      return planned.sent;
    },
  };
}

beforeEach(() => {
  fakeServer({});
});

afterEach(() => {
  vi.unstubAllGlobals();
  const seen = takeUnplanned();
  if (seen.length > 0) {
    throw new Error(`the test planned no answer for ${seen.join(", ")}`);
  }
});
