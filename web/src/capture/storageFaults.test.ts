import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  draftRead,
  inspectionEnded,
  readStorageFaults,
  storageRefused,
  useStorageFaults,
  writeFailed,
} from "./storageFaults";

describe("the storage faults (TYRE-339)", () => {
  it("holds both faults at once", () => {
    storageRefused();
    writeFailed();
    expect(readStorageFaults()).toEqual({ cannotStart: true, unsavedWrite: true });
  });

  it("lets an inspection start on a read that succeeds, and forgets an unsaved write only when that read finds no draft", () => {
    storageRefused();
    writeFailed();
    draftRead(true);
    expect(readStorageFaults()).toEqual({ cannotStart: false, unsavedWrite: true });
    draftRead(false);
    expect(readStorageFaults()).toEqual({ cannotStart: false, unsavedWrite: false });
  });

  it("forgets an unsaved write when the inspection ends, and still refuses a start", () => {
    storageRefused();
    writeFailed();
    inspectionEnded();
    expect(readStorageFaults()).toEqual({ cannotStart: true, unsavedWrite: false });
  });

  it("keeps one snapshot while nothing changes, and renders a change", () => {
    const { result } = renderHook(() => useStorageFaults());
    const first = result.current;
    act(() => draftRead(false));
    expect(result.current).toBe(first);
    act(() => writeFailed());
    expect(result.current).toEqual({ cannotStart: false, unsavedWrite: true });
  });
});
