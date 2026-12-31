import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearDevActorId, setDevActorId } from "../api/devTenant";
import { savePosition } from "../test/draftStore";
import {
  cellKey,
  clearDraft,
  db,
  InspectionEnded,
  loadDraft,
  startDraft,
  type DraftPosition,
} from "./draft";
import { attemptSend, discardEntry, flushOutbox, listOutbox, queueDraft } from "./outbox";
import type { CaptureConfig } from "./captureContext";
import {
  addPhoto,
  discardDraft,
  discardPhoto,
  flushPhotos,
  heldPhotosAt,
  heldPhotoTyres,
  photoRoom,
  photoSettings,
  photoTable,
  removeHeldPhoto,
  type PhotoRow,
  watchPhotoTyres,
} from "./photoQueue";
import { backoffMs } from "./sendRules";

const DRIVER = "oid-driver-1";
const meta = {
  granularityMm: 1.0,
  deviceId: "device-1",
  appVersion: "0.0.0",
  rigCells: [cellKey("v1", "p1"), cellKey("v1", "p2")],
};

beforeEach(async () => {
  await db.open();
  await clearDraft();
  await db.table("outbox").clear();
  await photoTable().clear();
  setDevActorId(DRIVER);
});

afterEach(() => {
  clearDevActorId();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function position(vehicleId: string, positionId: string): DraftPosition {
  return {
    positionId,
    vehicleId,
    tyreId: null,
    treads: [13, 13, 14],
    pressureKpa: 800,
    pressureTemperature: "COLD",
    damageType: null,
    tyreDiffers: false,
    note: null,
    seconds: 6,
    warnings: [],
  };
}

let added = 0;
function photo(
  inspectionClientUuid: string,
  vehicleId: string,
  positionId: string,
  state: PhotoRow["state"] = "held",
): PhotoRow {
  added += 1;
  return {
    clientUuid: crypto.randomUUID(),
    inspectionClientUuid,
    vehicleId,
    positionId,
    capturedAt: "2026-12-07T08:00:00.000Z",
    bytes: new Uint8Array([0xff, 0xd8, 0xff]).buffer,
    sizeBytes: 3,
    fleetNumber: "T1",
    driverSubject: DRIVER,
    legacy: false,
    state,
    addedAt: added,
    attempts: 0,
    nextAttemptAt: 0,
    lastStatus: null,
    lastCode: null,
  };
}

function makePhotoWritesThrow(kind: "deleting" | "updating"): () => void {
  const fn = () => {
    throw new Error(`the photograph table refused a ${kind}`);
  };
  photoTable().hook(kind).subscribe(fn);
  return () => photoTable().hook(kind).unsubscribe(fn);
}

async function draftWithACompletedCell(): Promise<string> {
  const d = await startDraft({
    driverSubject: DRIVER,
    vehicleId: "v1",
    taskId: null,
    startedAt: "2026-12-07T06:00:00Z",
  });
  await savePosition(position("v1", "p1"));
  return d.clientUuid;
}

async function states(inspection: string): Promise<string[]> {
  const rows = await photoTable().where("inspectionClientUuid").equals(inspection).toArray();
  return rows.map((r) => r.state).sort();
}

describe("queueing a draft", () => {
  it("keeps the photographs on the payload's positions and deletes the rest, in one transaction", async () => {
    const cli = await draftWithACompletedCell();
    await photoTable().bulkPut([
      photo(cli, "v1", "p1"),
      photo(cli, "v1", "p1"),
      photo(cli, "v1", "p2"),
    ]);

    await queueDraft({ ...meta, submittedAt: "2026-12-07T06:05:00Z" });

    const rows = await photoTable().where("inspectionClientUuid").equals(cli).toArray();
    expect(rows.map((r) => [cellKey(r.vehicleId, r.positionId), r.state])).toEqual([
      [cellKey("v1", "p1"), "held"],
      [cellKey("v1", "p1"), "held"],
    ]);
  });

  it("leaves the draft, the outbox and every photograph when the delete fails", async () => {
    const cli = await draftWithACompletedCell();
    await photoTable().bulkPut([
      photo(cli, "v1", "p1"),
      photo(cli, "v1", "p1"),
      photo(cli, "v1", "p2"),
    ]);
    const restore = makePhotoWritesThrow("deleting");
    try {
      await expect(queueDraft({ ...meta, submittedAt: "2026-12-07T06:05:00Z" })).rejects.toThrow();
    } finally {
      restore();
    }
    expect((await loadDraft())?.clientUuid).toBe(cli);
    expect(await listOutbox()).toEqual([]);
    expect(await photoTable().count()).toBe(3);
  });
});

describe("an acknowledgement", () => {
  async function queued(): Promise<string> {
    const cli = await draftWithACompletedCell();
    await queueDraft({ ...meta, submittedAt: "2026-12-07T06:05:00Z" });
    await photoTable().bulkPut([
      photo(cli, "v1", "p1"),
      photo(cli, "v1", "p1"),
      photo("other", "v9", "p1"),
    ]);
    vi.stubGlobal("fetch", vi.fn());
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ inspectionId: "i1" }), { status: 201 }),
    );
    return cli;
  }

  it("releases the inspection's photographs, in one transaction", async () => {
    const cli = await queued();

    await attemptSend(cli);

    expect(await listOutbox()).toEqual([]);
    expect(await states(cli)).toEqual(["queued", "queued"]);
    expect(await states("other")).toEqual(["held"]);
  });

  it("keeps the entry and its photographs held when the release fails, for the replay to settle", async () => {
    const cli = await queued();
    const restore = makePhotoWritesThrow("updating");
    try {
      await attemptSend(cli);
    } finally {
      restore();
    }
    expect((await listOutbox()).map((e) => e.clientUuid)).toEqual([cli]);
    expect(await states(cli)).toEqual(["held", "held"]);
  });
});

