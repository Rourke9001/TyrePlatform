import {
  OTHER_DRIVER_KEY,
  bearerMode,
  forgetTenant,
  recordObtained,
  rememberSubject,
} from "../api/token";
import { bounded } from "../api/deadline";
import { flushOutbox, heldStamps } from "../capture/outbox";
import { completeSignIn, discardUser, signOut, type SignedIn } from "./oidc";

let didNotFinish = false;

export function signInDidNotFinish(): boolean {
  return didNotFinish;
}

export function isRedirectCallback(url: URL): boolean {
  const q = url.searchParams;
  return url.pathname === "/" && q.has("state") && (q.has("code") || q.has("error"));
}

export function safeReturnPath(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/")) return "/";
  try {
    const url = new URL(value, window.location.origin);
    if (url.origin !== window.location.origin || url.pathname.startsWith("//")) return "/";
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/";
  }
}

function othersHeld(stamps: string[], subject: string): boolean {
  return stamps.some((stamp) => stamp !== subject);
}

async function undoSignIn(): Promise<void> {
  try {
    window.sessionStorage.setItem(OTHER_DRIVER_KEY, "1");
  } catch {
    // The sign-in screen shows its neutral line instead.
  }
  try {
    await signOut();
  } catch {
    // Local state is already cleared.
  }
}

async function discardLate(late: SignedIn): Promise<void> {
  try {
    await discardUser(late.accessToken);
  } catch {
    // A user left in storage serves no call unless it is the last-known subject.
  }
}

export type RedirectOutcome = "none" | "signed-in" | "failed" | "undone";

export async function completeRedirect(): Promise<RedirectOutcome> {
  const url = new URL(window.location.href);
  if (!bearerMode() || !isRedirectCallback(url)) return "none";

  const stamps = await heldStamps();

  const exchange = Promise.resolve(url.href).then(completeSignIn);
  let signedIn: SignedIn;
  try {
    signedIn = await bounded(exchange, "sign-in callback");
  } catch {
    didNotFinish = true;
    exchange.then(discardLate, () => undefined);
    return "failed";
  } finally {
    window.history.replaceState(null, "", "/");
  }

  if (othersHeld(stamps, signedIn.subject)) {
    await undoSignIn();
    return "undone";
  }

  try {
    forgetTenant();
    rememberSubject(signedIn.subject);
  } catch {
    try {
      await discardUser(signedIn.accessToken);
    } catch {
      // A user left in storage serves no call unless it is the last-known subject.
    }
    didNotFinish = true;
    return "failed";
  }
  recordObtained(signedIn.accessToken);
  window.history.replaceState(null, "", safeReturnPath(signedIn.returnTo));
  void flushOutbox({ ignoreBackoff: true });
  return "signed-in";
}
