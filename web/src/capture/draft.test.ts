import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { markSpareAbsent, savePosition, unmarkSpareAbsent } from "../test/draftStore";
import type { Draft, DraftPosition } from "./draft";
import {
  cellKey,
  cellOf,
  clearDraft,
  db,
  draftPath,
  InspectionEnded,
  loadDraft,
  repointTask,
  saveCell,
  saveHeader,
  saveUnits,
  startDraft,
  withCell,
  withoutSpareAbsent,
  withPosition,
  withSpareAbsent,
} from "./draft";

const DRIVER = "oid-driver-1";

beforeEach(async () => {
  await db.open();
  await clearDraft();
});

afterEach(async () => {
  await clearDraft();
});

describe("the draft buffer", () => {
  it("generates the client uuid when the inspection starts, not when it is sent", async () => {
    const draft = await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: "t1",
      startedAt: "2026-08-25T06:00:00Z",
    });
    expect(draft.clientUuid).toMatch(/^[0-9a-f-]{36}$/);
    const reloaded = await loadDraft();
    expect(reloaded?.clientUuid).toBe(draft.clientUuid);
  });

  it("keeps the odometer and the warnings given at the start", async () => {
    const warnings: Draft["warnings"] = [
      { code: "FR-INS-033", enteredValue: "500000", response: "CONFIRMED" },
    ];
    const started = await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt: "2026-08-25T06:00:00Z",
      odometerKm: 500000,
      warnings,
    });
    expect(started).toMatchObject({ odometerKm: 500000, warnings });
    expect(await loadDraft()).toEqual(started);
  });

  it("persists a position the moment it is entered", async () => {
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt: "2026-08-25T06:00:00Z",
    });
    await savePosition({
      positionId: "p1",
      vehicleId: "v1",
      tyreId: "ty1",
      treads: [13, 13, 14],
      pressureKpa: 800,
      pressureTemperature: "UNKNOWN",
      damageFlag: false,
      damageType: null,
      tyreDiffers: false,
      note: null,
      seconds: 6,
      warnings: [],
    });

    const reloaded = await loadDraft();
    expect(reloaded?.positions[cellKey("v1", "p1")].treads).toEqual([13, 13, 14]);
    expect(reloaded?.positions[cellKey("v1", "p1")].seconds).toBe(6);
  });

  it("survives a reload with every entry intact", async () => {
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt: "2026-08-25T06:00:00Z",
    });
    await savePosition({
      positionId: "p1",
      vehicleId: "v1",
      tyreId: null,
      treads: [9, 9, 10],
      pressureKpa: 750,
      pressureTemperature: "COLD",
      damageFlag: false,
      damageType: null,
      tyreDiffers: false,
      note: null,
      seconds: 5,
      warnings: [{ code: "FR-INS-037", response: "ACKNOWLEDGED", enteredValue: "750" }],
    });
    db.close();
    await db.open();

    const reloaded = await loadDraft();
    expect(reloaded?.positions[cellKey("v1", "p1")].pressureKpa).toBe(750);
    expect(reloaded?.positions[cellKey("v1", "p1")].warnings[0].code).toBe("FR-INS-037");
  });

  it("keeps the header fields the review screen collects", async () => {
    const { clientUuid } = await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt: "2026-08-25T06:00:00Z",
      odometerKm: 412500,
    });
    await saveHeader(clientUuid, {
      comment: "7/8 need replacing",
      defectReport: null,
    });

    const reloaded = await loadDraft();
    expect(reloaded?.odometerKm).toBe(412500);
    expect(reloaded?.comment).toBe("7/8 need replacing");
  });

  it("refuses to start a second inspection over an unfinished one", async () => {
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt: "2026-08-25T06:00:00Z",
    });
    await expect(
      startDraft({
        driverSubject: DRIVER,
        vehicleId: "v2",
        taskId: null,
        startedAt: "2026-08-25T07:00:00Z",
      }),
    ).rejects.toThrow(/in progress/i);
  });

  it("keys a position by its unit AND its position", () => {
    expect(cellKey("v1", "p1")).toBe("v1:p1");
  });

  it("reads a draft filed under superseded keys back by unit and position", async () => {
    const draft = await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt: "2026-08-25T06:00:00Z",
    });
    const entry = (vehicleId: string, positionId: string, treads: number[]): DraftPosition => ({
      positionId,
      vehicleId,
      tyreId: null,
      treads,
      pressureKpa: 750,
      pressureTemperature: "UNKNOWN",
      damageFlag: false,
      damageType: null,
      tyreDiffers: false,
      note: null,
      seconds: 4,
      warnings: [],
    });

    await db.drafts.put({
      key: "current",
      draft: {
        ...draft,
        positions: {
          p1: entry("v1", "p1", [9, 9, 9]),
          [cellKey("v1", "p1")]: entry("v1", "p1", [13, 13, 14]),
          [cellKey("v2", "p1")]: entry("v2", "p1", [11, 11, 12]),
        },
      },
    });

    const reloaded = await loadDraft();
    expect(Object.keys(reloaded?.positions ?? {}).sort()).toEqual([
      cellKey("v1", "p1"),
      cellKey("v2", "p1"),
    ]);
    expect(reloaded?.positions[cellKey("v1", "p1")].treads).toEqual([13, 13, 14]);
    expect(reloaded?.positions[cellKey("v2", "p1")].treads).toEqual([11, 11, 12]);
  });

  it("saves onto a draft persisted before fleetNumber and absentSpares existed", async () => {
    const startedAt = "2026-09-06T08:00:00Z";
    await db.drafts.put({
      key: "current",
      draft: {
        clientUuid: "c1",
        vehicleId: "v1",
        combinationId: null,
        observedMemberVehicleIds: [],
        taskId: null,
        startedAt,
        odometerKm: null,
        comment: null,
        defectReport: null,
        positions: {},
        warnings: [],
      } as unknown as Draft,
    });

    const position: DraftPosition = {
      positionId: "p1",
      vehicleId: "v1",
      tyreId: null,
      treads: [9, 9, 10],
      pressureKpa: null,
      pressureTemperature: "UNKNOWN",
      damageFlag: false,
      damageType: null,
      tyreDiffers: false,
      note: null,
      seconds: 4,
      warnings: [],
    };
    await expect(savePosition(position)).resolves.toBeUndefined();
    await expect(markSpareAbsent("v1", "s1")).resolves.toBeUndefined();
    await expect(unmarkSpareAbsent("v1", "s1")).resolves.toBeUndefined();

    const reloaded = await loadDraft();
    expect(reloaded?.fleetNumber).toBeNull();
    expect(Array.isArray(reloaded?.absentSpares)).toBe(true);
    expect(reloaded?.positions[cellKey("v1", "p1")].treads).toEqual([9, 9, 10]);
  });

  it("reads a draft written before damage, the tyre flag and the unit summary existed", async () => {
    await db.drafts.put({
      key: "current",
      draft: {
        clientUuid: "c1",
        vehicleId: "v1",
        fleetNumber: "H14",
        combinationId: null,
        observedMemberVehicleIds: [],
        taskId: null,
        startedAt: "2026-12-09T08:00:00Z",
        odometerKm: null,
        comment: null,
        defectReport: null,
        positions: {
          [cellKey("v1", "p1")]: {
            positionId: "p1",
            vehicleId: "v1",
            tyreId: "t1",
            treads: [9, 9, 10],
            pressureKpa: null,
            pressureTemperature: "UNKNOWN",
            damageFlag: true,
            note: "old",
            seconds: 4,
            warnings: [],
          },
        },
        warnings: [],
        absentSpares: [],
        driverSubject: DRIVER,
        legacy: false,
      } as unknown as Draft,
    });
    const reloaded = await loadDraft();
    expect(reloaded?.units).toBeNull();
    const p = reloaded?.positions[cellKey("v1", "p1")];
    expect(p?.damageType).toBeNull();
    expect(p?.tyreDiffers).toBe(false);
    expect(p?.damageFlag).toBe(false);
  });

  it("writes the unit summary and keeps every position", async () => {
    const { clientUuid } = await startDraft({
      driverSubject: DRIVER,
      vehicleId: "h",
      taskId: null,
      startedAt: "2026-12-10T06:00:00Z",
    });
    const position: DraftPosition = {
      positionId: "p1",
      vehicleId: "h",
      tyreId: null,
      treads: [9, 9, 10],
      pressureKpa: null,
      pressureTemperature: "UNKNOWN",
      damageFlag: true,
      damageType: "Cut",
      tyreDiffers: true,
      note: "deep",
      seconds: 4,
      warnings: [],
    };
    await savePosition(position);
    const units = [
      { vehicleId: "h", fleetNumber: "H14", positions: 10 },
      { vehicleId: "a", fleetNumber: "LINK-A", positions: 8 },
    ];
    await saveUnits(clientUuid, units);
    const reloaded = await loadDraft();
    expect(reloaded?.units).toEqual(units);
    expect(reloaded?.positions[cellKey("h", "p1")]).toEqual(position);
  });

  it("reports no draft once cleared", async () => {
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt: "2026-08-25T06:00:00Z",
    });
    await clearDraft();
    expect(await loadDraft()).toBeUndefined();
  });

  it("persists exactly the in-progress inspection and nothing else", async () => {
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt: "2026-08-25T06:00:00Z",
    });
    await savePosition({
      positionId: "p1",
      vehicleId: "v1",
      tyreId: null,
      treads: [9, 9, 10],
      pressureKpa: 750,
      pressureTemperature: "COLD",
      damageFlag: false,
      damageType: null,
      tyreDiffers: false,
      note: null,
      seconds: 5,
      warnings: [],
    });

    const row = await db.drafts.get("current");
    const keys = Object.keys(row?.draft ?? {}).sort();
    expect(keys).toEqual(
      [
        "clientUuid",
        "vehicleId",
        "fleetNumber",
        "combinationId",
        "observedMemberVehicleIds",
        "taskId",
        "startedAt",
        "odometerKm",
        "comment",
        "defectReport",
        "positions",
        "warnings",
        "absentSpares",
        "changedAt",
        "driverSubject",
        "legacy",
        "units",
      ].sort(),
    );
  });

  it("frees the slot for a new inspection once cleared", async () => {
    const first = await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt: "2026-08-25T06:00:00Z",
    });
    await clearDraft();
    const second = await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v2",
      taskId: null,
      startedAt: "2026-08-25T09:00:00Z",
    });
    expect(second.clientUuid).not.toBe(first.clientUuid);
  });

  it("starts a second inspection once the first is discarded", async () => {
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v-wrong",
      taskId: null,
      startedAt: "2026-08-25T06:00:00Z",
      fleetNumber: "BAC711TR",
    });
    await expect(
      startDraft({
        driverSubject: DRIVER,
        vehicleId: "v-right",
        taskId: null,
        startedAt: "2026-08-25T06:00:00Z",
      }),
    ).rejects.toThrow(/already in progress/);

    await clearDraft();

    const second = await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v-right",
      taskId: null,
      startedAt: "2026-08-25T06:00:00Z",
    });
    expect(second.vehicleId).toBe("v-right");
    expect((await loadDraft())?.vehicleId).toBe("v-right");
  });

  it("keeps the fleet number so a held inspection can be named", async () => {
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt: "2026-08-25T06:00:00Z",
      fleetNumber: "BAC039SP",
    });
    expect((await loadDraft())?.fleetNumber).toBe("BAC039SP");
  });

  it("records and forgets an absent spare by unit and position", async () => {
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt: "2026-09-06T08:00:00Z",
    });
    await markSpareAbsent("v1", "s1");
    expect((await loadDraft())?.absentSpares).toEqual([{ vehicleId: "v1", positionId: "s1" }]);
    await markSpareAbsent("v1", "s1");
    expect((await loadDraft())?.absentSpares).toHaveLength(1);
    await unmarkSpareAbsent("v1", "s1");
    expect((await loadDraft())?.absentSpares).toEqual([]);
  });

  it("discards a spare's draft position when it is marked absent", async () => {
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt: "2026-09-06T08:00:00Z",
    });
    await savePosition({
      positionId: "s1",
      vehicleId: "v1",
      tyreId: null,
      treads: [3, 3, 4],
      pressureKpa: null,
      pressureTemperature: "UNKNOWN",
      damageFlag: false,
      damageType: null,
      tyreDiffers: false,
      note: null,
      seconds: 6,
      warnings: [],
    });
    expect((await loadDraft())?.positions[cellKey("v1", "s1")]).toBeDefined();

    await markSpareAbsent("v1", "s1");

    const reloaded = await loadDraft();
    expect(reloaded?.positions[cellKey("v1", "s1")]).toBeUndefined();
    expect(reloaded?.absentSpares).toEqual([{ vehicleId: "v1", positionId: "s1" }]);
  });

  it("clears the absent mark when a reading is entered for that cell", async () => {
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt: "2026-09-06T08:00:00Z",
    });
    await markSpareAbsent("v1", "s1");
    expect((await loadDraft())?.absentSpares).toEqual([{ vehicleId: "v1", positionId: "s1" }]);

    await savePosition({
      positionId: "s1",
      vehicleId: "v1",
      tyreId: null,
      treads: [3, 3, 4],
      pressureKpa: null,
      pressureTemperature: "UNKNOWN",
      damageFlag: false,
      damageType: null,
      tyreDiffers: false,
      note: null,
      seconds: 6,
      warnings: [],
    });

    const reloaded = await loadDraft();
    expect(reloaded?.positions[cellKey("v1", "s1")]).toBeDefined();
    expect(reloaded?.absentSpares).toEqual([]);
  });

  it("keeps the absent mark when a save for that cell holds no reading", async () => {
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt: "2026-09-06T08:00:00Z",
    });
    await markSpareAbsent("v1", "s1");
    await savePosition({
      positionId: "s1",
      vehicleId: "v1",
      tyreId: "ty9",
      treads: [null, null, null],
      pressureKpa: null,
      pressureTemperature: "UNKNOWN",
      damageFlag: true,
      damageType: "Cut",
      tyreDiffers: true,
      note: null,
      seconds: 2,
      warnings: [],
    });

    expect((await loadDraft())?.absentSpares).toEqual([{ vehicleId: "v1", positionId: "s1" }]);
  });

  it("repoints the task and keeps every entry (TYRE-323)", async () => {
    const { clientUuid } = await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: "k1",
      startedAt: "2026-11-20T06:00:00.000Z",
      fleetNumber: "BAC039SP",
      observedMemberVehicleIds: ["v1", "v2"],
      odometerKm: 1,
      warnings: [{ code: "FR-INS-037", enteredValue: "1", response: "CONFIRMED" }],
    });
    await savePosition({
      positionId: "p1",
      vehicleId: "v1",
      tyreId: "ty1",
      treads: [13, 13, 14],
      pressureKpa: 800,
      pressureTemperature: "UNKNOWN",
      damageFlag: false,
      damageType: null,
      tyreDiffers: false,
      note: null,
      seconds: 6,
      warnings: [],
    });
    await markSpareAbsent("v2", "s1");
    const before = await loadDraft();

    await repointTask(clientUuid, "k2");

    const after = await loadDraft();
    expect(after?.taskId).toBe("k2");
    expect({ ...after, taskId: "k1" }).toEqual(before);
  });

  it("refuses to repoint with no draft", async () => {
    await expect(repointTask("gone", "k2")).rejects.toBeInstanceOf(InspectionEnded);
  });

  it("refuses every write for an inspection that is not the one stored (TYRE-543)", async () => {
    const open = await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v9",
      taskId: null,
      startedAt: "2026-12-24T06:00:00Z",
    });
    const cell = cellOf(open, open, "v1", "s1");
    const writes = [
      () => saveCell("ended", { ...cell, absent: true }),
      () => saveHeader("ended", { comment: "x" }),
      () => saveUnits("ended", []),
      () => repointTask("ended", "k2"),
    ];
    for (const write of writes) await expect(write()).rejects.toBeInstanceOf(InspectionEnded);
    expect(await loadDraft()).toEqual(open);
  });

  describe("Spare is here (TYRE-543)", () => {
    const reading = (treads: number[]): DraftPosition => ({
      positionId: "s1",
      vehicleId: "v1",
      tyreId: null,
      treads,
      pressureKpa: 800,
      pressureTemperature: "COLD",
      damageFlag: false,
      damageType: null,
      tyreDiffers: false,
      note: null,
      seconds: 6,
      warnings: [],
    });
    const taken = (screen: Draft) =>
      cellOf(screen, withoutSpareAbsent(screen, "v1", "s1"), "v1", "s1");
    async function onScreen(): Promise<Draft> {
      const draft = await loadDraft();
      if (!draft) throw new Error("The test has no inspection in progress.");
      return draft;
    }

    beforeEach(async () => {
      await startDraft({
        driverSubject: DRIVER,
        vehicleId: "v1",
        taskId: null,
        startedAt: "2026-12-24T06:00:00Z",
      });
    });

    it("keeps a reading another window saved there since", async () => {
      await markSpareAbsent("v1", "s1");
      const screen = await onScreen();
      await savePosition(reading([9, 9, 9]));

      await saveCell(screen.clientUuid, taken(screen));

      expect((await loadDraft())?.positions["v1:s1"].treads).toEqual([9, 9, 9]);
    });

    it("is not what a damage note says on a screen that has not seen the mark", async () => {
      let screen = await onScreen();
      await markSpareAbsent("v1", "s1");

      for (const damageType of ["CUT", null]) {
        const note = { ...reading([]), treads: [null, null, null], pressureKpa: null, damageType };
        const cell = cellOf(screen, withPosition(screen, note), "v1", "s1");
        await saveCell(screen.clientUuid, cell);
        screen = withCell(screen, cell);
      }

      expect((await loadDraft())?.absentSpares).toEqual([{ vehicleId: "v1", positionId: "s1" }]);
    });

    it("leaves the cell empty when it was the No spare before it that did not save", async () => {
      await savePosition(reading([3, 3, 4]));
      const read = await onScreen();
      const marked = withCell(read, cellOf(read, withSpareAbsent(read, "v1", "s1"), "v1", "s1"));

      await saveCell(marked.clientUuid, taken(marked));

      expect((await loadDraft())?.positions).toEqual({});
    });
  });

  it("dates a change after every one its screen has seen, whatever the clock says (TYRE-543)", async () => {
    const open = await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt: "2026-12-24T06:00:00Z",
    });
    const ahead = Date.now() + 3_600_000;
    const seen = { ...open, changedAt: { "v1:s1": ahead } };
    expect(cellOf(seen, seen, "v1", "s1").at).toBe(ahead + 1);
  });

  it("names a draft's address with and without its task", () => {
    expect(draftPath({ vehicleId: "v1", taskId: "k1" })).toBe("/capture/v1?taskId=k1");
    expect(draftPath({ vehicleId: "v1", taskId: null })).toBe("/capture/v1");
  });
});

