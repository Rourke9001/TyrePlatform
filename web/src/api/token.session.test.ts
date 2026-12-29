import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { REQUEST_TIMEOUT_SECONDS } from "./deadline";
import { SUBJECT_KEY, TENANT_KEY } from "./token";
import { bearerSession } from "../test/bearerSession";
import { me } from "../test/fixtures";
import { LIBRARY_USER_KEY, plantSession, storedAccessToken } from "../test/librarySession";

vi.mock("../auth/oidc", async (importOriginal) => {
  const real = await importOriginal<typeof import("../auth/oidc")>();
  return {
    ...real,
    renew: vi.fn(real.renew),
    discardUserIfHolding: vi.fn(real.discardUserIfHolding),
    storedSession: vi.fn(real.storedSession),
  };
});

const IDP = "https://idp.test";
const DISCOVERY_URL = `${IDP}/.well-known/openid-configuration`;
const TOKEN_URL = `${IDP}/token`;
const DISCOVERY = {
  issuer: `${IDP}/`,
  authorization_endpoint: `${IDP}/authorize`,
  token_endpoint: TOKEN_URL,
  end_session_endpoint: `${IDP}/logout`,
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function tokens(accessToken: string, refreshToken: string) {
  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: "Bearer",
    expires_in: 3600,
  };
}

function stalled(status: number) {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start: (c) => {
        controller = c;
      },
    }),
    { status, headers: { "Content-Type": "application/json" } },
  );
  return {
    response,
    finish(body: unknown) {
      controller?.enqueue(new TextEncoder().encode(JSON.stringify(body)));
      controller?.close();
    },
  };
}

function identityProvider(...answers: Response[]) {
  const sent: string[] = [];
  const api: (Response | (() => Response))[] = [];
  const bearers: string[] = [];
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === DISCOVERY_URL) return Promise.resolve(json(200, DISCOVERY));
    if (url === TOKEN_URL) {
      sent.push(new URLSearchParams(init?.body as URLSearchParams).get("refresh_token") ?? "");
      const next = answers.shift();
      return next ? Promise.resolve(next) : Promise.reject(new TypeError("no answer queued"));
    }
    if (url === "/api/me") {
      bearers.push(new Headers(init?.headers).get("Authorization")?.replace("Bearer ", "") ?? "");
      const next = api.shift();
      if (next === undefined) return Promise.reject(new TypeError("no answer queued"));
      return Promise.resolve(typeof next === "function" ? next() : next);
    }
    return Promise.reject(new TypeError(`unexpected request ${url}`));
  });
  vi.stubGlobal("fetch", fetchMock);
  return { sent, answers, api, bearers, fetchMock };
}

function unauthorized(): Response {
  return json(401, { code: "unauthorized", message: "the token was refused" });
}

async function firstRenewalSettled(oidc: typeof import("../auth/oidc")): Promise<void> {
  const r1 = vi.mocked(oidc.renew).mock.results[0]?.value as Promise<unknown> | undefined;
  await r1?.catch(() => undefined);
}

async function otherDriversTokenDiscarded(
  oidc: typeof import("../auth/oidc"),
  accessToken: string,
): Promise<void> {
  await vi.waitFor(() => expect(oidc.discardUserIfHolding).toHaveBeenCalledWith(accessToken));
  await (vi.mocked(oidc.discardUserIfHolding).mock.results[0]?.value as Promise<void> | undefined);
}

async function fresh() {
  vi.resetModules();
  const token = await import("./token");
  const oidc = await import("../auth/oidc");
  const { ApiError } = await import("./apiError");
  const { fetchMe } = await import("../auth/me");
  const { failureOf } = await import("../auth/actorContext");
  return { token, oidc, ApiError, fetchMe, failureOf };
}

