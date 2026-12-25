import { User, type IdTokenClaims } from "oidc-client-ts";

export const LIBRARY_USER_KEY = "oidc.user:https://idp.test/:pwa";

export interface PlantedSession {
  accessToken: string;
  subject: string | null;
  expiresInSeconds?: number;
  refreshToken?: string | null;
  idToken?: string;
}

export function plantSession(session: PlantedSession): void {
  const profile: IdTokenClaims = {
    sub: "pairwise-1",
    iss: "https://idp.test/",
    aud: "pwa",
    exp: 0,
    iat: 0,
    ...(session.subject === null ? {} : { oid: session.subject }),
  };
  const user = new User({
    access_token: session.accessToken,
    token_type: "Bearer",
    profile,
    expires_at: Math.floor(Date.now() / 1000) + (session.expiresInSeconds ?? 3600),
    refresh_token: session.refreshToken === null ? undefined : (session.refreshToken ?? "rt"),
    id_token: session.idToken,
  });
  window.localStorage.setItem(LIBRARY_USER_KEY, user.toStorageString());
}

export function storedAccessToken(): string | null {
  const raw = window.localStorage.getItem(LIBRARY_USER_KEY);
  return raw === null ? null : (JSON.parse(raw) as { access_token: string }).access_token;
}
