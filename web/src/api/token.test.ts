import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { REQUEST_TIMEOUT_SECONDS } from "./deadline";
import {
  SUBJECT_KEY,
  TENANT_KEY,
  authConfigured,
  bearerMode,
  brandingTenant,
  clearOtherDriverMark,
  forgetAccount,
  lastKnownToStartOnMy,
  markOtherDriver,
  otherDriverMarked,
  rememberAccount,
  rememberSubject,
} from "./token";
import { bearerSession } from "../test/bearerSession";
import { LIBRARY_USER_KEY, plantSession } from "../test/librarySession";

vi.mock("../auth/oidc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../auth/oidc")>()),
  renew: vi.fn(),
  discardUserIfHolding: vi.fn(() => Promise.resolve()),
}));

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the branding tenant", () => {
  it("is what rememberAccount wrote, until forgetAccount removes it", () => {
    rememberSubject("oid-a");
    expect(brandingTenant()).toBeNull();
    rememberAccount({ tenantId: "t-1", startsOnMy: true }, "oid-a");
    expect(brandingTenant()).toBe("t-1");
    expect(window.localStorage.getItem(TENANT_KEY)).toBe("t-1");
    forgetAccount();
    expect(brandingTenant()).toBeNull();
  });

  it("writes nothing when no driver is signed in", () => {
    rememberAccount({ tenantId: "t-1", startsOnMy: true }, "oid-a");
    rememberAccount({ tenantId: "t-1", startsOnMy: true }, null);
    expect(window.localStorage.getItem(TENANT_KEY)).toBeNull();
  });

  it("writes nothing for a call sent under another driver than the last-known one", () => {
    rememberSubject("oid-b");
    rememberAccount({ tenantId: "t-1", startsOnMy: true }, "oid-a");
    expect(window.localStorage.getItem(TENANT_KEY)).toBeNull();
  });

  it("does not throw when the store is full", () => {
    rememberSubject("oid-a");
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    try {
      expect(() => rememberAccount({ tenantId: "t-2", startsOnMy: true }, "oid-a")).not.toThrow();
    } finally {
      full.mockRestore();
    }
  });

  it("writes nothing, and does not throw, when storage refuses access", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    const set = vi.spyOn(Storage.prototype, "setItem");
    expect(() => rememberAccount({ tenantId: "t-1", startsOnMy: true }, "oid-a")).not.toThrow();
    expect(set).not.toHaveBeenCalled();
  });

  it("reads storage that refuses access as no tenant", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    expect(brandingTenant()).toBeNull();
  });
});

describe("whether the last person starts on my inspections", () => {
  const driver = { tenantId: "t-1", startsOnMy: true };

  it("is what the account last said, until it is forgotten", () => {
    rememberSubject("oid-a");
    expect(lastKnownToStartOnMy()).toBe(false);
    rememberAccount(driver, "oid-a");
    expect(lastKnownToStartOnMy()).toBe(true);
    rememberAccount({ ...driver, startsOnMy: false }, "oid-a");
    expect(lastKnownToStartOnMy()).toBe(false);
    rememberAccount(driver, "oid-a");
    forgetAccount();
    expect(lastKnownToStartOnMy()).toBe(false);
  });

  it("is not taken from a call sent under another person, or under nobody", () => {
    rememberSubject("oid-b");
    rememberAccount(driver, "oid-a");
    rememberAccount(driver, null);
    expect(lastKnownToStartOnMy()).toBe(false);
  });

  it("no longer holds for a new manager when the store is full", () => {
    rememberSubject("oid-a");
    rememberAccount(driver, "oid-a");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    rememberAccount({ ...driver, startsOnMy: false }, "oid-a");
    expect(lastKnownToStartOnMy()).toBe(false);
  });

  it("is not known when storage refuses access", () => {
    rememberSubject("oid-a");
    rememberAccount(driver, "oid-a");
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    expect(lastKnownToStartOnMy()).toBe(false);
  });
});

