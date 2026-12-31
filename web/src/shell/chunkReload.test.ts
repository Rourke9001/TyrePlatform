import { describe, expect, it } from "vitest";

import { mayReloadNow } from "./chunkReload";

function fakeStorage(): Pick<Storage, "getItem" | "setItem"> {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

describe("mayReloadNow", () => {
  it("says yes the first time, and stamps the storage", () => {
    const storage = fakeStorage();
    expect(mayReloadNow(storage, 1_000)).toBe(true);
    expect(storage.getItem("chunkReloadAt")).toBe("1000");
  });

  it("says no a second time inside the guard window", () => {
    const storage = fakeStorage();
    mayReloadNow(storage, 1_000);
    expect(mayReloadNow(storage, 1_000 + 9_999)).toBe(false);
    expect(storage.getItem("chunkReloadAt")).toBe("1000");
  });

  it("says yes again once the guard window has passed", () => {
    const storage = fakeStorage();
    mayReloadNow(storage, 1_000);
    expect(mayReloadNow(storage, 1_000 + 10_000)).toBe(true);
    expect(storage.getItem("chunkReloadAt")).toBe("11000");
  });

  it("says yes when the last stamp is in the future", () => {
    const storage = fakeStorage();
    storage.setItem("chunkReloadAt", String(1_000_000 + 3_600_000));
    expect(mayReloadNow(storage, 1_000_000)).toBe(true);
  });

  it("says no when the storage throws", () => {
    const blocked = () => {
      throw new Error("blocked");
    };
    expect(mayReloadNow({ getItem: blocked, setItem: blocked }, 1_000)).toBe(false);
  });

  it("says no when window.sessionStorage itself throws", () => {
    const original = Object.getOwnPropertyDescriptor(window, "sessionStorage");
    Object.defineProperty(window, "sessionStorage", {
      configurable: true,
      get() {
        throw new DOMException("blocked", "SecurityError");
      },
    });
    try {
      expect(mayReloadNow()).toBe(false);
    } finally {
      if (original) Object.defineProperty(window, "sessionStorage", original);
    }
  });
});
