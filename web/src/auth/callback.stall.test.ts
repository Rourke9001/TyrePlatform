import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { BOUND_MS, after, afterTheBound } from "../test/afterTheBound";
import { bearerSession } from "../test/bearerSession";

vi.mock("./oidc", () => ({
  completeSignIn: vi.fn(),
  signOut: vi.fn(),
  renew: vi.fn(),
  signIn: vi.fn(),
  discardUserIfHolding: vi.fn(() => Promise.resolve()),
}));

vi.mock("../capture/outbox", () => ({
  heldDriverSubjectsOrNone: vi.fn(() => Promise.resolve([])),
  flushOutbox: vi.fn(() => Promise.resolve()),
}));

const SIGNED_IN = {
  accessToken: "at-a",
  expiresAt: Date.now() + 3_600_000,
  subject: "oid-a",
  returnTo: "/capture/v1",
};

async function fresh() {
  vi.resetModules();
  const callback = await import("./callback");
  const oidc = await import("./oidc");
  const token = await import("../api/token");
  const { boot } = await import("../shell/boot");
  return { callback, oidc, token, boot };
}

beforeEach(() => {
  window.sessionStorage.clear();
  bearerSession();
  window.history.replaceState(null, "", "/?code=c1&state=s1");
  vi.stubGlobal("fetch", vi.fn());
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("renders the app, signed out, once the bound passes on a code exchange that never finishes", async () => {
  const { callback, oidc, token, boot } = await fresh();
  vi.mocked(oidc.completeSignIn).mockReturnValue(new Promise(() => undefined));
  const render = vi.fn();

  const booted = boot({
    loadConfig: () => Promise.resolve(),
    completeRedirect: callback.completeRedirect,
    render,
    renderFailure: vi.fn(),
    onOnline: () => () => undefined,
  });

  expect(await afterTheBound(booted)).toBeUndefined();
  expect(render).toHaveBeenCalledTimes(1);
  expect(callback.signInDidNotFinish()).toBe(true);
  expect(window.location.search).toBe("");
  expect(token.lastKnownSubject()).toBeNull();
});

it("discards a code exchange that finishes after the bound, and records nothing", async () => {
  const { callback, oidc, token } = await fresh();
  vi.mocked(oidc.completeSignIn).mockReturnValue(
    new Promise((resolve) => setTimeout(() => resolve(SIGNED_IN), BOUND_MS + 1000)),
  );

  const outcome = callback.completeRedirect();
  expect(await afterTheBound(outcome)).toBe("failed");
  await vi.advanceTimersByTimeAsync(1000);

  expect(oidc.discardUserIfHolding).toHaveBeenCalledTimes(1);
  expect(oidc.discardUserIfHolding).toHaveBeenCalledWith("at-a");

  expect(token.lastKnownSubject()).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it("does not discard anything when the exchange fails outright", async () => {
  const { callback, oidc } = await fresh();
  vi.mocked(oidc.completeSignIn).mockRejectedValue(new Error("access_denied"));

  expect(await after(BOUND_MS + 1000, callback.completeRedirect())).toBe("failed");

  expect(oidc.discardUserIfHolding).not.toHaveBeenCalled();
});
