import { onlineManager } from "@tanstack/react-query";
import { vi } from "vitest";

export async function withoutSignal(act: () => Promise<void>): Promise<void> {
  onlineManager.setOnline(false);
  try {
    await act();
  } finally {
    onlineManager.setOnline(true);
  }
}

export async function offTheNetwork(act: () => Promise<void>): Promise<void> {
  const answers = globalThis.fetch;
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  await withoutSignal(() => act().finally(() => vi.stubGlobal("fetch", answers)));
}
