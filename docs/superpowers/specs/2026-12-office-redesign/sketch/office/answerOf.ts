import { ApiError } from "@web/api/apiError";

// What an answer means to the person waiting for it. The server's codes stay
// below this line (ADR-0012).
export type Answer =
  "missing" | "refused" | "signed out" | "no answer" | "failed";

export function answerOf(error: unknown): Answer {
  // No reply, a timeout, an unreadable body, and a sign-in renewal that failed
  // before anything was sent all arrive as a plain Error (client.ts, token.ts).
  if (!(error instanceof ApiError)) return "no answer";
  const { status, code } = error;
  if (status === 401 || code === "auth_unavailable") return "signed out";
  if (status === 403) return "refused";
  // An id the server cannot read is a 400 bad_request (request.go, pathID).
  if (status === 404 || (status === 400 && code === "bad_request"))
    return "missing";
  // Without a code the page came from something in front of the server.
  if (status >= 500 && code === null) return "no answer";
  return "failed";
}

// The server stops waiting for its own save after two seconds and answers 500,
// though the save may have landed (store.go, commitBound).
export function mayBeSaved(error: unknown): boolean {
  return (
    answerOf(error) === "no answer" ||
    (error instanceof ApiError && error.code === "internal")
  );
}

// The one retry rule, for the QueryClient's defaults. The same question gets
// the same 4xx, so asking again only makes the person wait.
export function askAgain(failures: number, error: unknown): boolean {
  if (failures >= 3) return false;
  if (!(error instanceof ApiError)) return true;
  return error.status >= 500 && answerOf(error) !== "signed out";
}
