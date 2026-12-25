import { useSyncExternalStore } from "react";

export interface StorageFaults {
  readonly unavailable: boolean;
  readonly degraded: boolean;
}

const CLEAR: StorageFaults = { unavailable: false, degraded: false };

let faults: StorageFaults = CLEAR;
const listeners = new Set<() => void>();

function set(next: StorageFaults): void {
  if (next.unavailable === faults.unavailable && next.degraded === faults.degraded) return;
  faults = next;
  listeners.forEach((listen) => listen());
}

export function readStorageFaults(): StorageFaults {
  return faults;
}

export function useStorageFaults(): StorageFaults {
  return useSyncExternalStore(
    (listen) => {
      listeners.add(listen);
      return () => listeners.delete(listen);
    },
    readStorageFaults,
    () => CLEAR,
  );
}

export function draftRead(found: boolean): void {
  set({ unavailable: false, degraded: found ? faults.degraded : false });
}

export function storageRefused(): void {
  set({ ...faults, unavailable: true });
}

export function writeFailed(): void {
  set({ ...faults, degraded: true });
}

export function inspectionEnded(): void {
  set({ ...faults, degraded: false });
}