describe("removing a refused entry", () => {
  async function refused(): Promise<string> {
    const cli = await draftWithACompletedCell();
    await queueDraft({ ...meta, submittedAt: "2026-12-07T06:05:00Z" });
    await db.table("outbox").update(cli, { state: "failed" });
    await photoTable().bulkPut([photo(cli, "v1", "p1"), photo("other", "v9", "p1")]);
    return cli;
  }

  it("deletes its photographs, in one transaction", async () => {
    const cli = await refused();

    await discardEntry(cli);

    expect(await listOutbox()).toEqual([]);
    expect(await states(cli)).toEqual([]);
    expect(await states("other")).toEqual(["held"]);
  });

  it("leaves the entry and its photographs when the delete fails", async () => {
    const cli = await refused();
    const restore = makePhotoWritesThrow("deleting");
    try {
      await expect(discardEntry(cli)).rejects.toThrow();
    } finally {
      restore();
    }
    expect((await listOutbox()).map((e) => e.clientUuid)).toEqual([cli]);
    expect(await states(cli)).toEqual(["held"]);
  });
});

describe("discarding a draft", () => {
  it("deletes its photographs, in one transaction", async () => {
    const cli = await draftWithACompletedCell();
    await photoTable().bulkPut([photo(cli, "v1", "p1"), photo("other", "v9", "p1")]);

    await discardDraft(cli);

    expect(await loadDraft()).toBeUndefined();
    expect(await states(cli)).toEqual([]);
    expect(await states("other")).toEqual(["held"]);
  });

  it("leaves the draft and its photographs when the delete fails", async () => {
    const cli = await draftWithACompletedCell();
    await photoTable().bulkPut([photo(cli, "v1", "p1")]);
    const restore = makePhotoWritesThrow("deleting");
    try {
      await expect(discardDraft(cli)).rejects.toThrow();
    } finally {
      restore();
    }
    expect((await loadDraft())?.clientUuid).toBe(cli);
    expect(await states(cli)).toEqual(["held"]);
  });
});

