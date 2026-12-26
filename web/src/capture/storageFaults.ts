import { useSyncExternalStore } from "react";

export interface StorageFaults {
  readonly cannotStart: boolean;
  readonly unsavedWrite: boolean;
}

const CLEAR: StorageFaults = { cannotStart: false, unsavedWrite: false };

let faults: StorageFaults = CLEAR;
const listeners = new Set<() => void>();

function set(next: StorageFaults): void {
  if (next.cannotStart === faults.cannotStart && next.unsavedWrite === faults.unsavedWrite) return;
  faults = next;
  listeners.forEach((listen) => listen());
}

export function resetStorageFaults(): void {
  set(CLEAR);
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
  set({ cannotStart: false, unsavedWrite: found ? faults.unsavedWrite : false });
}

export function storageRefused(): void {
  set({ ...faults, cannotStart: true });
}

export function writeFailed(): void {
  set({ ...faults, unsavedWrite: true });
}

export function inspectionEnded(): void {
  set({ ...faults, unsavedWrite: false });
}
