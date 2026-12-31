import { act, renderHook } from "@testing-library/react";
import { onlineManager } from "@tanstack/react-query";
import { afterEach, describe, expect, it } from "vitest";

import { TimedOut } from "./deadline";
import { useFailure, useFailures } from "./useFailure";

const lost = new TypeError("Failed to fetch");
const underWay = { error: null, failureReason: lost };

afterEach(() => onlineManager.setOnline(true));

describe("useFailure", () => {
  it("says a lost request as soon as the signal goes, though the read itself does not change", () => {
    const { result } = renderHook(() => useFailure(underWay));
    expect(result.current).toBeNull();
    act(() => onlineManager.setOnline(false));
    expect(result.current).toBe(lost);
    act(() => onlineManager.setOnline(true));
    expect(result.current).toBeNull();
  });

  it("answers for each read of a list", () => {
    const cutOff = new TimedOut("request");
    const boom = new Error("boom");
    const { result } = renderHook(() =>
      useFailures([
        underWay,
        { error: null, failureReason: cutOff },
        { error: boom, failureReason: null },
        { error: null, failureReason: null },
      ]),
    );
    expect(result.current).toEqual([null, cutOff, boom, null]);
  });
});