describe("discarding a draft another window has replaced", () => {
  it("refuses, and leaves the open one and its photographs (TYRE-543)", async () => {
    const cli = await draftWithACompletedCell();
    await photoTable().bulkPut([photo(cli, "v1", "p1")]);

    await expect(discardDraft("ended-elsewhere")).rejects.toBeInstanceOf(InspectionEnded);

    expect((await loadDraft())?.clientUuid).toBe(cli);
    expect(await states(cli)).toEqual(["held"]);
  });
});

describe("photoSettings", () => {
  const base: CaptureConfig = {
    treadReadingCount: 3,
    treadGranularityMm: 1,
    widthSpreadWarnMm: 4,
    wearRateAlertMultiple: 3,
    removalThresholdMm: 4,
    captureSpares: true,
  };
  const all = {
    photoRequirement: "mandatory",
    photoMaxPerPosition: 2,
    photoMaxDimensionPx: 1600,
    photoJpegQualityPct: 70,
  };

  it("reads all four figures", () => {
    expect(photoSettings({ ...base, ...all })).toEqual({
      requirement: "mandatory",
      maxPerPosition: 2,
      maxDimensionPx: 1600,
      jpegQualityPct: 70,
    });
    expect(photoSettings({ ...base, ...all, photoRequirement: "on_exception" })?.requirement).toBe(
      "on_exception",
    );
  });

  it("reads a requirement it does not know as optional", () => {
    expect(photoSettings({ ...base, ...all, photoRequirement: "sometimes" })?.requirement).toBe(
      "optional",
    );
  });

  it("answers null when a figure is missing", () => {
    for (const k of [
      "photoRequirement",
      "photoMaxPerPosition",
      "photoMaxDimensionPx",
      "photoJpegQualityPct",
    ] as const) {
      expect(photoSettings({ ...base, ...all, [k]: undefined }), k).toBeNull();
      expect(photoSettings({ ...base, ...all, [k]: null }), k).toBeNull();
    }
  });
});

function stubStorage(storage: Partial<StorageManager> | undefined): void {
  Object.defineProperty(navigator, "storage", { value: storage, configurable: true });
}

describe("photoRoom", () => {
  afterEach(() => stubStorage(undefined));

  it("says enough where the browser cannot estimate", async () => {
    stubStorage(undefined);
    expect(await photoRoom(500_000)).toBe("enough");
    stubStorage({});
    expect(await photoRoom(500_000)).toBe("enough");
  });

  it("says enough where the estimate rejects", async () => {
    stubStorage({ estimate: () => Promise.reject(new Error("estimate refused")) });
    expect(await photoRoom(500_000)).toBe("enough");
  });

  it("says short below the bytes and enough at or above them", async () => {
    stubStorage({ estimate: () => Promise.resolve({ quota: 1_000_000, usage: 600_000 }) });
    expect(await photoRoom(400_001)).toBe("short");
    expect(await photoRoom(400_000)).toBe("enough");
  });
});

