import { describe, expect, it } from "vitest";

import { apiGet, apiPatch, apiPost } from "../api/client";
import { dropped, fakeServer, held, noContent, ok, refuse, takeUnplanned } from "./fakeServer";

const failure = (sent: Promise<unknown>) =>
  sent.then(
    () => null,
    (error: unknown) => error,
  );

describe("the fake server", () => {
  it("answers a planned line and keeps what each request sent, in order", async () => {
    const server = fakeServer({ "GET /api/a": ok({ a: 1 }), "POST /api/b": noContent });

    expect(await apiGet("/api/a")).toEqual({ a: 1 });
    await apiPost("/api/b", { n: 1 });
    await apiPost("/api/b", { n: 2 });

    expect(server.sent("GET /api/a")).toEqual([undefined]);
    expect(server.sent("POST /api/b")).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it.each([
    ["another address", () => apiGet("/api/a/1"), "GET /api/a/1"],
    ["the same address with a query", () => apiGet("/api/a?x=1"), "GET /api/a?x=1"],
    ["the same address by another method", () => apiPatch("/api/a", {}), "PATCH /api/a"],
  ])("refuses %s, which nobody planned, and not as a dropped line", async (_, send, line) => {
    fakeServer({ "GET /api/a": ok(null) });

    const error = await failure(send());

    expect(takeUnplanned()).toEqual([line]);
    expect(error).not.toBeInstanceOf(TypeError);
    expect(error).toHaveProperty("message", `the test planned no answer for ${line}`);
  });

  it.fails("fails a test that swallows a request nobody planned", async () => {
    fakeServer({});
    await failure(apiGet("/api/a"));
  });

  it.fails("fails a test that never planned a server", async () => {
    await failure(apiGet("/api/a"));
  });

  it("will not say what was sent to a line nobody planned", () => {
    const server = fakeServer({ "POST /api/trips": noContent });
    expect(() => server.sent("POST /api/tirps")).toThrow("POST /api/tirps");
  });

  it("gives a list of answers in turn and repeats the last", async () => {
    fakeServer({ "GET /api/a": [ok(1), ok(2)] });
    expect([await apiGet("/api/a"), await apiGet("/api/a"), await apiGet("/api/a")]).toEqual([
      1, 2, 2,
    ]);
  });

  it("answers differently from now on, and keeps what was sent before", async () => {
    const server = fakeServer({ "POST /api/a": refuse(422, "TY012", "no such tyre") });
    expect(await failure(apiPost("/api/a", { n: 1 }))).toMatchObject({
      status: 422,
      code: "TY012",
      message: "no such tyre",
    });

    server.now("POST /api/a", noContent);
    await apiPost("/api/a", { n: 2 });
    expect(server.sent("POST /api/a")).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it("drops a line the way a browser does", async () => {
    fakeServer({ "GET /api/a": dropped });
    expect(await failure(apiGet("/api/a"))).toBeInstanceOf(TypeError);
  });

  it("holds an answer until the test gives it", async () => {
    const reply = held();
    const server = fakeServer({ "GET /api/a": reply.answer });
    let got: unknown = "nothing yet";
    const asked = apiGet("/api/a").then((body) => (got = body));

    await expect.poll(() => server.sent("GET /api/a")).toHaveLength(1);
    expect(got).toBe("nothing yet");
    reply.settle(ok("late"));
    await asked;
    expect(got).toBe("late");
  });
});
