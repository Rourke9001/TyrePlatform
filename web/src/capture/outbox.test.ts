import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../api/client";
import { clearDevActorId, setDevActorId } from "../api/devTenant";
import { RuntimeConfigError } from "../api/runtimeConfig";
import { SUBJECT_KEY, sender } from "../api/token";
import { bearerSession } from "../test/bearerSession";
import { savePosition } from "../test/draftStore";
import { heldPhoto } from "../test/fixtures";
import { plantSession } from "../test/librarySession";
import { clearDraft, db, InspectionEnded, loadDraft, startDraft, type Draft } from "./draft";
import {
  attemptSend,
  classify,
  discardEntry,
  flushOutbox,
  heldCount,
  heldStamps,
  isStale,
  listOutbox,
  queueDraft,
  submitDraft,
  readHeldDraft,
  readHeldWork,
  startOutboxHeartbeat,
} from "./outbox";
import { backoffMs, mayCarry } from "./sendRules";

const DRIVER = "oid-driver-1";

const meta = { granularityMm: 1.0, deviceId: "device-1", appVersion: "0.0.0", totalPositions: 1 };

beforeEach(async () => {
  await db.open();
  await clearDraft();
  await db.table("outbox").clear();
  await db.table("photos").clear();
  setDevActorId(DRIVER);
});