describe("the version 3 upgrade (TYRE-152)", () => {
  it("keeps a version 2 draft and outbox, and adds an empty photograph table", async () => {
    db.close();
    await Dexie.delete("tyre-capture");
    const v2 = new Dexie("tyre-capture");
    v2.version(2).stores({ drafts: "key", outbox: "clientUuid, state" });
    await v2.open();
    const draft = {
      clientUuid: "d-v2",
      vehicleId: "v1",
      fleetNumber: "T1",
      combinationId: null,
      observedMemberVehicleIds: [],
      taskId: null,
      startedAt: "2026-12-01T06:00:00Z",
      odometerKm: null,
      comment: null,
      defectReport: null,
      positions: {},
      warnings: [],
      absentSpares: [],
      driverSubject: DRIVER,
      legacy: false,
    };
    const entry = {
      clientUuid: "e-v2",
      state: "queued",
      payload: {},
      queuedAt: 0,
      attempts: 0,
      nextAttemptAt: 0,
      lastStatus: null,
      lastCode: null,
      lastError: null,
      fleetNumber: "T2",
      driverSubject: DRIVER,
      legacy: false,
    };
    await v2.table("drafts").put({ key: "current", draft });
    await v2.table("outbox").put(entry);
    v2.close();

    await db.open();

    expect(db.verno).toBe(3);
    expect(await loadDraft()).toEqual({ ...draft, units: null });
    expect(await db.table("outbox").toArray()).toEqual([entry]);
    expect(await db.table("photos").count()).toBe(0);
  });
});

