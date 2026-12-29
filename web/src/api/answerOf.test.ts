import { describe, expect, it, vi } from "vitest";

import { TreadStepUnknown } from "../capture/captureContext";
import { withoutSignal } from "../test/withoutSignal";
import { answerOf, askAgain, askOnce, saidAtOnce, unreached, unsetSetting } from "./answerOf";
import { ApiError, type ErrorCode } from "./apiError";
import { apiGet } from "./client";
import { TimedOut } from "./deadline";

const refused = (status: number, code: ErrorCode | null = null) => new ApiError(status, "x", code);

describe("answerOf", () => {
  it.each([
    ["a 404", refused(404, "not_found"), "missing"],
    ["a 400", refused(400, "bad_request"), "missing"],
    ["a 403", refused(403, "forbidden"), "refused"],
    ["a sign-in that is over", refused(401, "signed_out"), "signed out"],
    ["a token that the API refused", refused(401, "token_refused"), "not renewed"],
    ["a fresh token that the API refused", refused(503, "auth_unavailable"), "not renewed"],
    ["a renewal that found no answer", refused(503, "not_renewed"), "not renewed"],
    ["a request cut off at its limit", new TimedOut("request"), "no answer"],
    ["a request that never left", new TypeError("Failed to fetch"), "no answer"],
    ["a web page where JSON should be", new SyntaxError("Unexpected token <"), "no answer"],
    ["a gateway's own 502", refused(502), "no answer"],
    ["a 500 of the API's own", refused(500, "internal"), "failed"],
    ["a 429", refused(429), "failed"],
    ["a 422", refused(422, "TY005"), "failed"],
    ["a 401 with another code", refused(401, "unauthorized"), "failed"],
    ["a fault in our own code", new Error("no such axle"), "failed"],
  ])("reads %s", (_, error, answer) => {
    expect(answerOf(error)).toBe(answer);
  });

  it("reads a hotel's sign-in page, sent with a 200, as no answer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("<html>Welcome to our wifi</html>"))),
    );
    const error = await apiGet("/api/vehicles").catch((e: unknown) => e);
    expect(answerOf(error)).toBe("no answer");
  });
});

describe("askAgain", () => {
  it.each([400, 401, 403, 404, 409, 422, 429])("takes a %i as final", (status) => {
    expect(askAgain(0, refused(status))).toBe(false);
  });

  it.each([
    ["sign-in that is unavailable", refused(503, "auth_unavailable")],
    ["a tread step that the keypad does not have", new TreadStepUnknown(0.25)],
  ])("takes %s as final", (_, error) => {
    expect(askAgain(0, error)).toBe(false);
  });

  it.each([
    ["a 500", refused(500, "internal")],
    ["a 503", refused(503)],
    ["a sign-in that was not renewed", refused(503, "not_renewed")],
    ["a request that never left", new TypeError("Failed to fetch")],
    ["a request cut off at its limit", new TimedOut("request")],
  ])("asks three times more after %s", (_, error) => {
    expect([0, 1, 2, 3].map((failures) => askAgain(failures, error))).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });

  it("asks once more after a refused token, which the app renews by itself", () => {
    expect(askAgain(0, refused(401, "token_refused"))).toBe(true);
    expect(askAgain(1, refused(401, "token_refused"))).toBe(false);
  });
});

describe("askOnce", () => {
  it("asks a slow read again only after a refused token, and once", () => {
    expect(askOnce(0, refused(401, "token_refused"))).toBe(true);
    expect(askOnce(1, refused(401, "token_refused"))).toBe(false);
    expect(askOnce(0, refused(500, "internal"))).toBe(false);
    expect(askOnce(0, new TypeError("Failed to fetch"))).toBe(false);
  });

  it("asks a slow read again after a request that never left for want of signal", async () => {
    await withoutSignal(() => {
      expect(askOnce(0, new TypeError("Failed to fetch"))).toBe(true);
      expect(askOnce(1, new TypeError("Failed to fetch"))).toBe(false);
      expect(askOnce(0, refused(500, "internal"))).toBe(false);
      return Promise.resolve();
    });
  });
});

describe("saidAtOnce", () => {
  it("names the failures that are said before the later tries end", () => {
    expect(saidAtOnce(new TimedOut("request"))).toBe(true);
    expect(saidAtOnce(refused(503, "not_renewed"))).toBe(true);
    expect(saidAtOnce(refused(401, "token_refused"))).toBe(false);
    expect(saidAtOnce(new TypeError("Failed to fetch"))).toBe(false);
    expect(saidAtOnce(refused(500, "internal"))).toBe(false);
    expect(saidAtOnce(null)).toBe(false);
  });

  it("names every failure without signal, because no later try comes by itself", async () => {
    await withoutSignal(() => {
      expect(saidAtOnce(new TypeError("Failed to fetch"))).toBe(true);
      expect(saidAtOnce(refused(500, "internal"))).toBe(true);
      expect(saidAtOnce(null)).toBe(false);
      return Promise.resolve();
    });
  });
});

describe("unreached", () => {
  it.each([
    ["a request that never left", new TypeError("Failed to fetch"), true],
    ["a request cut off at its limit", new TimedOut("request"), true],
    ["a renewal that found no answer", refused(503, "not_renewed"), true],
    ["a gateway's own 502", refused(502), false],
    ["a 500 of the API's own", refused(500, "internal"), false],
    ["a web page where JSON should be", new SyntaxError("Unexpected token <"), false],
    ["nothing", null, false],
  ])("%s", (_, error, never) => {
    expect(unreached(error)).toBe(never);
  });
});

describe("unsetSetting", () => {
  it.each([
    ["the tenant has no removal threshold", "The tenant has no removal threshold."],
    ["No currency is set.", "No currency is set."],
  ])("makes a sentence of the server's words: %s", (said, sentence) => {
    expect(unsetSetting(new ApiError(422, said, "TY005"))).toBe(sentence);
  });

  it("speaks for no other code", () => {
    expect(unsetSetting(new ApiError(422, "no such tyre", "TY012"))).toBeNull();
    expect(unsetSetting(new Error("no currency"))).toBeNull();
    expect(unsetSetting(null)).toBeNull();
  });
});
