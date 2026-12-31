import {
  bearerMode,
  forgetAccount,
  lastKnownSubject,
  markOtherDriver,
  recordObtained,
  rememberSubject,
} from "../api/token";
import { bounded } from "../api/deadline";
import { flushOutbox, heldDriverSubjectsOrNone } from "../capture/outbox";
import { completeSignIn, discardUserIfHolding, signOut, type SignedIn } from "./oidc";

let didNotFinish = false;

export function signInDidNotFinish(): boolean {
  return didNotFinish;
}

function isRedirectCallback(url: URL): boolean {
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
  markOtherDriver();
  await signOut();
}

export type RedirectOutcome = "none" | "signed-in" | "failed" | "undone";

export async function completeRedirect(): Promise<RedirectOutcome> {
  const url = new URL(window.location.href);
  if (!bearerMode() || !isRedirectCallback(url)) return "none";

  const stamps = await heldDriverSubjectsOrNone();

  const exchange = completeSignIn(url.href);
  let signedIn: SignedIn;
  try {
    signedIn = await bounded(exchange, "sign-in callback");
  } catch {
    didNotFinish = true;
    exchange.then(
      (late) => discardUserIfHolding(late.accessToken),
      () => undefined,
    );
    return "failed";
  } finally {
    window.history.replaceState(null, "", "/");
  }

  if (othersHeld(stamps, signedIn.subject)) {
    await undoSignIn();
    return "undone";
  }

  const before = lastKnownSubject();
  try {
    forgetAccount();
    rememberSubject(signedIn.subject);
  } catch {
    await discardUserIfHolding(signedIn.accessToken);
    didNotFinish = true;
    return "failed";
  }
  recordObtained(signedIn.accessToken);
  const returnTo = safeReturnPath(signedIn.returnTo);
  const openedForAnother = before !== null && before !== signedIn.subject && returnTo === "/my";
  window.history.replaceState(null, "", openedForAnother ? "/" : returnTo);
  void flushOutbox({ ignoreBackoff: true });
  return "signed-in";
}