afterEach(() => {
  clearDevActorId();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function queueOne(opts: { fleetNumber?: string | null } = {}) {
  await startDraft({
    driverSubject: DRIVER,
    vehicleId: "v1",
    taskId: null,
    startedAt: "2026-08-25T06:12:00Z",
    fleetNumber: opts.fleetNumber ?? null,
  });
  await savePosition({
    positionId: "p1",
    vehicleId: "v1",
    tyreId: null,
    treads: [13, 13, 14],
    pressureKpa: 800,
    pressureTemperature: "COLD",
    damageFlag: false,
    damageType: null,
    tyreDiffers: false,
    note: null,
    seconds: 6,
    warnings: [],
  });
  return queueDraft({ ...meta, submittedAt: "2026-08-25T06:14:40Z" });
}

describe("classify", () => {
  it("treats the duplicate-window refusal as permanent", () => {
    expect(classify(new ApiError(409, "x"))).toBe("permanent");
  });

  it("treats an unprocessable payload as permanent", () => {
    expect(classify(new ApiError(422, "x"))).toBe("permanent");
  });

  it("treats a refused actor as permanent", () => {
    expect(classify(new ApiError(403, "x"))).toBe("permanent");
  });

  it("treats a malformed body as permanent", () => {
    expect(classify(new ApiError(400, "x"))).toBe("permanent");
  });

  it("treats a server fault, a rate limit and a dead network as retryable", () => {
    expect(classify(new ApiError(500, "x"))).toBe("retryable");
    expect(classify(new ApiError(429, "x"))).toBe("retryable");
    expect(classify(new TypeError("Failed to fetch"))).toBe("retryable");
  });

  it("treats an expired session as retryable", () => {
    expect(classify(new ApiError(401, "unauthorized"))).toBe("retryable");
  });

  it("treats an unread API origin as retryable", () => {
    expect(classify(new RuntimeConfigError("no config"))).toBe("retryable");
  });
});

describe("backoffMs", () => {
  it("grows exponentially", () => {
    expect(backoffMs(0)).toBeLessThan(backoffMs(1));
    expect(backoffMs(1)).toBeLessThan(backoffMs(2));
  });

  it("never exceeds thirty minutes", () => {
    for (const attempt of [5, 10, 50, 1000]) {
      expect(backoffMs(attempt)).toBeLessThanOrEqual(30 * 60 * 1000);
    }
    expect(backoffMs(1000)).toBe(30 * 60 * 1000);
  });

  it("caps at the ninth attempt and not the eighth", () => {
    expect(backoffMs(8)).toBe(1_280_000);
    expect(backoffMs(9)).toBe(1_800_000);
  });
});

describe("the outbox", () => {
  it("moves the draft to the queue atomically", async () => {
    await queueOne();
    expect(await listOutbox()).toHaveLength(1);
    expect(await loadDraft()).toBeUndefined();
  });

  it("carries the draft's fleet number onto the entry, and null when the draft has none", async () => {
    const named = await queueOne({ fleetNumber: "BAC 101" });
    expect(named.fleetNumber).toBe("BAC 101");

    const unnamed = await queueOne();
    expect(unnamed.fleetNumber).toBeNull();
  });

  it("releases the entry on a 201", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 201,
        json: () => Promise.resolve({ inspectionId: "i1" }),
      }),
    );
    const entry = await queueOne();

    await attemptSend(entry.clientUuid);

    expect(await listOutbox()).toHaveLength(0);
  });

  it("releases the entry on a replay", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ inspectionId: "i1" }),
      }),
    );
    const entry = await queueOne();

    await attemptSend(entry.clientUuid);

    expect(await listOutbox()).toHaveLength(0);
  });

  it("keeps the entry and schedules a retry on a server fault", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        json: () => Promise.resolve({}),
        text: () => Promise.resolve(JSON.stringify({})),
      }),
    );
    const entry = await queueOne();

    await attemptSend(entry.clientUuid);

    const [queued] = await listOutbox();
    expect(queued.state).toBe("queued");
    expect(queued.attempts).toBe(1);
    expect(queued.nextAttemptAt).toBeGreaterThan(Date.now());
  });

  it("stops retrying a permanent refusal but keeps the inspection", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 409,
        json: () => Promise.resolve({}),
        text: () => Promise.resolve(JSON.stringify({})),
      }),
    );
    const entry = await queueOne();

    await attemptSend(entry.clientUuid);

    const [failed] = await listOutbox();
    expect(failed.state).toBe("failed");
    expect(failed.lastStatus).toBe(409);
    expect(failed.lastCode).toBeNull();
    expect(failed.payload.readings).toHaveLength(1);
  });

  it("records the refusal code beside the status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 409,
        json: () => Promise.resolve({ code: "TY003", message: "already inspected" }),
        text: () =>
          Promise.resolve(JSON.stringify({ code: "TY003", message: "already inspected" })),
      }),
    );
    const entry = await queueOne();

    await attemptSend(entry.clientUuid);

    const [failed] = await listOutbox();
    expect(failed.state).toBe("failed");
    expect(failed.lastStatus).toBe(409);
    expect(failed.lastCode).toBe("TY003");
  });

  it("does not send an entry before its backoff has elapsed", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: () => Promise.resolve({}),
      text: () => Promise.resolve(JSON.stringify({})),
    });
    vi.stubGlobal("fetch", fetchMock);
    const entry = await queueOne();

    await attemptSend(entry.clientUuid);
    await attemptSend(entry.clientUuid);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries on the heartbeat once the backoff has elapsed", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: () => Promise.resolve({}),
      text: () => Promise.resolve(JSON.stringify({})),
    });
    vi.stubGlobal("fetch", fetchMock);
    const entry = await queueOne();
    await attemptSend(entry.clientUuid);

    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const stop = startOutboxHeartbeat(1000);
    await vi.advanceTimersByTimeAsync(backoffMs(1) + 2000);
    await vi.waitFor(() => {
      if (fetchMock.mock.calls.length <= 1) throw new Error("heartbeat retry has not landed yet");
    });

    expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
    stop();
    vi.useRealTimers();
  });

  it("sends immediately when the driver asks", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: () => Promise.resolve({}),
      text: () => Promise.resolve(JSON.stringify({})),
    });
    vi.stubGlobal("fetch", fetchMock);
    const entry = await queueOne();

    await attemptSend(entry.clientUuid);
    await attemptSend(entry.clientUuid, { force: true });

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("refuses to queue an inspection with nothing completed, and keeps the draft", async () => {
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v-horse",
      taskId: null,
      startedAt: "2026-08-25T06:12:00Z",
      combinationId: null,
    });
    await savePosition({
      positionId: "p1",
      vehicleId: "v-horse",
      tyreId: null,
      treads: [12, null, null],
      pressureKpa: null,
      pressureTemperature: "UNKNOWN",
      damageFlag: false,
      damageType: null,
      tyreDiffers: false,
      note: null,
      seconds: 2,
      warnings: [],
    });
    await expect(queueDraft({ ...meta, submittedAt: "2026-08-25T06:14:40Z" })).rejects.toThrow(
      "No completed positions",
    );
    expect(await loadDraft()).toBeDefined();
    expect(await listOutbox()).toHaveLength(0);
  });

  it("refuses a second submit of the same inspection, and keeps the first", async () => {
    const first = await queueOne();
    const at = { ...meta, submittedAt: "2026-08-25T06:15:00Z" };
    const work = { comment: null, defectReport: null, unsaved: [] };

    await expect(submitDraft({ ...work, clientUuid: first.clientUuid }, at)).rejects.toBeInstanceOf(
      InspectionEnded,
    );
    const { clientUuid } = await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v2",
      taskId: null,
      startedAt: "2026-08-25T06:14:50Z",
    });
    await expect(submitDraft({ ...work, clientUuid: first.clientUuid }, at)).rejects.toBeInstanceOf(
      InspectionEnded,
    );

    expect(await listOutbox()).toEqual([first]);
    expect((await loadDraft())?.clientUuid).toBe(clientUuid);
  });

  it("holds an entry whose refusal arrives without its body", async () => {
    const lost = () => Promise.reject(new TypeError("network error"));
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 403, json: lost, text: lost }),
    );
    const entry = await queueOne();

    await attemptSend(entry.clientUuid);

    const [held] = await listOutbox();
    expect(held.clientUuid).toBe(entry.clientUuid);
    expect(held.state).toBe("queued");
    expect(held.lastStatus).toBeNull();
  });

  it("keeps retrying a future-skew refusal with backoff", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 422,
        json: () => Promise.resolve({ code: "TY021", message: "check the device time" }),
        text: () =>
          Promise.resolve(JSON.stringify({ code: "TY021", message: "check the device time" })),
      }),
    );
    const entry = await queueOne();
    await attemptSend(entry.clientUuid);
    const [still] = await listOutbox();
    expect(still.state).toBe("queued");
    expect(still.lastCode).toBe("TY021");
    expect(still.nextAttemptAt).toBeGreaterThan(Date.now());
  });

  it("drops a failed entry on request and refuses to drop a queued one", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 409,
        json: () => Promise.resolve({}),
        text: () => Promise.resolve(JSON.stringify({})),
      }),
    );
    const failed = await queueOne();
    await attemptSend(failed.clientUuid);
    expect((await listOutbox())[0].state).toBe("failed");

    await discardEntry(failed.clientUuid);
    expect(await listOutbox()).toEqual([]);

    const queued = await queueOne();
    await expect(discardEntry(queued.clientUuid)).rejects.toThrow(/not refused/);
    expect(await listOutbox()).toHaveLength(1);
  });

  it("logs an IndexedDB fault in the outbox and resolves", async () => {
    const entry = await queueOne();
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(db.table("outbox"), "toArray").mockRejectedValueOnce(new Error("blocked"));

    await expect(flushOutbox()).resolves.toBeUndefined();

    expect(logged).toHaveBeenCalledWith("the outbox could not be read or written");
    expect((await listOutbox()).map((e) => e.clientUuid)).toEqual([entry.clientUuid]);
  });

  it("sends the entries after one whose send faults", async () => {
    const api = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
      json: () => Promise.resolve({ inspectionId: "i1" }),
    });
    vi.stubGlobal("fetch", api);
    await queueOne();
    await queueOne();
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(db.table("outbox"), "get").mockRejectedValueOnce(new Error("blocked"));

    await expect(flushOutbox()).resolves.toBeUndefined();

    expect(logged).toHaveBeenCalledWith("the outbox could not be read or written");
    expect(api).toHaveBeenCalledTimes(1);
    expect(await listOutbox()).toHaveLength(1);
  });
});