describe("the version 2 upgrade", () => {
  it("marks every row that existed before it legacy, and nothing written after", async () => {
    db.close();
    await Dexie.delete("tyre-capture");
    const v1 = new Dexie("tyre-capture");
    v1.version(1).stores({ drafts: "key", outbox: "clientUuid, state" });
    await v1.open();
    await v1.table("drafts").put({
      key: "current",
      draft: {
        clientUuid: "d-old",
        vehicleId: "v1",
        fleetNumber: null,
        combinationId: null,
        observedMemberVehicleIds: [],
        taskId: null,
        startedAt: "2026-09-01T06:00:00Z",
        odometerKm: null,
        comment: null,
        defectReport: null,
        positions: {},
        warnings: [],
        absentSpares: [],
      },
    });
    await v1.table("outbox").put({
      clientUuid: "e-old",
      state: "queued",
      payload: {},
      queuedAt: 0,
      attempts: 0,
      nextAttemptAt: 0,
      lastStatus: null,
      lastCode: null,
      lastError: null,
      fleetNumber: null,
    });
    v1.close();

    await db.open();

    const draft = await loadDraft();
    expect(draft?.legacy).toBe(true);
    expect(draft?.driverSubject).toBeNull();
    const rows = await db.table<{ legacy?: boolean }, string>("outbox").toArray();
    expect(rows.map((r) => r.legacy)).toEqual([true]);

    await clearDraft();
    const fresh = await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v2",
      taskId: null,
      startedAt: "2026-09-30T06:00:00Z",
    });
    expect(fresh.legacy).toBe(false);
    expect(fresh.driverSubject).toBe(DRIVER);

    db.close();
    await db.open();
    expect((await loadDraft())?.legacy).toBe(false);
  });

  it("refuses to start a draft with an empty subject", async () => {
    await expect(
      startDraft({
        driverSubject: "",
        vehicleId: "v1",
        taskId: null,
        startedAt: "2026-09-30T06:00:00Z",
      }),
    ).rejects.toThrow(/signed in/);
    expect(await loadDraft()).toBeUndefined();
  });
});
