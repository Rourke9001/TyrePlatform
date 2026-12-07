import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearDevActorId, setDevActorId } from "../api/devTenant";
import {
  cellKey,
  clearDraft,
  db,
  loadDraft,
  savePosition,
  startDraft,
  type DraftPosition,
} from "./draft";
import { attemptSend, discardEntry, listOutbox, queueDraft } from "./outbox";
import {
  addPhoto,
  discardDraft,
  photoRoom,
  photoSettings,
  photoTable,
  type PhotoRow,
} from "./photoQueue";

const DRIVER = "oid-driver-1";
const meta = { granularityMm: 1.0, deviceId: "device-1", appVersion: "0.0.0", totalPositions: 2 };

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
    damageFlag: false,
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
    lastError: null,
  };
}

// A Dexie hook that throws aborts the transaction its write is in, so the
// other half of a move is seen to roll back with it.
function failing(kind: "deleting" | "updating"): () => void {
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
    const restore = failing("deleting");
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
    const restore = failing("updating");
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
    const restore = failing("deleting");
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

    await discardDraft();

    expect(await loadDraft()).toBeUndefined();
    expect(await states(cli)).toEqual([]);
    expect(await states("other")).toEqual(["held"]);
  });

  it("leaves the draft and its photographs when the delete fails", async () => {
    const cli = await draftWithACompletedCell();
    await photoTable().bulkPut([photo(cli, "v1", "p1")]);
    const restore = failing("deleting");
    try {
      await expect(discardDraft()).rejects.toThrow();
    } finally {
      restore();
    }
    expect((await loadDraft())?.clientUuid).toBe(cli);
    expect(await states(cli)).toEqual(["held"]);
  });
});

describe("photoSettings", () => {
  const base = {
    treadReadingCount: 3,
    treadGranularityMm: 1,
    widthSpreadWarnMm: 4,
    odometerMaxDailyKm: 1600,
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
      const partial: Record<string, unknown> = { ...base, ...all };
      delete partial[k];
      expect(photoSettings(partial as typeof base), k).toBeNull();
    }
  });
});

// jsdom's navigator has no storage manager, so each case plants its own.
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
    const cli = await draft();
    const before = Date.now();

    const got = await addPhoto(file, "v1", "p1", settings, ok);

    expect(got.ok).toBe(true);
    const row = got.ok ? await photoTable().get(got.clientUuid) : undefined;
    expect(row).toMatchObject({
      inspectionClientUuid: cli,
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
    await draft();
    await addPhoto(file, "v1", "p1", settings, ok);
    await addPhoto(file, "v1", "p1", settings, ok);
    ok.mockClear();

    expect(await addPhoto(file, "v1", "p1", settings, ok)).toEqual({ ok: false, reason: "limit" });
    expect(ok).not.toHaveBeenCalled();
    expect(await photoTable().count()).toBe(2);
  });

  it("refuses with no draft open", async () => {
    expect(await addPhoto(file, "v1", "p1", settings, ok)).toEqual({
      ok: false,
      reason: "no_draft",
    });
  });

  it("passes compression's refusals through", async () => {
    await draft();
    for (const reason of ["too_large", "undecodable"] as const) {
      const fail = vi.fn(() => Promise.resolve({ ok: false as const, reason }));
      expect(await addPhoto(file, "v1", "p1", settings, fail)).toEqual({ ok: false, reason });
    }
    expect(await photoTable().count()).toBe(0);
  });

  it("refuses when the phone is short of room", async () => {
    await draft();
    stubStorage({ estimate: () => Promise.resolve({ quota: 1_000_000, usage: 999_999 }) });
    expect(await addPhoto(file, "v1", "p1", settings, ok)).toEqual({
      ok: false,
      reason: "no_room",
    });
  });

  it("reports a write that fails", async () => {
    await draft();
    const fn = () => {
      throw new Error("quota");
    };
    photoTable().hook("creating").subscribe(fn);
    try {
      expect(await addPhoto(file, "v1", "p1", settings, ok)).toEqual({
        ok: false,
        reason: "write_failed",
      });
    } finally {
      photoTable().hook("creating").unsubscribe(fn);
    }
  });

  it("asks once for persistent storage, and its absence is no error", async () => {
    await draft();
    expect((await addPhoto(file, "v1", "p1", settings, ok)).ok).toBe(true);
    const persist = vi.fn(() => Promise.resolve(true));
    stubStorage({ persist, estimate: () => Promise.resolve({ quota: 10_000_000, usage: 0 }) });
    await addPhoto(file, "v1", "p2", settings, ok);
    await addPhoto(file, "v1", "p3", settings, ok);
    expect(persist).toHaveBeenCalledTimes(1);
  });
});
