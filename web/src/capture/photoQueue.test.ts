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
import { discardDraft, photoTable, type PhotoRow } from "./photoQueue";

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