describe("clearSession", () => {
  it("clears the subject, the tenant and the first page, and no longer counts the old token as fresh", async () => {
    bearerSession();
    const { token } = await fresh();
    token.rememberSubject("oid-a");
    token.rememberAccount({ tenantId: "t-1", startsOnMy: true }, "oid-a");
    token.recordObtained("at-1");

    token.clearSession();

    expect(window.localStorage.getItem(SUBJECT_KEY)).toBeNull();
    expect(window.localStorage.getItem(TENANT_KEY)).toBeNull();
    expect(token.lastKnownToStartOnMy()).toBe(false);
    token.recordRefusal("at-1");
    expect(token.freshTokenWasRefused()).toBe(false);
  });

  it("does not let the page call again once a fresh token was refused", async () => {
    bearerSession();
    const { token } = await fresh();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    token.recordObtained("at-1");
    expect(token.recordRefusal("at-1")).toBe(true);

    token.clearSession();

    expect(token.freshTokenWasRefused()).toBe(true);
    await expect(token.credential()).rejects.toMatchObject({ code: "auth_unavailable" });
  });
});

describe("the other-driver mark", () => {
  it("reads as set until it is cleared", () => {
    expect(otherDriverMarked()).toBe(false);
    markOtherDriver();
    expect(otherDriverMarked()).toBe(true);
    clearOtherDriverMark();
    expect(otherDriverMarked()).toBe(false);
  });

  it("reads as not set, and nothing throws, when storage refuses access", () => {
    markOtherDriver();
    for (const method of ["getItem", "setItem", "removeItem"] as const) {
      vi.spyOn(Storage.prototype, method).mockImplementation(() => {
        throw new DOMException("blocked", "SecurityError");
      });
    }
    expect(markOtherDriver).not.toThrow();
    expect(clearOtherDriverMark).not.toThrow();
    expect(otherDriverMarked()).toBe(false);
    vi.restoreAllMocks();
    clearOtherDriverMark();
  });
});

describe("the DEV bearer flag", () => {
  it("is off by default under vitest and on when the flag says bearer", () => {
    expect(bearerMode()).toBe(false);
    window.localStorage.setItem("tyre.dev.auth", "bearer");
    expect(bearerMode()).toBe(true);
  });
});

describe("authConfigured", () => {
  it("is false until all three VITE_AUTH_* values are set", () => {
    expect(authConfigured()).toBe(false);
    vi.stubEnv("VITE_AUTH_AUTHORITY", "https://idp.test/");
    vi.stubEnv("VITE_AUTH_CLIENT_ID", "pwa");
    expect(authConfigured()).toBe(false);
    vi.stubEnv("VITE_AUTH_API_SCOPE", "api://tyre-api/access_as_user");
    expect(authConfigured()).toBe(true);
  });
});

async function fresh() {
  vi.resetModules();
  const token = await import("./token");
  const oidc = await import("../auth/oidc");
  const { ApiError } = await import("./apiError");
  return { token, oidc, ApiError };
}

const RENEWED = { accessToken: "at-2", expiresAt: Date.now() + 3_600_000, subject: "oid-a" };