describe("isStale", () => {
  it("is quiet for a day and warns after two", () => {
    const now = Date.parse("2026-08-25T06:00:00Z");
    expect(isStale({ queuedAt: now - 24 * 3600_000 }, now)).toBe(false);
    expect(isStale({ queuedAt: now - 49 * 3600_000 }, now)).toBe(true);
  });

  it("is not yet stale one millisecond before the threshold", () => {
    const now = Date.now();
    expect(isStale({ queuedAt: now - 172_799_999 }, now)).toBe(false);
  });

  it("is stale at exactly the threshold", () => {
    const now = Date.now();
    expect(isStale({ queuedAt: now - 172_800_000 }, now)).toBe(true);
  });
});

describe("classify, by code (TYRE-376, PD-S1)", () => {
  it("holds a tenant that is not active and a token with no tenant claim", () => {
    expect(classify(new ApiError(403, "x", "tenant_inactive"))).toBe("retryable");
    expect(classify(new ApiError(403, "x", "not_provisioned"))).toBe("retryable");
  });

  it("still fails an unlinked or inactive user", () => {
    expect(classify(new ApiError(403, "x", "forbidden"))).toBe("permanent");
  });
});

describe("the driver stamp (U104)", () => {
  it("stamps the entry with the draft's driver", async () => {
    const entry = await queueOne();
    expect(entry.driverSubject).toBe(DRIVER);
    expect(entry.legacy).toBe(false);
  });

  it("refuses to send an entry stamped for another driver, even when forced", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, status: 201, json: () => Promise.resolve({}) });
    vi.stubGlobal("fetch", fetchMock);
    const entry = await queueOne();
    const before = (await listOutbox())[0];
    setDevActorId("oid-someone-else");

    await attemptSend(entry.clientUuid);
    await attemptSend(entry.clientUuid, { force: true });

    expect(fetchMock).not.toHaveBeenCalled();
    const after = (await listOutbox())[0];
    expect({
      state: after.state,
      attempts: after.attempts,
      nextAttemptAt: after.nextAttemptAt,
    }).toEqual({
      state: before.state,
      attempts: before.attempts,
      nextAttemptAt: before.nextAttemptAt,
    });
  });

  it("sends a legacy row under whoever is signed in, and never a row with neither stamp nor mark", () => {
    expect(mayCarry({ driverSubject: null, legacy: true }, "anyone")).toBe(true);
    expect(mayCarry({ driverSubject: null, legacy: false }, "anyone")).toBe(false);
    expect(mayCarry({ driverSubject: DRIVER, legacy: false }, DRIVER)).toBe(true);
    expect(mayCarry({ driverSubject: DRIVER, legacy: false }, null)).toBe(false);
  });

  it("lists the stamps held, legacy rows aside, and reports the draft apart from every entry", async () => {
    await queueOne();
    await db.table("outbox").put({
      ...(await listOutbox())[0],
      clientUuid: "legacy-1",
      driverSubject: null,
      legacy: true,
      state: "failed",
    });
    await startDraft({
      driverSubject: "oid-other",
      vehicleId: "v9",
      taskId: null,
      startedAt: "2026-09-30T06:00:00Z",
    });

    expect((await heldStamps()).sort()).toEqual([DRIVER, "oid-other"].sort());
    expect(await heldCount()).toEqual({
      draft: {
        vehicleId: "v9",
        taskId: null,
        fleetNumber: null,
        startedAt: "2026-09-30T06:00:00Z",
        driverSubject: "oid-other",
        legacy: false,
        tally: { kind: "count", fleetNumber: null, read: 0 },
      },
      entries: 2,
      photos: 0,
    });
  });

  it("lists a photograph's stamp, and not a legacy photograph's", async () => {
    await db
      .table("photos")
      .bulkPut([
        heldPhoto({ driverSubject: "oid-photo" }),
        heldPhoto({ driverSubject: null, legacy: true }),
      ]);
    expect(await heldStamps()).toEqual(["oid-photo"]);
    expect((await heldCount()).photos).toBe(2);
  });

  it("does not reach the API when the token store refuses a credential", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const entry = await queueOne();
    window.localStorage.setItem("tyre.dev.auth", "bearer");
    try {
      await attemptSend(entry.clientUuid);
    } finally {
      window.localStorage.removeItem("tyre.dev.auth");
    }

    expect(fetchMock).not.toHaveBeenCalled();
    const after = (await listOutbox())[0];
    expect(after.state).toBe("queued");
    expect(after.lastCode).toBe("auth_unavailable");
  });
});