beforeEach(() => {
  vi.clearAllMocks();
  bearerSession();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("answers a live stored token with no request", async () => {
  const fetchSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);
  plantSession({ accessToken: "at-1", oid: "oid-a" });
  window.localStorage.setItem(SUBJECT_KEY, "oid-a");
  const { token } = await fresh();

  await expect(token.credential()).resolves.toEqual({ accessToken: "at-1", subject: "oid-a" });
  expect(fetchSpy).not.toHaveBeenCalled();
});

it("never uses a stored user whose oid is not the last-known subject, and its renewal removes it", async () => {
  plantSession({ accessToken: "at-b", oid: "oid-b", refreshToken: "rt-b" });
  window.localStorage.setItem(SUBJECT_KEY, "oid-a");
  const idp = identityProvider(json(200, tokens("at-b2", "rt-b2")));
  const { token } = await fresh();

  await expect(token.credential()).rejects.toMatchObject({ status: 401, code: "signed_out" });
  expect(idp.sent).toEqual(["rt-b"]);
  expect(storedAccessToken()).toBeNull();
});

it("keeps that user when a sign-in writes its subject while the renewal is in flight", async () => {
  plantSession({ accessToken: "at-b", oid: "oid-b", refreshToken: "rt-b" });
  window.localStorage.setItem(SUBJECT_KEY, "oid-a");
  const refresh = stalled(200);
  const idp = identityProvider(refresh.response);
  const { token } = await fresh();

  const call = token.credential();
  await vi.waitFor(() => expect(idp.sent).toEqual(["rt-b"]));
  window.localStorage.setItem(SUBJECT_KEY, "oid-b");
  refresh.finish(tokens("at-b2", "rt-b2"));

  await expect(call).resolves.toEqual({ accessToken: "at-b2", subject: "oid-b" });
  expect(storedAccessToken()).toBe("at-b2");
});

it("replaces a token refused with 401 in the library at once, so a reload after it lands sends the renewed one", async () => {
  plantSession({ accessToken: "at-1", oid: "oid-a", refreshToken: "rt-1" });
  window.localStorage.setItem(SUBJECT_KEY, "oid-a");
  const idp = identityProvider(json(200, tokens("at-2", "rt-2")));
  const { token, oidc } = await fresh();

  expect(token.recordRefusal("at-1")).toBe(false);
  await vi.waitFor(() => expect(storedAccessToken()).toBe("at-2"));
  await firstRenewalSettled(oidc);

  const reloaded = await fresh();
  await expect(reloaded.token.credential()).resolves.toEqual({
    accessToken: "at-2",
    subject: "oid-a",
  });
  expect(idp.sent).toEqual(["rt-1"]);
});

describe("fetchMe after a 401 from the API", () => {
  beforeEach(() => {
    plantSession({ accessToken: "at-1", oid: "oid-a", refreshToken: "rt-1" });
    window.localStorage.setItem(SUBJECT_KEY, "oid-a");
  });

  it("reaches the actor on a reload whose refused token's renewal never landed", async () => {
    const idp = identityProvider();
    const before = await fresh();
    expect(before.token.recordRefusal("at-1")).toBe(false);
    await vi.waitFor(() => expect(before.oidc.renew).toHaveBeenCalledTimes(1));
    await firstRenewalSettled(before.oidc);
    expect(storedAccessToken()).toBe("at-1");

    idp.answers.push(json(200, tokens("at-2", "rt-2")));
    idp.api.push(unauthorized(), json(200, me({ displayName: "Driver A", tenantId: "t-a" })));
    const reloaded = await fresh();

    await expect(reloaded.fetchMe()).resolves.toMatchObject({ displayName: "Driver A" });
    expect(idp.bearers).toEqual(["at-1", "at-2"]);
    expect(idp.sent).toEqual(["rt-1", "rt-1"]);
    expect(storedAccessToken()).toBe("at-2");
    expect(window.localStorage.getItem(TENANT_KEY)).toBe("t-a");
  });

  it.each([
    ["stalls past its bound", true],
    ["finds no signal", false],
  ])("says the sign-in was not renewed when the retry's renewal %s", async (_, stall) => {
    if (stall) vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const idp = stall ? identityProvider(stalled(200).response) : identityProvider();
    idp.api.push(unauthorized());
    const { fetchMe, failureOf } = await fresh();

    const call = fetchMe().catch((e: unknown) => e);
    if (stall) await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_SECONDS * 1000);
    const error = await call;

    expect(error).toMatchObject({ status: 503, code: "not_renewed" });
    expect(failureOf(error)).toBeNull();
    expect(idp.bearers).toEqual(["at-1"]);
    expect(idp.sent).toEqual(["rt-1"]);
  });

  it("latches after exactly two requests when the retry's new token is refused too", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const idp = identityProvider(json(200, tokens("at-2", "rt-2")));
    idp.api.push(unauthorized(), unauthorized());
    const { fetchMe, token, failureOf } = await fresh();

    const error = await fetchMe().catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 503, code: "auth_unavailable" });
    expect(failureOf(error)).toBe("unavailable");
    expect(idp.bearers).toEqual(["at-1", "at-2"]);
    expect(token.freshTokenWasRefused()).toBe(true);
    expect(logged).toHaveBeenCalledTimes(1);

    await expect(fetchMe()).rejects.toMatchObject({ code: "auth_unavailable" });
    expect(idp.bearers).toHaveLength(2);
    logged.mockRestore();
  });

  it("asks for a new sign-in and sends again when somebody presses Try again after that", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const idp = identityProvider(
      json(200, tokens("at-2", "rt-2")),
      json(200, tokens("at-3", "rt-3")),
    );
    idp.api.push(unauthorized(), unauthorized(), unauthorized());
    const { fetchMe, token } = await fresh();
    await expect(fetchMe()).rejects.toMatchObject({ code: "auth_unavailable" });
    idp.bearers.length = 0;
    idp.sent.length = 0;

    token.allowFreshTokenAgain();
    await expect(fetchMe()).rejects.toMatchObject({ code: "auth_unavailable" });

    expect(idp.bearers).toEqual(["at-3"]);
    expect(idp.sent).toEqual(["rt-2"]);
    await expect(fetchMe()).rejects.toMatchObject({ code: "auth_unavailable" });
    expect(idp.bearers).toHaveLength(1);
    logged.mockRestore();
  });

  it.each([
    ["accepts it, the actor shows", json(200, me({ displayName: "Driver A" })), null],
    ["refuses it, the store latches", unauthorized(), "auth_unavailable"],
  ])(
    "sends a renewed token that is the same string once, and the API %s",
    async (_, answer, code) => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const idp = identityProvider(json(200, tokens("at-1", "rt-2")));
      idp.api.push(unauthorized(), answer);
      const { fetchMe } = await fresh();

      const result = await fetchMe().catch((e: unknown) => e);
      if (code === null) expect(result).toMatchObject({ displayName: "Driver A" });
      else expect(result).toMatchObject({ status: 503, code });
      expect(idp.bearers).toEqual(["at-1", "at-1"]);
      expect(idp.sent).toEqual(["rt-1"]);
      logged.mockRestore();
    },
  );

  it("retries only once when the retry's token, renewed by another tab, is refused too", async () => {
    const idp = identityProvider();
    idp.api.push(
      () => {
        plantSession({ accessToken: "at-2", oid: "oid-a", refreshToken: "rt-2" });
        return unauthorized();
      },
      unauthorized(),
      json(200, me()),
    );
    const { fetchMe, ApiError } = await fresh();

    const error = await fetchMe().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 401, code: "token_refused" });
    expect(idp.bearers).toEqual(["at-1", "at-2"]);
  });

  it.each([
    ["no driver has signed in", () => window.localStorage.removeItem(SUBJECT_KEY), []],
    [
      "the session lapses",
      () => plantSession({ accessToken: "at-1", oid: "oid-a", expiresInSeconds: -60 }),
      [json(400, { error: "invalid_grant" })],
    ],
  ])("does not retry the store's own signed_out when %s", async (_, state, answers) => {
    state();
    const idp = identityProvider(...answers);
    const { fetchMe, oidc } = await fresh();

    await expect(fetchMe()).rejects.toMatchObject({ status: 401, code: "signed_out" });
    expect(oidc.storedSession).toHaveBeenCalledTimes(1);
    expect(idp.bearers).toEqual([]);
  });

  it("writes no tenant when another sign-in changed the subject while the retry was in flight", async () => {
    const idp = identityProvider(json(200, tokens("at-2", "rt-2")));
    idp.api.push(unauthorized(), () => {
      window.localStorage.setItem(SUBJECT_KEY, "oid-b");
      return json(200, me({ tenantId: "t-a" }));
    });
    const { fetchMe } = await fresh();

    await expect(fetchMe()).resolves.toMatchObject({ tenantId: "t-a" });
    expect(idp.bearers).toEqual(["at-1", "at-2"]);
    expect(window.localStorage.getItem(TENANT_KEY)).toBeNull();
  });
});

