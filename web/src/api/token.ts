import { ApiError } from "./apiError";
import { bounded } from "./deadline";
import { getDevActorId } from "./devTenant";
import { discardUserIfHolding, renew, storedSession, type Tokens } from "../auth/oidc";

export const SUBJECT_KEY = "tyre.auth.subject";
export const TENANT_KEY = "tyre.auth.tenant";
export const STARTS_ON_MY_KEY = "tyre.auth.starts-on-my";
export const BRANDING_PREFIX = "tyre.branding.";
const OTHER_DRIVER_KEY = "tyre.auth.other-driver";

export function lastKnownSubject(): string | null {
  try {
    return window.localStorage.getItem(SUBJECT_KEY);
  } catch {
    return null;
  }
}

export function rememberSubject(subject: string): void {
  window.localStorage.setItem(SUBJECT_KEY, subject);
}

export function brandingTenant(): string | null {
  try {
    return window.localStorage.getItem(TENANT_KEY);
  } catch {
    return null;
  }
}

export function lastKnownToStartOnMy(): boolean {
  try {
    return window.localStorage.getItem(STARTS_ON_MY_KEY) === "1";
  } catch {
    return false;
  }
}

export function rememberAccount(
  account: { tenantId: string; startsOnMy: boolean },
  sentUnder: string | null,
): void {
  if (sentUnder === null || lastKnownSubject() !== sentUnder) return;
  try {
    window.localStorage.removeItem(STARTS_ON_MY_KEY);
    window.localStorage.setItem(TENANT_KEY, account.tenantId);
    if (account.startsOnMy) window.localStorage.setItem(STARTS_ON_MY_KEY, "1");
  } catch {
    // Only the cached brand and the short way to /my are lost.
  }
}

export function forgetAccount(): void {
  window.localStorage.removeItem(TENANT_KEY);
  window.localStorage.removeItem(STARTS_ON_MY_KEY);
}

export function markOtherDriver(): void {
  try {
    window.sessionStorage.setItem(OTHER_DRIVER_KEY, "1");
  } catch {
    // The sign-in screen shows its neutral line instead.
  }
}

export function otherDriverMarked(): boolean {
  try {
    return window.sessionStorage.getItem(OTHER_DRIVER_KEY) === "1";
  } catch {
    return false;
  }
}

export function clearOtherDriverMark(): void {
  try {
    window.sessionStorage.removeItem(OTHER_DRIVER_KEY);
  } catch {
    // The other-driver line may show once more.
  }
}

export function bearerMode(): boolean {
  if (import.meta.env.DEV) {
    try {
      return window.localStorage.getItem("tyre.dev.auth") === "bearer";
    } catch {
      return false;
    }
  }
  return true;
}

export function devHeaderPath(): boolean {
  return import.meta.env.DEV && !bearerMode();
}

export function authConfigured(): boolean {
  return Boolean(
    import.meta.env.VITE_AUTH_AUTHORITY &&
    import.meta.env.VITE_AUTH_CLIENT_ID &&
    import.meta.env.VITE_AUTH_API_SCOPE,
  );
}

export interface Sender {
  accessToken: string | null;
  subject: string | null;
}

const EXPIRY_SKEW_MS = 60_000;
const FRESH_TOKEN_MS = 60_000;

let freshTokenRefused = false;
let renewing: Promise<Tokens | null> | null = null;
let lapsed = false;
const lapseListeners = new Set<() => void>();
let lastObtained: { accessToken: string; at: number } | null = null;
let lastRefusedToken: string | null = null;

export function authUnavailable(): ApiError {
  return new ApiError(503, "sign-in is unavailable", "auth_unavailable");
}

export function freshTokenWasRefused(): boolean {
  return freshTokenRefused;
}

export function allowFreshTokenAgain(): void {
  if (!freshTokenRefused) return;
  freshTokenRefused = false;
  lastRefusedToken = lastObtained?.accessToken ?? null;
}

export function sessionLapsed(): boolean {
  return lapsed;
}

export function onLapse(listener: () => void): () => void {
  lapseListeners.add(listener);
  return () => {
    lapseListeners.delete(listener);
  };
}

export function recordObtained(accessToken: string): void {
  lastObtained = { accessToken, at: Date.now() };
  if (lastRefusedToken === accessToken) lastRefusedToken = null;
}

export function clearSession(): void {
  lastObtained = null;
  lastRefusedToken = null;
  window.localStorage.removeItem(SUBJECT_KEY);
  forgetAccount();
}

function setLapsed(value: boolean): void {
  if (lapsed === value) return;
  lapsed = value;
  lapseListeners.forEach((listener) => listener());
}

type Renewed = Tokens | null;

async function discardUnlessLastKnownDriver(tokens: Renewed): Promise<Renewed> {
  if (tokens === null || tokens.subject === lastKnownSubject()) return tokens;
  await discardUserIfHolding(tokens.accessToken);
  return null;
}

function obtainedNow(tokens: Renewed): Renewed {
  if (tokens !== null) recordObtained(tokens.accessToken);
  return tokens;
}

function renewOnce(): Promise<Renewed> {
  renewing ??= bounded(
    renew().then(discardUnlessLastKnownDriver).then(obtainedNow),
    "sign-in renewal",
  ).finally(() => {
    renewing = null;
  });
  return renewing;
}

export async function credential(): Promise<{ accessToken: string; subject: string }> {
  if (freshTokenRefused || !authConfigured()) throw authUnavailable();
  const stored = await storedSession();
  const subject = lastKnownSubject();
  if (
    stored !== null &&
    stored.subject === subject &&
    stored.accessToken !== lastRefusedToken &&
    stored.expiresAt - EXPIRY_SKEW_MS > Date.now()
  ) {
    setLapsed(false);
    return { accessToken: stored.accessToken, subject: stored.subject };
  }
  const renewed = subject === null ? null : await renewOnce();
  setLapsed(renewed === null);
  if (renewed === null) throw new ApiError(401, "signed out", "signed_out");
  return { accessToken: renewed.accessToken, subject: renewed.subject };
}

export function sender(): Promise<Sender> {
  if (devHeaderPath()) {
    return Promise.resolve({ accessToken: null, subject: getDevActorId() });
  }
  return credential();
}

export function stampSubject(): string | null {
  if (devHeaderPath()) return getDevActorId();
  return lastKnownSubject();
}

async function renewRefused(accessToken: string): Promise<void> {
  const stored = await storedSession();
  if (stored?.accessToken === accessToken && stored.subject === lastKnownSubject()) {
    await renewOnce();
  }
}

export function recordRefusal(accessToken: string): boolean {
  if (freshTokenRefused) return true;
  const age = lastObtained?.accessToken === accessToken ? Date.now() - lastObtained.at : -1;
  if (age >= 0 && age < FRESH_TOKEN_MS) {
    console.error(
      "The API refused a token obtained less than a minute ago, so a new one would be refused too. This page stops calling the API until somebody presses Try again or loads it again (ADR-0016).",
    );
    freshTokenRefused = true;
    return true;
  }
  lastRefusedToken = accessToken;
  void renewRefused(accessToken).catch(() => undefined);
  return false;
}
