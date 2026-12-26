import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { INavigator } from "oidc-client-ts";

import { REQUEST_TIMEOUT_SECONDS } from "../api/deadline";
import { LIBRARY_USER_KEY, plantSession } from "../test/librarySession";
import { createAuth } from "./oidc";

const IDP = "https://idp.test";
const SETTINGS = {
  authority: `${IDP}/`,
  clientId: "pwa",
  apiScope: "api://tyre-api/access_as_user",
  origin: "http://localhost:5173",
};
const DISCOVERY_URL = `${IDP}/.well-known/openid-configuration`;
const DISCOVERY = {
  issuer: `${IDP}/`,
  authorization_endpoint: `${IDP}/authorize`,
  token_endpoint: `${IDP}/token`,
  end_session_endpoint: `${IDP}/logout`,
};

const navigated: string[] = [];
let navigation: Promise<unknown> = Promise.resolve();
const navigator = {
  prepare: () =>
    Promise.resolve({
      navigate: (p: { url: string }) => {
        navigated.push(p.url);
        return navigation;
      },
      close: () => undefined,
    }),
  callback: () => Promise.resolve(),
} as unknown as INavigator;

function discoveryBodyStalls() {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(
        new Response(new ReadableStream(), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    ),
  );
}

function discoveryAnswers() {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify(DISCOVERY), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    ),
  );
}

function discoveryHeld(): () => void {
  let answer = () => undefined as void;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          answer = () =>
            resolve(
              new Response(JSON.stringify(DISCOVERY), {
                status: 200,
                headers: { "Content-Type": "application/json" },
              }),
            );
        }),
    ),
  );
  return () => answer();
}

function storeUser(expiresInSeconds: number) {
  plantSession({
    accessToken: "at",
    subject: "oid-a",
    expiresInSeconds,
    refreshToken: "rt",
    idToken: "id-token-naming-the-driver",
  });
}

const PENDING = "pending" as const;

async function afterTheBound(work: Promise<unknown>): Promise<unknown> {
  const settled = work.then(
    () => "resolved",
    (e: unknown) => e,
  );
  await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_SECONDS * 1000);
  return Promise.race([settled, Promise.resolve(PENDING)]);
}

beforeEach(() => {
  navigated.length = 0;
  navigation = Promise.resolve();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("signIn rejects once the bound passes on a discovery body that never arrives", async () => {
  discoveryBodyStalls();

  const result = await afterTheBound(createAuth(SETTINGS, navigator).signIn("/"));

  expect(result).toBeInstanceOf(Error);
  expect(navigated).toEqual([]);
});

it("signOut answers local-only once the bound passes, after clearing the local session", async () => {
  window.localStorage.setItem("tyre.auth.subject", "oid-a");
  storeUser(3600);
  discoveryBodyStalls();

  const signingOut = createAuth(SETTINGS, navigator).signOut();

  expect(await afterTheBound(signingOut)).toBe("resolved");
  await expect(signingOut).resolves.toBe("local-only");
  expect(navigated).toEqual([]);
  expect(window.localStorage.getItem("tyre.auth.subject")).toBeNull();
  expect(window.localStorage.getItem(LIBRARY_USER_KEY)).toBeNull();
});

it("signOut removes the stored user when discovery cannot be fetched at all", async () => {
  window.localStorage.setItem("tyre.auth.subject", "oid-a");
  storeUser(3600);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );

  await expect(createAuth(SETTINGS, navigator).signOut()).resolves.toBe("local-only");

  expect(navigated).toEqual([]);
  expect(window.localStorage.getItem(LIBRARY_USER_KEY)).toBeNull();
});

it("renew rejects once the bound passes on a stalled discovery, before any token is sent", async () => {
  storeUser(-60);
  discoveryBodyStalls();

  const result = await afterTheBound(createAuth(SETTINGS, navigator).renew());

  expect(result).toBeInstanceOf(Error);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(DISCOVERY_URL, expect.anything());
  expect(window.localStorage.getItem(LIBRARY_USER_KEY)).not.toBeNull();
});

it("renew answers null, with no iframe, when the stored user goes during discovery", async () => {
  storeUser(-60);
  const answer = discoveryHeld();

  const renewing = createAuth(SETTINGS, navigator).renew();
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  window.localStorage.removeItem(LIBRARY_USER_KEY);
  answer();

  expect(await afterTheBound(renewing)).toBe("resolved");
  await expect(renewing).resolves.toBeNull();
  expect(document.querySelector("iframe")).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("does not bound the redirect itself once discovery has answered", async () => {
  discoveryAnswers();
  navigation = new Promise(() => undefined);

  const signingIn = createAuth(SETTINGS, navigator).signIn("/");
  await vi.waitFor(() => expect(navigated).toHaveLength(1));

  expect(await afterTheBound(signingIn)).toBe(PENDING);
});
