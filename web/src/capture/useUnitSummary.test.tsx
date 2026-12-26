import { act, renderHook, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { captureContext } from "../test/fixtures";
import * as draftStore from "./draft";
import { clearDraft, db, loadDraft, startDraft, type Draft } from "./draft";
import { useUnitSummary } from "./useUnitSummary";

const horse = captureContext();
const link = captureContext({
  vehicleId: "a",
  fleetNumber: "LINK-A",
  positions: horse.positions.map((p) => ({ ...p, vehicleId: "a" })),
});

beforeEach(async () => {
  await db.open();
  await clearDraft();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await clearDraft();
});

function useHarness(initial: Draft) {
  const [draft, setDraft] = useState<Draft | null>(initial);
  useUnitSummary([horse, link], draft, setDraft);
  return { draft, setDraft };
}

describe("useUnitSummary", () => {
  it("writes each unit's position count once", async () => {
    const draft = await startDraft({
      driverSubject: "oid-driver-1",
      vehicleId: horse.vehicleId,
      taskId: null,
      startedAt: "2026-12-10T06:00:00Z",
    });
    const save = vi.spyOn(draftStore, "saveUnits");
    const { result, rerender } = renderHook(() => useHarness(draft));
    const want = [
      {
        vehicleId: horse.vehicleId,
        fleetNumber: horse.fleetNumber,
        positions: horse.positions.length,
      },
      { vehicleId: "a", fleetNumber: "LINK-A", positions: link.positions.length },
    ];
    await waitFor(() => expect(result.current.draft?.units).toEqual(want));
    rerender();
    expect(save).toHaveBeenCalledOnce();
    expect((await loadDraft())?.units).toEqual(want);
  });

  it("leaves the spare out of the count when the tenant does not capture spares", async () => {
    const [running] = horse.positions;
    const noSpares = captureContext({
      positions: [running, { ...running, id: "s1", sequence: 99, isSpare: true }],
      config: { ...horse.config, captureSpares: false },
    });
    const draft = await startDraft({
      driverSubject: "oid-driver-1",
      vehicleId: horse.vehicleId,
      taskId: null,
      startedAt: "2026-12-10T06:00:00Z",
    });
    const { result } = renderHook(() => {
      const [held, setHeld] = useState<Draft | null>(draft);
      useUnitSummary([noSpares], held, setHeld);
      return held;
    });
    await waitFor(() => expect(result.current?.units?.map((u) => u.positions)).toEqual([1]));
  });

  it("writes the summary again for a new draft after a discard", async () => {
    const start = () =>
      startDraft({
        driverSubject: "oid-driver-1",
        vehicleId: horse.vehicleId,
        taskId: null,
        startedAt: "2026-12-10T06:00:00Z",
      });
    const first = await start();
    const save = vi.spyOn(draftStore, "saveUnits");
    const { result } = renderHook(() => useHarness(first));
    await waitFor(() => expect(result.current.draft?.units).not.toBeNull());
    act(() => result.current.setDraft(null));
    await clearDraft();
    const second = await start();
    act(() => result.current.setDraft(second));
    await waitFor(() => expect(result.current.draft?.units).not.toBeNull(), { timeout: 2000 });
    expect(save).toHaveBeenCalledTimes(2);
    expect((await loadDraft())?.units).toEqual(result.current.draft?.units);
  });

  it("keeps a position saved while the summary was being written", async () => {
    const draft = await startDraft({
      driverSubject: "oid-driver-1",
      vehicleId: horse.vehicleId,
      taskId: null,
      startedAt: "2026-12-10T06:00:00Z",
    });
    let release: () => void = () => undefined;
    vi.spyOn(draftStore, "saveUnits").mockReturnValue(
      new Promise<void>((resolve) => (release = resolve)),
    );
    const { result } = renderHook(() => useHarness(draft));
    const typed = { ...draft, comment: "typed while pending" };
    act(() => result.current.setDraft(typed));
    release();
    await waitFor(() => expect(result.current.draft?.units).not.toBeNull());
    expect(result.current.draft?.comment).toBe("typed while pending");
  });
});