describe("a renewal past its bound", () => {
  beforeEach(() => {
    plantSession({
      accessToken: "at-s0",
      oid: "oid-s",
      expiresInSeconds: -60,
      refreshToken: "rt-s0",
    });
    window.localStorage.setItem(SUBJECT_KEY, "oid-s");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  async function abandoned(
    token: typeof import("./token"),
    ApiError: typeof import("./apiError").ApiError,
  ) {
    const first = token.credential().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_SECONDS * 1000);
    const error = await first;
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ApiError);
    expect(token.sessionLapsed()).toBe(false);
  }

  it("rejects as no signal at the bound, and the next call starts a new renewal", async () => {
    const r1 = stalled(200);
    const idp = identityProvider(r1.response, json(200, tokens("at-r2", "rt-r2")));
    const { token, ApiError } = await fresh();

    await abandoned(token, ApiError);
    await expect(token.credential()).resolves.toEqual({ accessToken: "at-r2", subject: "oid-s" });
    // Entra does not revoke a refresh token when it is redeemed, so the retry
    // can send the same one.
    expect(idp.sent).toEqual(["rt-s0", "rt-s0"]);
  });

  it("never lapses the session or removes the stored user, however often it times out", async () => {
    const idp = identityProvider(
      stalled(200).response,
      stalled(200).response,
      stalled(200).response,
    );
    const { token, ApiError } = await fresh();

    for (let i = 0; i < 3; i++) {
      await abandoned(token, ApiError);
      expect(storedAccessToken()).toBe("at-s0");
    }
    expect(idp.sent).toHaveLength(3);
  });

  it.each([
    ["succeeds", 200, tokens("at-r1", "rt-r1"), "at-r1"],
    ["is refused", 400, { error: "invalid_grant" }, "at-r2"],
  ])(
    "after a retry succeeded, R1 that %s late leaves S a live token",
    async (_, status, body, live) => {
      const r1 = stalled(status);
      const idp = identityProvider(r1.response, json(200, tokens("at-r2", "rt-r2")));
      const { token, oidc, ApiError } = await fresh();
      await abandoned(token, ApiError);
      await expect(token.credential()).resolves.toMatchObject({ accessToken: "at-r2" });

      r1.finish(body);
      if (status === 200) await vi.waitFor(() => expect(storedAccessToken()).toBe("at-r1"));
      else await firstRenewalSettled(oidc);

      expect(storedAccessToken()).toBe(live);
      await expect(token.credential()).resolves.toEqual({ accessToken: live, subject: "oid-s" });
      expect(idp.sent).toHaveLength(2);
    },
  );

  function signOutInThisTab(token: typeof import("./token")): void {
    token.clearSession();
    window.localStorage.removeItem(LIBRARY_USER_KEY);
  }

  function signOutInAnotherTab(): void {
    window.localStorage.removeItem(SUBJECT_KEY);
    window.localStorage.removeItem(LIBRARY_USER_KEY);
  }

  it.each([
    ["this tab's sign-out", signOutInThisTab, "succeeds", 200, tokens("at-r1", "rt-r1")],
    ["this tab's sign-out", signOutInThisTab, "is refused", 400, { error: "invalid_grant" }],
    ["another tab's sign-out", signOutInAnotherTab, "succeeds", 200, tokens("at-r1", "rt-r1")],
    ["another tab's sign-out", signOutInAnotherTab, "is refused", 400, { error: "invalid_grant" }],
  ])(
    "after %s, R1 that %s late leaves the store empty and the page signed out",
    async (_, signOut, __, status, body) => {
      const r1 = stalled(status);
      const idp = identityProvider(r1.response);
      const { token, oidc, ApiError } = await fresh();
      await abandoned(token, ApiError);
      signOut(token);

      r1.finish(body);
      if (status === 200) await otherDriversTokenDiscarded(oidc, "at-r1");
      else await firstRenewalSettled(oidc);

      expect(storedAccessToken()).toBeNull();
      await expect(token.credential()).rejects.toMatchObject({
        status: 401,
        code: "signed_out",
      });
      expect(idp.sent).toHaveLength(1);
    },
  );

  it("after another driver's sign-in, R1 that succeeds late is removed, and B signs in again once", async () => {
    const r1 = stalled(200);
    identityProvider(r1.response);
    const { token, oidc, ApiError } = await fresh();
    await abandoned(token, ApiError);
    plantSession({ accessToken: "at-b", oid: "oid-b", refreshToken: "rt-b" });
    window.localStorage.setItem(SUBJECT_KEY, "oid-b");

    r1.finish(tokens("at-r1", "rt-r1"));
    await otherDriversTokenDiscarded(oidc, "at-r1");

    expect(storedAccessToken()).toBeNull();
    await expect(token.credential()).rejects.toMatchObject({ status: 401, code: "signed_out" });
  });

  it("after another driver's sign-in, R1 that is refused late leaves B's session alone", async () => {
    const r1 = stalled(400);
    const idp = identityProvider(r1.response);
    const { token, oidc, ApiError } = await fresh();
    await abandoned(token, ApiError);
    plantSession({ accessToken: "at-b", oid: "oid-b", refreshToken: "rt-b" });
    window.localStorage.setItem(SUBJECT_KEY, "oid-b");

    r1.finish({ error: "invalid_grant" });
    await firstRenewalSettled(oidc);

    expect(storedAccessToken()).toBe("at-b");
    await expect(token.credential()).resolves.toEqual({ accessToken: "at-b", subject: "oid-b" });
    expect(idp.sent).toHaveLength(1);
  });

  it("after the retry was refused, R1 that succeeds late brings S's session back", async () => {
    const r1 = stalled(200);
    identityProvider(r1.response, json(400, { error: "invalid_grant" }));
    const { token, ApiError } = await fresh();
    await abandoned(token, ApiError);
    await expect(token.credential()).rejects.toMatchObject({ status: 401, code: "signed_out" });
    expect(storedAccessToken()).toBeNull();
    expect(token.sessionLapsed()).toBe(true);

    r1.finish(tokens("at-r1", "rt-r1"));
    await vi.waitFor(() => expect(storedAccessToken()).toBe("at-r1"));

    await expect(token.credential()).resolves.toEqual({ accessToken: "at-r1", subject: "oid-s" });
    expect(token.sessionLapsed()).toBe(false);
  });
});
