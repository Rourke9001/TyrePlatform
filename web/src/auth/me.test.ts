import { afterEach, expect, it, vi } from "vitest";

import { SUBJECT_KEY, TENANT_KEY, lastKnownToStartOnMy } from "../api/token";
import { me } from "../test/fixtures";
import { fetchMe } from "./me";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("records the tenant GET /api/me proved", async () => {
  window.localStorage.setItem(SUBJECT_KEY, "oid-a");
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify(me({ tenantId: "t-1" })), { status: 200 })),
    ),
  );
  await fetchMe();
  expect(window.localStorage.getItem(TENANT_KEY)).toBe("t-1");
});

it.each([
  ["a driver", ["CaptureInspection"], true],
  ["somebody who may see the fleet", ["CaptureInspection", "ViewFleet"], false],
])("records whether %s starts on my inspections", async (_, capabilities, onMy) => {
  window.localStorage.setItem(SUBJECT_KEY, "oid-a");
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(new Response(JSON.stringify(me({ capabilities }))))),
  );
  await fetchMe();
  expect(lastKnownToStartOnMy()).toBe(onMy);
});

it("records nothing when the last-known subject changed while the call was in flight", async () => {
  window.localStorage.setItem(SUBJECT_KEY, "oid-a");
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      window.localStorage.removeItem(TENANT_KEY);
      window.localStorage.setItem(SUBJECT_KEY, "oid-b");
      return Promise.resolve(
        new Response(JSON.stringify(me({ tenantId: "t-1" })), { status: 200 }),
      );
    }),
  );
  await fetchMe();
  expect(window.localStorage.getItem(TENANT_KEY)).toBeNull();
});
