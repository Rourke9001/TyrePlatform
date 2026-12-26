import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../api/apiError";
import { ActorContext } from "../auth/actorContext";
import { signedInAs, testQueryClient } from "../test/fixtures";
import type { CaptureContext } from "./captureContext";
import {
  captureContextKey,
  currentContextQuery,
  fetchCaptureContext,
  useCaptureContext,
} from "./captureContext";
import { useRigComposition } from "./useRigComposition";

const body: CaptureContext = {
  vehicleId: "11111111-1111-1111-1111-111111111111",
  fleetNumber: "BAC039SP",
  registration: "BAC039SP",
  unitKind: "HORSE",
  lastOdometerKm: 412180,
  lastOdometerAt: "2026-08-19T06:00:00Z",
  combination: null,
  positions: [
    {
      id: "22222222-2222-2222-2222-222222222222",
      vehicleId: "11111111-1111-1111-1111-111111111111",
      code: "1",
      sequence: 1,
      axleClass: "STEER",
      axleType: "FIXED",
      side: "LEFT",
      axleNumber: 1,
      isSpare: false,
      unitLabel: "Horse",
      tyreId: "33333333-3333-3333-3333-333333333333",
      tyreCode: "BAC-04217",
      previousGoverningMm: 12.0,
      previousReadingAt: "2026-07-23T06:00:00Z",
      fitmentSincePrevious: false,
      targetKpa: 800,
      warnUnderPct: 10,
      criticalUnderPct: 20,
      warnOverPct: 10,
      criticalOverPct: 20,
    },
  ],
  config: {
    treadReadingCount: 3,
    treadGranularityMm: 1.0,
    widthSpreadWarnMm: 4,
    wearRateAlertMultiple: 3,
    removalThresholdMm: 4.0,
    captureSpares: true,
  },
  cohortWearRateMmPerMonth: { "STEER:FIXED": 0.82 },
};

afterEach(() => {
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

describe("fetchCaptureContext", () => {
  it("reads the whole capture context in one request", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve(body),
    });
    vi.stubGlobal("fetch", fetchMock);

    const ctx = await fetchCaptureContext(body.vehicleId);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(`/api/capture/vehicles/${body.vehicleId}`);
    expect(ctx.positions).toHaveLength(1);
    expect(ctx.config.removalThresholdMm).toBe(4.0);
    expect(ctx.cohortWearRateMmPerMonth["STEER:FIXED"]).toBe(0.82);
  });

  it("carries startedAt only when it is given", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await fetchCaptureContext("v1");
    await fetchCaptureContext("v1", "2026-10-22T06:00:00.000Z");

    expect(fetchMock.mock.calls[0][0]).toBe("/api/capture/vehicles/v1");
    expect(fetchMock.mock.calls[1][0]).toBe(
      "/api/capture/vehicles/v1?startedAt=2026-10-22T06%3A00%3A00.000Z",
    );
  });

  it("writes no part of the reference data to device storage", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, status: 200, json: () => Promise.resolve(body) }),
    );

    await fetchCaptureContext(body.vehicleId);

    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it.each([0.25, 2, null])(
    "fails the read when the tread step is %s",
    async (treadGranularityMm) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(() =>
          Promise.resolve(
            Response.json({ ...body, config: { ...body.config, treadGranularityMm } }),
          ),
        ),
      );

      await expect(fetchCaptureContext(body.vehicleId)).rejects.toThrow(/tread step/);
    },
  );

  it("surfaces a refusal without guessing why", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 403,
        json: () => Promise.resolve({}),
        text: () => Promise.resolve(JSON.stringify({})),
      }),
    );

    await expect(fetchCaptureContext(body.vehicleId)).rejects.toThrow(/403/);
  });
});

describe("captureContextKey", () => {
  it("differs with and without a startedAt, and only then", () => {
    const atNow = captureContextKey("v1");
    expect(captureContextKey("v1", undefined)).toEqual(atNow);
    expect(captureContextKey("v1", "2026-10-22T06:00:00.000Z")).not.toEqual(atNow);
  });
});

describe("currentContextQuery retry", () => {
  it("does not retry a 401 or a 403 but retries a network failure", () => {
    const { retry } = currentContextQuery(testQueryClient(), "v1", "UTC");
    expect(retry(0, new ApiError(401, "x"))).toBe(false);
    expect(retry(0, new ApiError(403, "x"))).toBe(false);
    expect(retry(0, new TypeError("Failed to fetch"))).toBe(true);
    expect(retry(3, new TypeError("Failed to fetch"))).toBe(false);
  });

  it("does not retry the latched store's 503 but retries any other 503", () => {
    const { retry } = currentContextQuery(testQueryClient(), "v1", "UTC");
    expect(retry(0, new ApiError(503, "x", "auth_unavailable"))).toBe(false);
    expect(retry(0, new ApiError(503, "x"))).toBe(true);
  });
});