describe("the driver stamp under a bearer session", () => {
  beforeEach(() => {
    clearDevActorId();
    bearerSession();
    plantSession({ accessToken: "at-a", subject: "oid-a" });
    window.localStorage.setItem(SUBJECT_KEY, "oid-a");
  });

  async function entryStampedFor(subject: string) {
    const entry = await queueOne();
    await db.table("outbox").update(entry.clientUuid, { driverSubject: subject });
    return entry;
  }

  it("compares with the credential it attaches, not the last-known subject", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const entry = await entryStampedFor("oid-b");
    const before = (await listOutbox())[0];

    await attemptSend(entry.clientUuid, { force: true }, async () => {
      const who = await sender();
      window.localStorage.setItem(SUBJECT_KEY, "oid-b");
      return who;
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect((await listOutbox())[0]).toEqual(before);
  });

  it("sends an entry stamped for the credential's subject under that bearer", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, status: 201, json: () => Promise.resolve({}) });
    vi.stubGlobal("fetch", fetchMock);
    const entry = await entryStampedFor("oid-a");

    const table = db.table("outbox");
    const original = table.update.bind(table);
    vi.spyOn(table, "update").mockImplementation(((key: string, changes: object) => {
      plantSession({ accessToken: "at-b", subject: "oid-b" });
      return original(key, changes);
    }) as typeof table.update);

    await attemptSend(entry.clientUuid);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = fetchMock.mock.calls[0][1] as { headers: Record<string, string> };
    const headers = init.headers;
    expect(headers.Authorization).toBe("Bearer at-a");
    expect(await listOutbox()).toEqual([]);
  });
});

