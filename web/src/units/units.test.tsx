import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { ActorContext, type ActorState } from "../auth/actorContext";
import { signedInAs, signInFailed } from "../test/fixtures";
import { unitLabels, useUnitLabels } from "./units";

const metric = { pressure: "kPa", distance: "km", distanceLongName: "kilometres" };

describe("unitLabels", () => {
  it("labels the tenant's metric codes", () => {
    expect(unitLabels("KPA", "KM")).toEqual(metric);
  });
  it("echoes a code it does not know", () => {
    expect(unitLabels("XKPA", "XKM")).toEqual({
      pressure: "XKPA",
      distance: "XKM",
      distanceLongName: "XKM",
    });
  });
  it("reads absent codes as metric", () => {
    expect(unitLabels(undefined, undefined)).toEqual(metric);
  });
});

describe("useUnitLabels", () => {
  function withActor(state: ActorState) {
    return function Wrapper({ children }: { children: ReactNode }) {
      return <ActorContext.Provider value={state}>{children}</ActorContext.Provider>;
    };
  }

  it("is metric with no actor", () => {
    const { result } = renderHook(() => useUnitLabels(), { wrapper: withActor(signInFailed()) });
    expect(result.current).toEqual(metric);
  });

  it("follows the actor's tenant", () => {
    const { result } = renderHook(() => useUnitLabels(), {
      wrapper: withActor(signedInAs({ pressureUnit: "XKPA", distanceUnit: "XKM" })),
    });
    expect(result.current.pressure).toBe("XKPA");
    expect(result.current.distance).toBe("XKM");
  });
});