describe("addPhoto", () => {
  const settings = {
    requirement: "optional",
    maxPerPosition: 2,
    maxDimensionPx: 1600,
    jpegQualityPct: 70,
  } as const;
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 9, 9]).buffer;
  const file = new Blob(["x"], { type: "image/jpeg" });
  const ok = vi.fn(() => Promise.resolve({ ok: true as const, bytes }));

  beforeEach(() => {
    ok.mockClear();
    stubStorage({ estimate: () => Promise.resolve({ quota: 10_000_000, usage: 0 }) });
  });
  afterEach(() => stubStorage(undefined));

  async function draft(): Promise<string> {
    const d = await startDraft({
      driverSubject: "oid-1",
      vehicleId: "v1",
      taskId: null,
      startedAt: "2026-12-07T06:00:00Z",
      fleetNumber: "T1",
    });
    return d.clientUuid;
  }

  it("holds the compressed photograph for the draft's cell", async () => {
    const insp = await draft();
    const before = Date.now();

    const cell = { vehicleId: "v1", positionId: "p1", tyreId: "t1" };
    const got = await addPhoto(insp, file, cell, settings, ok);

    expect(got.ok).toBe(true);
    expect((await heldPhotosAt(insp, "v1", "p1")).map((p) => p.tyreId)).toEqual(["t1"]);
    const row = got.ok ? await photoTable().get(got.clientUuid) : undefined;
    expect(row).toMatchObject({
      inspectionClientUuid: insp,
      vehicleId: "v1",
      positionId: "p1",
      driverSubject: "oid-1",
      legacy: false,
      fleetNumber: "T1",
      sizeBytes: 5,
      state: "held",
      attempts: 0,
    });
    expect(row?.capturedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    expect(Date.parse(row?.capturedAt ?? "")).toBeGreaterThanOrEqual(before - 1);
    expect(ok).toHaveBeenCalledWith(file, { maxDimensionPx: 1600, qualityPct: 70 });
  });

  it("refuses one past the limit before compressing", async () => {
    const insp = await draft();
    await addPhoto(insp, file, { vehicleId: "v1", positionId: "p1" }, settings, ok);
    await addPhoto(insp, file, { vehicleId: "v1", positionId: "p1" }, settings, ok);
    ok.mockClear();

    expect(await addPhoto(insp, file, { vehicleId: "v1", positionId: "p1" }, settings, ok)).toEqual(
      {
        ok: false,
        reason: "limit",
      },
    );
    expect(ok).not.toHaveBeenCalled();
    expect(await photoTable().count()).toBe(2);
  });

  it("refuses with no draft open", async () => {
    expect(
      await addPhoto("ended", file, { vehicleId: "v1", positionId: "p1" }, settings, ok),
    ).toEqual({
      ok: false,
      reason: "no_draft",
    });
  });

  it("files nothing under an inspection that is not the one on screen", async () => {
    await draft();
    const refused = { ok: false, reason: "no_draft" };
    expect(
      await addPhoto("ended", file, { vehicleId: "v1", positionId: "p1" }, settings, ok),
    ).toEqual(refused);
    expect(ok).not.toHaveBeenCalled();

    const insp = (await loadDraft())?.clientUuid ?? "";
    const meanwhile = vi.fn(async () => {
      await clearDraft();
      await draft();
      return { ok: true as const, bytes };
    });
    expect(
      await addPhoto(insp, file, { vehicleId: "v1", positionId: "p1" }, settings, meanwhile),
    ).toEqual(refused);
    expect(await photoTable().count()).toBe(0);
  });

  it("passes compression's refusals through", async () => {
    const insp = await draft();
    for (const reason of ["too_large", "undecodable"] as const) {
      const fail = vi.fn(() => Promise.resolve({ ok: false as const, reason }));
      expect(
        await addPhoto(insp, file, { vehicleId: "v1", positionId: "p1" }, settings, fail),
      ).toEqual({ ok: false, reason });
    }
    expect(await photoTable().count()).toBe(0);
  });

  it("refuses when the phone is short of room", async () => {
    const insp = await draft();
    stubStorage({ estimate: () => Promise.resolve({ quota: 1_000_000, usage: 999_999 }) });
    expect(await addPhoto(insp, file, { vehicleId: "v1", positionId: "p1" }, settings, ok)).toEqual(
      {
        ok: false,
        reason: "no_room",
      },
    );
  });

  it("reports a write that fails", async () => {
    const insp = await draft();
    const fn = () => {
      throw new Error("quota");
    };
    photoTable().hook("creating").subscribe(fn);
    try {
      expect(
        await addPhoto(insp, file, { vehicleId: "v1", positionId: "p1" }, settings, ok),
      ).toEqual({
        ok: false,
        reason: "write_failed",
      });
    } finally {
      photoTable().hook("creating").unsubscribe(fn);
    }
  });

  it.each([
    ["named", () => new DOMException("full", "QuotaExceededError")],
    [
      "inside an abort",
      () => new Dexie.AbortError("aborted", new DOMException("full", "QuotaExceededError")),
    ],
  ])("answers short of room when the write passes the browser's quota, %s", async (_, made) => {
    const insp = await draft();
    const fn = () => {
      throw made();
    };
    photoTable().hook("creating").subscribe(fn);
    try {
      expect(
        await addPhoto(insp, file, { vehicleId: "v1", positionId: "p1" }, settings, ok),
      ).toEqual({
        ok: false,
        reason: "no_room",
      });
    } finally {
      photoTable().hook("creating").unsubscribe(fn);
    }
    expect(await photoTable().count()).toBe(0);
  });

  it("asks once for persistent storage, and its absence is no error", async () => {
    const insp = await draft();
    expect(
      (await addPhoto(insp, file, { vehicleId: "v1", positionId: "p1" }, settings, ok)).ok,
    ).toBe(true);
    const persist = vi.fn(() => Promise.resolve(true));
    stubStorage({ persist, estimate: () => Promise.resolve({ quota: 10_000_000, usage: 0 }) });
    await addPhoto(insp, file, { vehicleId: "v1", positionId: "p2" }, settings, ok);
    await addPhoto(insp, file, { vehicleId: "v1", positionId: "p3" }, settings, ok);
    expect(persist).toHaveBeenCalledTimes(1);
  });
});

