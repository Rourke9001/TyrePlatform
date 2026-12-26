import {
  ErrorResponse,
  UserManager,
  WebStorageStateStore,
  type INavigator,
  type OidcMetadata,
  type User,
} from "oidc-client-ts";

import { REQUEST_TIMEOUT_SECONDS } from "../api/deadline";
import { fetchDiscovery } from "../api/discovery";
import { BRANDING_PREFIX, clearSession } from "../api/token";

export interface Tokens {
  accessToken: string;
  expiresAt: number;
  subject: string;
}

export interface SignedIn extends Tokens {
  returnTo: unknown;
}

export interface AuthSettings {
  authority: string;
  clientId: string;
  apiScope: string;
  origin: string;
  metadata?: Partial<OidcMetadata>;
}

export type SignOutOutcome = "redirected" | "local-only";

export interface Auth {
  signIn(returnTo: string): Promise<void>;
  completeSignIn(url: string): Promise<SignedIn>;
  renew(): Promise<Tokens | null>;
  signOut(): Promise<SignOutOutcome>;
  storedSession(): Promise<Tokens | null>;
  discardUserIfHolding(accessToken: string): Promise<void>;
}

const TRANSIENT_CODES = new Set(["server_error", "temporarily_unavailable"]);

function tokensOf(user: User): Tokens {
  const oid = user.profile.oid;
  if (typeof oid !== "string" || user.expires_at === undefined) {
    throw new Error("the sign-in returned no oid or no expiry");
  }
  return { accessToken: user.access_token, expiresAt: user.expires_at * 1000, subject: oid };
}

function returnToOf(state: unknown): unknown {
  return typeof state === "object" && state !== null && "returnTo" in state
    ? state.returnTo
    : undefined;
}

function forgetIdentity(): void {
  clearSession();
  const storage = window.localStorage;
  const branded: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(BRANDING_PREFIX)) branded.push(key);
  }
  branded.forEach((key) => storage.removeItem(key));
}

function isDiscovery(body: unknown): body is Partial<OidcMetadata> {
  const d = body as Partial<
    Record<"issuer" | "authorization_endpoint" | "token_endpoint", unknown>
  > | null;
  return (
    typeof d?.issuer === "string" &&
    typeof d.authorization_endpoint === "string" &&
    typeof d.token_endpoint === "string"
  );
}

async function discover(url: string): Promise<Partial<OidcMetadata>> {
  const body = await fetchDiscovery(url);
  if (!isDiscovery(body)) throw new Error("sign-in discovery named no endpoints");
  return body;
}

export function createAuth(settings: AuthSettings, redirectNavigator?: INavigator): Auth {
  const base = {
    authority: settings.authority,
    client_id: settings.clientId,
    redirect_uri: `${settings.origin}/`,
    post_logout_redirect_uri: `${settings.origin}/`,
    scope: `openid profile offline_access ${settings.apiScope}`,
    userStore: new WebStorageStateStore({ store: window.localStorage }),
    automaticSilentRenew: false,
    monitorSession: false,
    loadUserInfo: false,
    requestTimeoutInSeconds: REQUEST_TIMEOUT_SECONDS,
  };

  const reader = new UserManager(base);
  let network: Promise<UserManager> | null = settings.metadata
    ? Promise.resolve(new UserManager({ ...base, metadata: settings.metadata }, redirectNavigator))
    : null;

  function networkManager(): Promise<UserManager> {
    if (network !== null) return network;
    const pending = discover(reader.settings.metadataUrl).then(
      (metadata) => new UserManager({ ...base, metadata }, redirectNavigator),
    );
    network = pending;
    void pending.catch(() => {
      if (network === pending) network = null;
    });
    return pending;
  }

  async function refreshable(): Promise<string | null> {
    let user: User | null;
    try {
      user = await reader.getUser();
    } catch {
      await reader.removeUser().catch(() => undefined);
      return null;
    }
    if (user?.refresh_token) return user.refresh_token;
    if (user) await reader.removeUser();
    return null;
  }

  async function removeIf(holds: (user: User) => boolean): Promise<void> {
    const user = await reader.getUser();
    if (user !== null && holds(user)) await reader.removeUser();
  }

  return {
    async signIn(returnTo) {
      const manager = await networkManager();
      await manager.signinRedirect({ state: { returnTo } });
    },
    async completeSignIn(url) {
      const manager = await networkManager();
      const user = await manager.signinRedirectCallback(url);
      try {
        return { ...tokensOf(user), returnTo: returnToOf(user.state) };
      } catch (error) {
        await removeIf((stored) => stored.access_token === user.access_token);
        throw error;
      }
    },
    async renew() {
      if ((await refreshable()) === null) return null;
      const manager = await networkManager();
      const sent = await refreshable();
      if (sent === null) return null;
      let renewed: User | null;
      try {
        renewed = await manager.signinSilent({
          silentRequestTimeoutInSeconds: REQUEST_TIMEOUT_SECONDS,
        });
      } catch (error) {
        if (error instanceof ErrorResponse) {
          if (!TRANSIENT_CODES.has(error.error ?? "")) {
            await removeIf((user) => user.refresh_token === sent);
            return null;
          }
          throw Object.assign(new Error(error.message), { error: error.error });
        }
        throw error;
      }
      if (renewed === null) {
        await removeIf((user) => user.refresh_token === sent);
        return null;
      }
      const renewedToken = renewed.access_token;
      try {
        return tokensOf(renewed);
      } catch {
        await removeIf((user) => user.access_token === renewedToken);
        return null;
      }
    },
    async storedSession() {
      try {
        const user = await reader.getUser();
        return user === null ? null : tokensOf(user);
      } catch {
        return null;
      }
    },
    async discardUserIfHolding(accessToken) {
      await removeIf((user) => user.access_token === accessToken);
    },
    async signOut() {
      forgetIdentity();
      const hint = (await reader.getUser().catch(() => null))?.id_token;
      try {
        await reader.removeUser();
        const manager = await networkManager();
        await manager.signoutRedirect(hint === undefined ? {} : { id_token_hint: hint });
        return "redirected";
      } catch {
        return "local-only";
      }
    },
  };
}

let instance: Auth | null = null;

function auth(): Auth {
  instance ??= createAuth({
    authority: import.meta.env.VITE_AUTH_AUTHORITY ?? "",
    clientId: import.meta.env.VITE_AUTH_CLIENT_ID ?? "",
    apiScope: import.meta.env.VITE_AUTH_API_SCOPE ?? "",
    origin: window.location.origin,
  });
  return instance;
}

export async function signIn(returnTo: string): Promise<void> {
  return auth().signIn(returnTo);
}

export async function completeSignIn(url: string): Promise<SignedIn> {
  return auth().completeSignIn(url);
}

export async function renew(): Promise<Tokens | null> {
  return auth().renew();
}

export async function signOut(): Promise<SignOutOutcome> {
  return auth().signOut();
}

export async function storedSession(): Promise<Tokens | null> {
  try {
    return await auth().storedSession();
  } catch {
    return null;
  }
}

export async function discardUserIfHolding(accessToken: string): Promise<void> {
  try {
    await auth().discardUserIfHolding(accessToken);
  } catch {
    // A user left in storage serves no call unless it is the last-known subject.
  }
}