describe("heldStamps and heldCount when storage fails (spec section 4)", () => {
  it("read as nothing held, a draft that did read included", async () => {
    await queueOne();
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v9",
      taskId: null,
      startedAt: "2026-09-30T06:00:00Z",
    });
    vi.spyOn(db.table("outbox"), "toArray").mockRejectedValue(new Error("blocked"));
    vi.spyOn(db.table("outbox"), "count").mockRejectedValue(new Error("blocked"));

    expect(await heldStamps()).toEqual([]);
    expect(await heldCount()).toEqual({ draft: null, entries: 0, photos: 0 });
  });
});

describe("readHeldWork (TYRE-154)", () => {
  it("reads a draft and an entry, whoever captured them", async () => {
    await queueOne();
    await startDraft({
      driverSubject: "oid-someone-else",
      vehicleId: "v9",
      taskId: null,
      startedAt: "2026-11-19T06:00:00Z",
    });
    expect(await readHeldWork()).toEqual({
      draft: {
        vehicleId: "v9",
        taskId: null,
        fleetNumber: null,
        startedAt: "2026-11-19T06:00:00Z",
        driverSubject: "oid-someone-else",
        legacy: false,
        tally: { kind: "count", fleetNumber: null, read: 0 },
      },
      entries: 1,
      photos: 0,
    });
  });

  it("reads a malformed draft's tally as none rather than rejecting", async () => {
    await startDraft({
      driverSubject: "oid-someone-else",
      vehicleId: "v9",
      taskId: null,
      startedAt: "2026-11-19T06:00:00Z",
    });
    const row = await db.drafts.get("current");
    await db.drafts.put({
      key: "current",
      draft: { ...row!.draft, units: {}, absentSpares: {} } as unknown as Draft,
    });
    expect((await readHeldWork()).draft?.tally).toEqual({
      kind: "count",
      fleetNumber: null,
      read: 0,
    });
  });

  it("rejects where heldCount reads nothing held", async () => {
    vi.spyOn(db.table("outbox"), "count").mockRejectedValue(new Error("blocked"));
    await expect(readHeldWork()).rejects.toThrow();
    expect(await heldCount()).toEqual({ draft: null, entries: 0, photos: 0 });
  });
});