describe("sending photographs", () => {
  type Reply = Response | Error | Promise<Response>;
  let replies: Reply[] = [];
  const puts: string[] = [];

  function reply(status: number, body?: { code: string; message: string } | "") {
    const text =
      body === undefined
        ? JSON.stringify({ photoId: "x" })
        : body === ""
          ? ""
          : JSON.stringify(body);
    return new Response(text, { status });
  }
  function stubPuts(...r: Reply[]) {
    replies = r;
    puts.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        if (init?.method === "PUT") puts.push(url);
        const next = replies.shift() ?? reply(201);
        return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
      }),
    );
  }
  async function queuedPhoto(over: Partial<PhotoRow> = {}): Promise<PhotoRow> {
    const row = { ...photo("insp-1", "v1", "p1", "queued"), ...over };
    await photoTable().put(row);
    return row;
  }

  it("never sends a held photograph", async () => {
    stubPuts();
    await photoTable().put(photo("insp-1", "v1", "p1", "held"));
    await flushPhotos();
    expect(puts).toEqual([]);
  });

  it("sends only under the driver who took it", async () => {
    stubPuts();
    const row = await queuedPhoto();
    await flushPhotos({}, () => Promise.resolve({ accessToken: null, subject: "oid-2" }));
    expect(puts).toEqual([]);
    expect((await photoTable().get(row.clientUuid))?.state).toBe("queued");
  });

  it("sends oldest first, one at a time", async () => {
    let release: (r: Response) => void = () => undefined;
    const first = new Promise<Response>((resolve) => (release = resolve));
    stubPuts(first);
    const c = await queuedPhoto({ addedAt: 3, clientUuid: "c" });
    const a = await queuedPhoto({ addedAt: 1, clientUuid: "a" });
    const b = await queuedPhoto({ addedAt: 2, clientUuid: "b" });

    const flush = flushPhotos();
    await vi.waitFor(() => expect(puts).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(puts).toHaveLength(1);
    release(reply(201));
    await flush;
    expect(puts.map((u) => u.split("/photos/")[1].split("?")[0])).toEqual([
      a.clientUuid,
      b.clientUuid,
      c.clientUuid,
    ]);
    expect(await photoTable().count()).toBe(0);
  });

  it("a 2xx deletes the row, and nothing else does", async () => {
    for (const status of [201, 200]) {
      stubPuts(reply(status));
      const row = await queuedPhoto();
      await flushPhotos();
      expect(await photoTable().get(row.clientUuid), String(status)).toBeUndefined();
    }
    const now = 1_000_000_000;
    vi.spyOn(Date, "now").mockReturnValue(now);
    for (const failure of [
      reply(500, { code: "internal", message: "x" }),
      reply(401, ""),
      reply(429, { code: "rate_limited", message: "x" }),
      new Error("request timed out"),
      new TypeError("Failed to fetch"),
    ]) {
      stubPuts(failure);
      const row = await queuedPhoto();
      await flushPhotos();
      const after = await photoTable().get(row.clientUuid);
      expect(
        after?.state,
        failure instanceof Error ? failure.message : String(failure.status),
      ).toBe("queued");
      expect(after?.attempts).toBe(1);
      expect(after?.nextAttemptAt).toBe(now + backoffMs(1));
      await photoTable().delete(row.clientUuid);
    }
  });

  it("a refusal with one of the route's codes marks it failed, and Remove deletes it", async () => {
    for (const [status, code] of [
      [404, "TY032"],
      [409, "TY033"],
      [422, "TY034"],
      [413, "photo_too_large"],
      [415, "photo_not_jpeg"],
    ] as const) {
      stubPuts(reply(status, { code, message: "x" }));
      const row = await queuedPhoto();
      await flushPhotos();
      const after = await photoTable().get(row.clientUuid);
      expect(after?.state, code).toBe("failed");
      expect(after?.nextAttemptAt).toBe(0);
      expect(after?.lastCode).toBe(code);
      await discardPhoto(row.clientUuid);
      expect(await photoTable().get(row.clientUuid)).toBeUndefined();
    }
    const queued = await queuedPhoto();
    await expect(discardPhoto(queued.clientUuid)).rejects.toThrow();
  });

  it("a 400, a 403 and a 422 mark it failed whatever their code", async () => {
    for (const [status, code] of [
      [400, "bad_request"],
      [403, "forbidden"],
      [422, "invalid_submission"],
    ] as const) {
      stubPuts(reply(status, { code, message: "x" }));
      const row = await queuedPhoto();
      await flushPhotos();
      expect((await photoTable().get(row.clientUuid))?.state, code).toBe("failed");
    }
  });

  it("retries the two 403s the outbox retries", async () => {
    for (const code of ["tenant_inactive", "not_provisioned"]) {
      stubPuts(reply(403, { code, message: "x" }));
      const row = await queuedPhoto();
      await flushPhotos();
      expect((await photoTable().get(row.clientUuid))?.state, code).toBe("queued");
    }
  });

  it("retries a bare 404, a 405 and a bare conflict", async () => {
    for (const failure of [
      reply(404, ""),
      reply(405, { code: "method_not_allowed", message: "x" }),
      reply(409, { code: "conflict", message: "x" }),
    ]) {
      stubPuts(failure);
      const row = await queuedPhoto();
      await flushPhotos();
      expect((await photoTable().get(row.clientUuid))?.state).toBe("queued");
    }
  });

  it("never sends a failed photograph, even on Sync now", async () => {
    stubPuts();
    const row = await queuedPhoto({ state: "failed" });
    await flushPhotos({ force: true });
    expect(puts).toEqual([]);
    expect((await photoTable().get(row.clientUuid))?.state).toBe("failed");
  });

  it("sends a row left in sending by a reload", async () => {
    stubPuts();
    const row = await queuedPhoto({ state: "sending" });
    await flushPhotos();
    expect(puts).toHaveLength(1);
    expect(await photoTable().get(row.clientUuid)).toBeUndefined();
  });

  it("keeps a photograph through a 401, and the sign-in flush sends it", async () => {
    stubPuts(reply(401, ""));
    const row = await queuedPhoto();
    await flushPhotos();
    const held = await photoTable().get(row.clientUuid);
    expect(held?.state).toBe("queued");
    expect(held?.nextAttemptAt).toBeGreaterThan(Date.now());

    stubPuts(reply(201));
    await flushOutbox({ ignoreBackoff: true });
    expect(puts).toHaveLength(1);
    expect(await photoTable().get(row.clientUuid)).toBeUndefined();
  });

  it("joins an overlapping flush, and runs a forced one once more after it", async () => {
    let release: (r: Response) => void = () => undefined;
    stubPuts(new Promise<Response>((resolve) => (release = resolve)));
    await queuedPhoto();
    const first = flushPhotos();
    await vi.waitFor(() => expect(puts).toHaveLength(1));
    const joined = flushPhotos();
    await queuedPhoto({ clientUuid: "late", addedAt: 99, nextAttemptAt: Number.MAX_SAFE_INTEGER });
    const forced = flushPhotos({ force: true });
    release(reply(201));
    await Promise.all([first, joined, forced]);
    expect(puts).toHaveLength(2);
    expect(await photoTable().count()).toBe(0);
  });

  it("logs an IndexedDB fault in the drain and resolves, and the next flush sends", async () => {
    stubPuts();
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const row = await queuedPhoto();
    const restore = makePhotoWritesThrow("updating");
    try {
      await expect(flushPhotos()).resolves.toBeUndefined();
      await expect(flushOutbox()).resolves.toBeUndefined();
    } finally {
      restore();
    }
    expect(logged).toHaveBeenCalledWith("the photograph queue could not be read or written");
    expect(puts).toEqual([]);
    expect((await photoTable().get(row.clientUuid))?.state).toBe("queued");

    await flushPhotos();
    expect(puts).toHaveLength(1);
    expect(await photoTable().get(row.clientUuid)).toBeUndefined();
  });

  it("flushOutbox sends the inspection, then its photographs", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        calls.push(`${init?.method} ${url.split("?")[0]}`);
        return Promise.resolve(
          init?.method === "POST"
            ? new Response(JSON.stringify({ inspectionId: "i1" }), { status: 201 })
            : reply(201),
        );
      }),
    );
    const cli = await draftWithACompletedCell();
    await photoTable().put(photo(cli, "v1", "p1"));
    await queueDraft({ ...meta, submittedAt: "2026-12-07T06:05:00Z" });

    await flushOutbox();

    expect(calls.map((c) => c.split(" ")[0])).toEqual(["POST", "PUT"]);
    expect(await photoTable().count()).toBe(0);
  });
});

