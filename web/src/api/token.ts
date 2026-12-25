import { ApiError } from "./apiError";
import { bounded } from "./deadline";
import { getDevActorId } from "./devTenant";
import { discardUser, renew, storedSession, type Tokens } from "../auth/oidc";

export const SUBJECT_KEY = "tyre.auth.subject";
export const TENANT_KEY = "tyre.auth.tenant";
export const BRANDING_PREFIX = "tyre.branding.";
export const OTHER_DRIVER_KEY = "tyre.auth.other-driver";

function forgetOldCopy(): void {
  try {
    window.localStorage.removeItem("tyre.auth.mirror");
  } catch {
    // Storage is blocked: nothing to remove.
  }
}
forgetOldCopy();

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

export function rememberTenant(tenantId: string, sentUnder: string | null): void {
  if (sentUnder === null || lastKnownSubject() !== sentUnder) return;
  try {
    window.localStorage.setItem(TENANT_KEY, tenantId);
  } catch {
    // Only the cached brand is lost.
  }
}

export function forgetTenant(): void {
  window.localStorage.removeItem(TENANT_KEY);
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
const FRESH_MS = 60_000;

let latched = false;
let renewing: Promise<Tokens | null> | null = null;
let lapsed = false;
const lapseListeners = new Set<() => void>();
let obtained: { accessToken: string; at: number } | null = null;
let refusedToken: string | null = null;

export function authUnavailable(): ApiError {
  return new ApiError(503, "sign-in is unavailable", "auth_unavailable");
}

export function isLatched(): boolean {
  return latched;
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
  obtained = { accessToken, at: Date.now() };
  if (refusedToken === accessToken) refusedToken = null;
}

export function clearSession(): void {
  obtained = null;
  refusedToken = null;
  forgetOldCopy();
  window.localStorage.removeItem(SUBJECT_KEY);
  window.localStorage.removeItem(TENANT_KEY);
}

function setLapsed(value: boolean): void {
  if (lapsed === value) return;
  lapsed = value;
  lapseListeners.forEach((listener) => listener());
}

type Renewed = Tokens | null;

async function sameDriver(tokens: Renewed): Promise<Renewed> {
  if (tokens === null || tokens.subject === lastKnownSubject()) return tokens;
  try {
    await discardUser(tokens.accessToken);
  } catch {
    // A user left in storage serves no call unless it is the last-known subject.
  }
  return null;
}

function obtainedNow(tokens: Renewed): Renewed {
  if (tokens !== null) recordObtained(tokens.accessToken);
  return tokens;
}

function renewOnce(): Promise<Renewed> {
  renewing ??= bounded(renew().then(sameDriver).then(obtainedNow), "sign-in renewal").finally(
    () => {
      renewing = null;
    },
  );
  return renewing;
}

export async function credential(): Promise<{ accessToken: string; subject: string }> {
  if (latched || !authConfigured()) throw authUnavailable();
  const stored = await storedSession();
  const subject = lastKnownSubject();
  const usable =
    stored !== null &&
    stored.subject === subject &&
    stored.accessToken !== refusedToken &&
    stored.expiresAt - EXPIRY_SKEW_MS > Date.now();
  const current = usable ? stored : subject === null ? null : await renewOnce();
  setLapsed(current === null);
  if (current === null) throw new ApiError(401, "signed out", "signed_out");
  return { accessToken: current.accessToken, subject: current.subject };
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

export function refused(accessToken: string): boolean {
  if (latched) return true;
  const age = obtained?.accessToken === accessToken ? Date.now() - obtained.at : -1;
  if (age >= 0 && age < FRESH_MS) {
    console.error("API refused a fresh token (ADR-0016)");
    latched = true;
    return true;
  }
  refusedToken = accessToken;
  void renewRefused(accessToken).catch(() => undefined);
  return false;
}