function afterTheRead(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("credential", () => {
  beforeEach(() => {
    bearerSession();
    rememberSubject("oid-a");
  });

  it("hands back a live stored token without renewing", async () => {
    const { token, oidc } = await fresh();
    plantSession({ accessToken: "at-1", oid: "oid-a" });
    await expect(token.credential()).resolves.toEqual({ accessToken: "at-1", subject: "oid-a" });
    expect(oidc.renew).not.toHaveBeenCalled();
  });

  it("answers 401 signed_out without renewing when no driver has signed in", async () => {
    window.localStorage.removeItem(SUBJECT_KEY);
    plantSession({ accessToken: "at-1", oid: "oid-a" });
    const { token, oidc, ApiError } = await fresh();

    const error = await token.credential().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as InstanceType<typeof ApiError>).status).toBe(401);
    expect((error as InstanceType<typeof ApiError>).code).toBe("signed_out");
    expect(oidc.renew).not.toHaveBeenCalled();
  });

  it("renews a token that is about to expire", async () => {
    const { token, oidc } = await fresh();
    plantSession({ accessToken: "at-1", oid: "oid-a", expiresInSeconds: 30 });
    vi.mocked(oidc.renew).mockResolvedValue(RENEWED);

    await expect(token.credential()).resolves.toEqual({ accessToken: "at-2", subject: "oid-a" });
    expect(oidc.discardUserIfHolding).not.toHaveBeenCalled();
  });

  it("shares one renewal between three concurrent callers", async () => {
    const { token, oidc } = await fresh();
    vi.mocked(oidc.renew).mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(RENEWED), 10)),
    );

    const got = await Promise.all([token.credential(), token.credential(), token.credential()]);
    expect(got.map((c) => c.accessToken)).toEqual(["at-2", "at-2", "at-2"]);
    expect(oidc.renew).toHaveBeenCalledTimes(1);
  });

  it("answers 401 signed_out on a renewal that finds no session, and keeps the last-known subject", async () => {
    const { token, oidc, ApiError } = await fresh();
    plantSession({ accessToken: "at-1", oid: "oid-a", expiresInSeconds: -60 });
    token.rememberSubject("oid-a");
    vi.mocked(oidc.renew).mockResolvedValue(null);
    const lapsed = vi.fn();
    token.onLapse(lapsed);

    const error = await token.credential().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as InstanceType<typeof ApiError>).status).toBe(401);
    expect((error as InstanceType<typeof ApiError>).code).toBe("signed_out");
    expect(token.lastKnownSubject()).toBe("oid-a");
    expect(token.sessionLapsed()).toBe(true);
    expect(lapsed).toHaveBeenCalledTimes(1);
  });

  it("drops a renewal that returns another subject, and keeps the last-known one", async () => {
    const { token, oidc, ApiError } = await fresh();
    plantSession({ accessToken: "at-1", oid: "oid-a", expiresInSeconds: -60 });
    vi.mocked(oidc.renew).mockResolvedValue({ ...RENEWED, subject: "oid-b" });

    const error = await token.credential().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as InstanceType<typeof ApiError>).status).toBe(401);
    expect((error as InstanceType<typeof ApiError>).code).toBe("signed_out");
    expect(oidc.discardUserIfHolding).toHaveBeenCalledTimes(1);
    expect(oidc.discardUserIfHolding).toHaveBeenCalledWith("at-2");
    expect(token.lastKnownSubject()).toBe("oid-a");
  });

  it("drops a renewal that settles after the last-known subject was cleared", async () => {
    const { token, oidc } = await fresh();
    plantSession({ accessToken: "at-1", oid: "oid-a", expiresInSeconds: -60 });
    vi.mocked(oidc.renew).mockImplementation(() => {
      window.localStorage.removeItem(SUBJECT_KEY);
      return Promise.resolve(RENEWED);
    });

    await expect(token.credential()).rejects.toMatchObject({ status: 401, code: "signed_out" });
    expect(oidc.discardUserIfHolding).toHaveBeenCalledTimes(1);
    expect(oidc.discardUserIfHolding).toHaveBeenCalledWith("at-2");
    expect(token.lastKnownSubject()).toBeNull();
  });

  it("refuses the renewal even when the stored user cannot be discarded", async () => {
    const { token, oidc } = await fresh();
    plantSession({ accessToken: "at-1", oid: "oid-a", expiresInSeconds: -60 });
    vi.mocked(oidc.renew).mockImplementation(() => {
      plantSession({ accessToken: "at-2", oid: "oid-b" });
      return Promise.resolve({ ...RENEWED, subject: "oid-b" });
    });
    const real = await vi.importActual<typeof import("../auth/oidc")>("../auth/oidc");
    vi.mocked(oidc.discardUserIfHolding).mockImplementationOnce(real.discardUserIfHolding);
    const remove = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });

    await expect(token.credential()).rejects.toMatchObject({ status: 401, code: "signed_out" });
    expect(remove).toHaveBeenCalledWith(LIBRARY_USER_KEY);
    expect(token.lastKnownSubject()).toBe("oid-a");
  });

  it("ends the lapse, and says so, once a usable token is back", async () => {
    const { token, oidc } = await fresh();
    vi.mocked(oidc.renew).mockResolvedValue(null);
    const changed = vi.fn();
    token.onLapse(changed);
    await expect(token.credential()).rejects.toMatchObject({ status: 401 });
    expect(token.sessionLapsed()).toBe(true);

    plantSession({ accessToken: "at-1", oid: "oid-a" });
    await expect(token.credential()).resolves.toEqual({ accessToken: "at-1", subject: "oid-a" });
    expect(token.sessionLapsed()).toBe(false);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("lets a network failure from the renewal through as itself", async () => {
    const { token, oidc, ApiError } = await fresh();
    vi.mocked(oidc.renew).mockRejectedValue(new TypeError("Failed to fetch"));

    const error = await token.credential().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TypeError);
    expect(error).not.toBeInstanceOf(ApiError);
    expect(token.sessionLapsed()).toBe(false);
  });

  it("lets a transient refusal through as a plain error, not as signed out", async () => {
    const { token, oidc, ApiError } = await fresh();
    vi.mocked(oidc.renew).mockRejectedValue(
      Object.assign(new Error("try later"), { error: "temporarily_unavailable" }),
    );

    const error = await token.credential().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ApiError);
    expect(token.sessionLapsed()).toBe(false);
  });

  it("answers as offline once the bound passes, and the next call starts a new renewal", async () => {
    const { token, oidc, ApiError } = await fresh();
    vi.mocked(oidc.renew)
      .mockReturnValueOnce(new Promise<never>(() => undefined))
      .mockResolvedValueOnce(RENEWED);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const first = token.credential().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_SECONDS * 1000);
    const error = await first;
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ApiError);
    expect(token.sessionLapsed()).toBe(false);

    await expect(token.credential()).resolves.toEqual({ accessToken: "at-2", subject: "oid-a" });
    expect(oidc.renew).toHaveBeenCalledTimes(2);
  });

  it("renews again after a failed renewal settles", async () => {
    const { token, oidc } = await fresh();
    vi.mocked(oidc.renew)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(RENEWED);

    await expect(token.credential()).rejects.toBeInstanceOf(TypeError);
    await expect(token.credential()).resolves.toEqual({ accessToken: "at-2", subject: "oid-a" });
    expect(oidc.renew).toHaveBeenCalledTimes(2);
  });

  it("renews, and so signs out, when another tab's sign-out removed the stored user", async () => {
    const { token, oidc } = await fresh();
    plantSession({ accessToken: "at-1", oid: "oid-a" });
    vi.mocked(oidc.renew).mockResolvedValue(null);
    await expect(token.credential()).resolves.toMatchObject({ accessToken: "at-1" });

    window.localStorage.removeItem(LIBRARY_USER_KEY);
    await expect(token.credential()).rejects.toMatchObject({ status: 401, code: "signed_out" });
    expect(oidc.renew).toHaveBeenCalledTimes(1);
  });

  it("loads, and answers signed out, when storage refuses every access", async () => {
    for (const method of ["getItem", "setItem", "removeItem"] as const) {
      vi.spyOn(Storage.prototype, method).mockImplementation(() => {
        throw new DOMException("blocked", "SecurityError");
      });
    }
    const { token, oidc } = await fresh();

    await expect(token.credential()).rejects.toMatchObject({ status: 401, code: "signed_out" });
    expect(oidc.renew).not.toHaveBeenCalled();
  });

  it("answers 503 auth_unavailable, without renewing, when the build carries no VITE_AUTH_* values", async () => {
    vi.unstubAllEnvs();
    const { token, oidc, ApiError } = await fresh();

    const error = await token.credential().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as InstanceType<typeof ApiError>).code).toBe("auth_unavailable");
    expect(oidc.renew).not.toHaveBeenCalled();
  });
});