describe("the sheet's reads of the photograph store", () => {
  it("lists the open draft's cell's photographs, oldest first, and nothing of another cell", async () => {
    const insp = await draftWithACompletedCell();
    const first = photo(insp, "v1", "p1");
    const second = photo(insp, "v1", "p1");
    await photoTable().bulkAdd([
      second,
      photo(insp, "v1", "p2"),
      first,
      photo("other", "v1", "p1"),
    ]);
    const got = await heldPhotosAt(insp, "v1", "p1");
    expect(got.map((p) => p.clientUuid)).toEqual([first.clientUuid, second.clientUuid]);
    expect(got[0].bytes.byteLength).toBe(3);
  });

  it("removes a held photograph and refuses one already queued", async () => {
    const insp = await draftWithACompletedCell();
    const held = photo(insp, "v1", "p1");
    const queued = photo(insp, "v1", "p1", "queued");
    await photoTable().bulkAdd([held, queued]);
    await removeHeldPhoto(held.clientUuid);
    expect(await photoTable().get(held.clientUuid)).toBeUndefined();
    await expect(removeHeldPhoto(queued.clientUuid)).rejects.toThrow(
      "Only a photograph still with its inspection on this phone can be removed here.",
    );
    expect(await photoTable().get(queued.clientUuid)).toBeDefined();
    await expect(removeHeldPhoto("none")).resolves.toBeUndefined();
  });

  it("tells a watcher that the photographs could not be read, not that there are none", async () => {
    vi.spyOn(photoTable(), "where").mockImplementation(() => {
      throw new Error("the store is closed");
    });
    const said = vi.fn();
    const stop = watchPhotoTyres("insp", said);
    await vi.waitFor(() => expect(said).toHaveBeenCalledExactlyOnceWith(null));
    stop();
  });

  it("names the tyre of each of an inspection's photographs, by cell", async () => {
    const insp = await draftWithACompletedCell();
    await photoTable().bulkAdd([
      { ...photo(insp, "v1", "p1"), clientUuid: "a", tyreId: "t0" },
      { ...photo(insp, "v1", "p1"), clientUuid: "b", tyreId: "t1" },
      photo(insp, "v2", "p1"),
      photo("other", "v1", "p1"),
    ]);
    expect(await heldPhotoTyres(insp)).toEqual(
      new Map([
        [cellKey("v1", "p1"), { vehicleId: "v1", tyreIds: ["t0", "t1"] }],
        [cellKey("v2", "p1"), { vehicleId: "v2", tyreIds: [undefined] }],
      ]),
    );
  });
});