describe("Sync now on a refused entry with no credential", () => {
  it.each([
    [
      "signed out (401)",
      () => {
        clearDevActorId();
        bearerSession();
      },
    ],
    [
      "sign-in unavailable (503)",
      () => {
        clearDevActorId();
        window.localStorage.setItem("tyre.dev.auth", "bearer");
      },
    ],
  ])("leaves the entry exactly as it was when %s", async (_, signedOutState) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const entry = await queueOne();
    await db.table("outbox").update(entry.clientUuid, {
      state: "failed",
      attempts: 1,
      nextAttemptAt: 0,
      lastStatus: 409,
      lastCode: "TY003",
      lastError: "already inspected",
    });
    const before = (await listOutbox())[0];
    signedOutState();

    await attemptSend(entry.clientUuid, { force: true });

    expect(fetchMock).not.toHaveBeenCalled();
    expect((await listOutbox())[0]).toEqual(before);
  });
});

describe("the flush after sign-in", () => {
  it("sends a queued or 401-held entry whatever its backoff, and leaves a failed one alone", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, status: 201, json: () => Promise.resolve({}) });
    vi.stubGlobal("fetch", fetchMock);
    const held = await queueOne();
    await db.table("outbox").update(held.clientUuid, {
      lastStatus: 401,
      attempts: 3,
      nextAttemptAt: Date.now() + 600_000,
    });
    const failed = await queueOne();
    await db.table("outbox").update(failed.clientUuid, { state: "failed", lastStatus: 409 });

    await flushOutbox({ ignoreBackoff: true });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const left = await listOutbox();
    expect(left.map((e) => e.clientUuid)).toEqual([failed.clientUuid]);
  });
});

const sent = () => ({ ok: true, status: 201, json: () => Promise.resolve({}) });

describe("flushes that overlap (TYRE-389)", () => {
  function slowSend() {
    return vi.fn(() => new Promise((resolve) => setTimeout(() => resolve(sent()), 200)));
  }

  it("make one POST for an entry that is due", async () => {
    const fetchMock = slowSend();
    vi.stubGlobal("fetch", fetchMock);
    await queueOne();

    await Promise.all([flushOutbox({ ignoreBackoff: true }), flushOutbox()]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await listOutbox()).toEqual([]);
  });

  it.each([
    ["the plain flush first", [{}, { ignoreBackoff: true }]],
    ["the sign-in flush first", [{ ignoreBackoff: true }, {}]],
  ])("still send a backoff-held entry on the sign-in flush, %s", async (_name, order) => {
    const fetchMock = slowSend();
    vi.stubGlobal("fetch", fetchMock);
    const entry = await queueOne();
    await db.table("outbox").update(entry.clientUuid, {
      lastStatus: 401,
      attempts: 3,
      nextAttemptAt: Date.now() + 600_000,
    });

    await Promise.all(order.map((opts) => flushOutbox(opts)));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await listOutbox()).toEqual([]);
  });
});

describe("readHeldDraft (TYRE-319)", () => {
  it("summarises the held draft for the carry-on row and the sign-out link", async () => {
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: "k1",
      startedAt: "2026-11-20T06:00:00.000Z",
      fleetNumber: "BAC039SP",
    });
    expect(await readHeldDraft()).toEqual({
      vehicleId: "v1",
      taskId: "k1",
      fleetNumber: "BAC039SP",
      startedAt: "2026-11-20T06:00:00.000Z",
      driverSubject: DRIVER,
      legacy: false,
      tally: { kind: "count", fleetNumber: "BAC039SP", read: 0 },
    });
  });

  it("is null with no draft", async () => {
    expect(await readHeldDraft()).toBeNull();
  });

  it("rejects when the store cannot be read", async () => {
    vi.spyOn(db.drafts, "get").mockRejectedValue(new Error("blocked"));
    await expect(readHeldDraft()).rejects.toThrow("blocked");
  });
});