describe("recordRefusal", () => {
  beforeEach(() => {
    bearerSession();
    rememberSubject("oid-a");
  });

  it("latches on a 401 for a token this page renewed seconds ago, and then refuses every call with 503", async () => {
    const { token, oidc } = await fresh();
    vi.mocked(oidc.renew).mockResolvedValue(RENEWED);
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(token.credential()).resolves.toMatchObject({ accessToken: "at-2" });

    expect(token.recordRefusal("at-2")).toBe(true);
    await expect(token.credential()).rejects.toMatchObject({
      status: 503,
      code: "auth_unavailable",
    });
    expect(token.recordRefusal("at-2")).toBe(true);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(oidc.renew).toHaveBeenCalledTimes(1);
  });

  it("keeps answering true once latched, even for another token", async () => {
    const { token } = await fresh();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    token.recordObtained("at-1");

    expect(token.recordRefusal("at-1")).toBe(true);
    expect(token.recordRefusal("at-9")).toBe(true);
  });

  it("does not latch on a token whose obtained time is ahead of the clock", async () => {
    const { token } = await fresh();
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = Date.now();
    token.recordObtained("at-1");
    vi.setSystemTime(now - 2 * 3_600_000);

    expect(token.recordRefusal("at-1")).toBe(false);
    expect(token.freshTokenWasRefused()).toBe(false);
  });

  it("does not latch on a token obtained more than 60 seconds earlier, and renews it on the next call", async () => {
    const { token, oidc } = await fresh();
    vi.mocked(oidc.renew)
      .mockResolvedValueOnce(RENEWED)
      .mockResolvedValueOnce({ ...RENEWED, accessToken: "at-3" });
    await expect(token.credential()).resolves.toMatchObject({ accessToken: "at-2" });
    plantSession({ accessToken: "at-2", oid: "oid-a" });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 61_000);

    expect(token.recordRefusal("at-2")).toBe(false);
    await expect(token.credential()).resolves.toMatchObject({ accessToken: "at-3" });
    expect(oidc.renew).toHaveBeenCalledTimes(2);
  });

  it("renews after a 401 on an unexpired token that is not fresh, and the library keeps its user", async () => {
    const { token, oidc } = await fresh();
    plantSession({ accessToken: "at-1", oid: "oid-a" });
    vi.mocked(oidc.renew).mockResolvedValue(RENEWED);

    expect(token.recordRefusal("at-1")).toBe(false);
    await expect(token.credential()).resolves.toEqual({ accessToken: "at-2", subject: "oid-a" });
    expect(oidc.renew).toHaveBeenCalledTimes(1);
    expect(oidc.discardUserIfHolding).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(LIBRARY_USER_KEY)).not.toBeNull();
  });

  it("leaves a since-renewed token alone on a slow 401 for an older one", async () => {
    const { token, oidc } = await fresh();
    plantSession({ accessToken: "at-2", oid: "oid-a" });

    expect(token.recordRefusal("at-1")).toBe(false);
    await expect(token.credential()).resolves.toEqual({ accessToken: "at-2", subject: "oid-a" });
    expect(oidc.renew).not.toHaveBeenCalled();
  });

  it("starts the store's one renewal at once on a 401 for the stored user's token", async () => {
    const { token, oidc } = await fresh();
    plantSession({ accessToken: "at-1", oid: "oid-a" });
    vi.mocked(oidc.renew).mockImplementation(() => {
      plantSession({ accessToken: "at-2", oid: "oid-a" });
      return Promise.resolve(RENEWED);
    });

    expect(token.recordRefusal("at-1")).toBe(false);

    await vi.waitFor(() => expect(oidc.renew).toHaveBeenCalledTimes(1));
    await expect(token.credential()).resolves.toEqual({ accessToken: "at-2", subject: "oid-a" });
    expect(oidc.renew).toHaveBeenCalledTimes(1);
    expect(oidc.discardUserIfHolding).not.toHaveBeenCalled();
  });

  it.each([
    [
      "the stored user holds a since-renewed token",
      () => plantSession({ accessToken: "at-2", oid: "oid-a" }),
    ],
    [
      "no driver has signed in",
      () => {
        window.localStorage.removeItem(SUBJECT_KEY);
        plantSession({ accessToken: "at-1", oid: "oid-a" });
      },
    ],
    [
      "the stored user is another driver's",
      () => plantSession({ accessToken: "at-1", oid: "oid-b" }),
    ],
    ["nothing is stored", () => undefined],
  ])("starts no renewal on a 401 when %s", async (_, state) => {
    const { token, oidc } = await fresh();
    state();
    vi.mocked(oidc.renew).mockResolvedValue(RENEWED);

    expect(token.recordRefusal("at-1")).toBe(false);

    await afterTheRead();
    expect(oidc.renew).not.toHaveBeenCalled();
  });

  it("starts no renewal on a 401 once a sign-out has cleared the session", async () => {
    const { token, oidc } = await fresh();
    plantSession({ accessToken: "at-1", oid: "oid-a" });
    vi.mocked(oidc.renew).mockResolvedValue(RENEWED);

    expect(token.recordRefusal("at-1")).toBe(false);
    token.clearSession();

    await afterTheRead();
    expect(oidc.renew).not.toHaveBeenCalled();
  });

  it("lets a renewal it starts fail without a caller seeing it, and the next call renews again", async () => {
    const { token, oidc } = await fresh();
    plantSession({ accessToken: "at-1", oid: "oid-a" });
    vi.mocked(oidc.renew)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(RENEWED);
    const lapsed = vi.fn();
    token.onLapse(lapsed);

    expect(token.recordRefusal("at-1")).toBe(false);
    await vi.waitFor(() => expect(oidc.renew).toHaveBeenCalledTimes(1));
    await afterTheRead();

    expect(token.sessionLapsed()).toBe(false);
    await expect(token.credential()).resolves.toEqual({ accessToken: "at-2", subject: "oid-a" });
    expect(oidc.renew).toHaveBeenCalledTimes(2);
    expect(lapsed).not.toHaveBeenCalled();
  });

  it("makes a renewal it starts the store's one renewal, abandoned at its bound", async () => {
    const { token, oidc, ApiError } = await fresh();
    plantSession({ accessToken: "at-1", oid: "oid-a" });
    vi.mocked(oidc.renew)
      .mockReturnValueOnce(new Promise<never>(() => undefined))
      .mockResolvedValueOnce(RENEWED);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    expect(token.recordRefusal("at-1")).toBe(false);
    const joined = token.credential().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_SECONDS * 1000);
    const error = await joined;
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ApiError);
    expect(oidc.renew).toHaveBeenCalledTimes(1);

    await expect(token.credential()).resolves.toEqual({ accessToken: "at-2", subject: "oid-a" });
    expect(oidc.renew).toHaveBeenCalledTimes(2);
  });

  it("leaves the lapse to the next call when a renewal it starts finds no session", async () => {
    const { token, oidc } = await fresh();
    plantSession({ accessToken: "at-1", oid: "oid-a" });
    vi.mocked(oidc.renew).mockResolvedValue(null);
    const lapsed = vi.fn();
    token.onLapse(lapsed);

    expect(token.recordRefusal("at-1")).toBe(false);
    await vi.waitFor(() => expect(oidc.renew).toHaveBeenCalledTimes(1));
    await afterTheRead();

    expect(token.sessionLapsed()).toBe(false);
    expect(lapsed).not.toHaveBeenCalled();
  });

  it("renews a refused token once, even when the provider issues the same string again", async () => {
    const { token, oidc } = await fresh();
    plantSession({ accessToken: "at-1", oid: "oid-a" });
    vi.mocked(oidc.renew).mockResolvedValue({ ...RENEWED, accessToken: "at-1" });

    expect(token.recordRefusal("at-1")).toBe(false);
    await expect(token.credential()).resolves.toMatchObject({ accessToken: "at-1" });
    await expect(token.credential()).resolves.toMatchObject({ accessToken: "at-1" });
    expect(oidc.renew).toHaveBeenCalledTimes(1);
  });
});

describe("sender and stampSubject under the DEV header path", () => {
  it("stand the dev actor in and never renew", async () => {
    const { token, oidc } = await fresh();
    window.localStorage.setItem("tyre.dev.user-id", "dev-actor");

    await expect(token.sender()).resolves.toEqual({ accessToken: null, subject: "dev-actor" });
    expect(token.stampSubject()).toBe("dev-actor");
    expect(oidc.renew).not.toHaveBeenCalled();
  });

  it("stamp from the last-known subject on the bearer path", async () => {
    bearerSession();
    const { token } = await fresh();
    token.rememberSubject("oid-a");
    expect(token.stampSubject()).toBe("oid-a");
  });
});