describe("useCaptureContext's cache", () => {
  afterEach(() => vi.useRealTimers());

  async function mount(startedAt?: string) {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, status: 200, json: () => Promise.resolve(body) }),
    );
    const client = testQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children);
    const hook = renderHook(() => useCaptureContext(body.vehicleId, startedAt), { wrapper });
    await waitFor(() => expect(hook.result.current.isSuccess).toBe(true));
    return { client, ...hook };
  }

  it("holds the context for the tab's life", async () => {
    const { client } = await mount();
    const query = client
      .getQueryCache()
      .find({ queryKey: captureContextKey(body.vehicleId), exact: true });
    expect(query?.options.gcTime).toBe(Infinity);
  });

  it("is fresh for the day it was fetched on and stale on the next", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-08-27T06:00:00Z"));
    const { result, rerender } = await mount();

    vi.setSystemTime(new Date("2026-08-27T23:30:00Z"));
    rerender();
    expect(result.current.isStale).toBe(false);

    vi.setSystemTime(new Date("2026-08-28T00:30:00Z"));
    rerender();
    expect(result.current.isStale).toBe(true);
  });

  it.each([
    ["east of UTC", "Pacific/Kiritimati", "2026-08-28T09:59:00Z", "2026-08-28T10:01:00Z"],
    ["west of UTC", "Pacific/Midway", "2026-08-28T10:59:00Z", "2026-08-28T11:01:00Z"],
  ])(
    "goes out of date at the midnight of a fleet %s and not at midnight UTC, for a truck and the trailer on its rig",
    async (_, timezone, before, after) => {
      const ids = ["v1", "v2"];
      const truck: CaptureContext = {
        ...body,
        vehicleId: "v1",
        combination: {
          id: "rig1",
          members: ids.map((vehicleId, i) => ({
            vehicleId,
            fleetNumber: vehicleId,
            sequence: i + 1,
            descriptor: null,
          })),
        },
      };
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-08-27T23:30:00Z"));
      vi.stubGlobal(
        "fetch",
        vi.fn((url: string) =>
          Promise.resolve(Response.json(url.endsWith("v1") ? truck : { ...body, vehicleId: "v2" })),
        ),
      );
      const client = testQueryClient();
      const signedIn = signedInAs({ timezone });
      const { rerender } = renderHook(
        () => {
          const motive = useCaptureContext("v1").data;
          useRigComposition({
            motive,
            vehicleId: "v1",
            draftLoaded: false,
            attachedIds: ids,
            setAttachedIds: vi.fn(),
            resumedStartedAt: undefined,
            holding: false,
            draftStartedAt: undefined,
            draftCombinationId: undefined,
          });
        },
        {
          wrapper: ({ children }: { children: ReactNode }) =>
            createElement(
              ActorContext.Provider,
              { value: signedIn },
              createElement(QueryClientProvider, { client }, children),
            ),
        },
      );
      const cached = (id: string) =>
        client.getQueryCache().find({ queryKey: captureContextKey(id) });
      await waitFor(() => expect(cached("v2")?.state.status).toBe("success"));

      vi.setSystemTime(new Date(before));
      rerender();
      expect(ids.map((id) => cached(id)?.isStale())).toEqual([false, false]);

      vi.setSystemTime(new Date(after));
      rerender();
      expect(ids.map((id) => cached(id)?.isStale())).toEqual([true, true]);
    },
  );

  it("never goes stale through a draft's window", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-08-27T06:00:00Z"));
    const { result, rerender } = await mount("2026-08-27T05:00:00Z");

    vi.setSystemTime(new Date("2026-08-29T06:00:00Z"));
    rerender();
    expect(result.current.isStale).toBe(false);
  });
});

const manifest = import.meta.glob<string>("/package.json", {
  query: "?raw",
  import: "default",
  eager: true,
});
const sources = import.meta.glob<string>(
  ["/src/**/*.{ts,tsx}", "!/src/**/*.test.{ts,tsx}", "!/src/test/**"],
  { query: "?raw", import: "default", eager: true },
);

describe("the capture query cache at rest (TYRE-129)", () => {
  it("installs no TanStack persister package", () => {
    const pkg = JSON.parse(manifest["/package.json"]) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const installed = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    expect(installed).toContain("@tanstack/react-query");
    expect(installed.filter((name) => /^@tanstack\/.*persist/.test(name))).toEqual([]);
  });

  it("wires no persister into any source file", () => {
    expect(Object.keys(sources)).toContain("/src/capture/captureContext.ts");
    const wired = Object.entries(sources)
      .filter(([, text]) =>
        /persistQueryClient|PersistQueryClientProvider|@tanstack\/[\w-]*persist|createSyncStoragePersister|createAsyncStoragePersister/.test(
          text,
        ),
      )
      .map(([file]) => file);
    expect(wired).toEqual([]);
  });
});
