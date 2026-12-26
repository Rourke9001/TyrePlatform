import { afterEach, describe, expect, it, vi } from "vitest";

import { getDevActorId, getDevTenantId, setDevActorId, setDevTenantId } from "./devTenant";

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each([
  ["tenant", getDevTenantId, setDevTenantId, "VITE_DEV_TENANT_ID"],
  ["actor", getDevActorId, setDevActorId, "VITE_DEV_USER_ID"],
] as const)("the dev %s", (_, get, set, variable) => {
  it("is the stored one, then the environment's, then none", () => {
    vi.stubEnv(variable, undefined);
    expect(get()).toBeNull();
    vi.stubEnv(variable, "from-env");
    expect(get()).toBe("from-env");
    set("chosen");
    expect(get()).toBe("chosen");
  });

  it("is the environment's when storage refuses access", () => {
    vi.stubEnv(variable, "from-env");
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    expect(get()).toBe("from-env");
  });
});
