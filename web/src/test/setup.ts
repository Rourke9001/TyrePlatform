import { afterEach, beforeEach, vi } from "vitest";
import { cleanup, configure } from "@testing-library/react";

import { draftRead } from "../capture/storageFaults";

configure({ asyncUtilTimeout: 5000 });

import "fake-indexeddb/auto";

import "@testing-library/jest-dom/vitest";

// Testing Library advances fake timers only when a jest global exists, so
// without this userEvent hangs under vi.useFakeTimers().
interface JestShim {
  advanceTimersByTime: (ms: number) => void;
}
(globalThis as typeof globalThis & { jest?: JestShim }).jest ??= {
  advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms),
};

afterEach(() => {
  cleanup();
  draftRead(false);
});
beforeEach(() => {
  draftRead(false);
});

import { TestMediaQueryList } from "./media";
if (typeof window !== "undefined") {
  (window as { matchMedia?: Window["matchMedia"] }).matchMedia ??= (query) =>
    new TestMediaQueryList(query, false);
}

if (typeof Element !== "undefined") {
  const proto = Element.prototype as unknown as {
    hasPointerCapture?: Element["hasPointerCapture"];
    releasePointerCapture?: Element["releasePointerCapture"];
    scrollIntoView?: Element["scrollIntoView"];
  };
  proto.hasPointerCapture ??= () => false;
  proto.releasePointerCapture ??= () => undefined;
  proto.scrollIntoView ??= () => undefined;
}
