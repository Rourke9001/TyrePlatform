import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { ActorContext, type ActorState } from "../auth/actorContext";
import { LOADING_ACTOR, me, signedInAs, signInFailed } from "../test/fixtures";
import {
  formatTenantDayLong,
  tenantHour,
  formatReadAt,
  formatTenantDate,
  formatTenantInstant,
  INVALID_INSTANT,
  tenantDayIso,
  useReadAt,
  useTenantDate,
  useTenantInstant,
} from "./tenantTime";

describe("formatTenantDate", () => {
  const instant = "2026-01-01T23:00:00Z";

  it("renders the tenant's civil date, not the runner's", () => {
    expect(formatTenantDate(instant, "Pacific/Kiritimati")).toBe("02 Jan 2026");
    expect(formatTenantDate(instant, "Pacific/Midway")).toBe("01 Jan 2026");
  });

  it("puts a South African tenant on its own day for an instant captured abroad", () => {
    expect(formatTenantDate("2026-03-14T22:30:00Z", "Africa/Johannesburg")).toBe("15 Mar 2026");
    expect(formatTenantDate("2026-03-14T22:30:00Z", "America/Los_Angeles")).toBe("14 Mar 2026");
  });

  it.each([
    ["west", "Pacific/Midway"],
    ["east", "Africa/Johannesburg"],
  ])("keeps a calendar date in a zone %s of UTC", (_, timeZone) => {
    expect(formatTenantDate("2026-01-05", timeZone)).toBe("05 Jan 2026");
  });

  it("still projects a full ISO instant through the tenant zone, not the date-only path", () => {
    expect(formatTenantDate(instant, "Africa/Johannesburg")).toBe("02 Jan 2026");
  });

  it("accepts a Date as readily as an ISO string", () => {
    expect(formatTenantDate(new Date(instant), "Pacific/Midway")).toEqual(
      formatTenantDate(instant, "Pacific/Midway"),
    );
  });

  it("returns the marker rather than throwing on an unparseable instant", () => {
    expect(formatTenantDate("", "Africa/Johannesburg")).toBe(INVALID_INSTANT);
    expect(formatTenantDate("not-a-date", "Africa/Johannesburg")).toBe(INVALID_INSTANT);
    expect(formatTenantDate(undefined as unknown as string, "Africa/Johannesburg")).toBe(
      INVALID_INSTANT,
    );
    expect(formatTenantDate(new Date("not-a-date"), "Africa/Johannesburg")).toBe(INVALID_INSTANT);
  });

  it("returns the marker rather than throwing on a regex-shaped but invalid calendar date", () => {
    expect(formatTenantDate("2026-13-01", "Africa/Johannesburg")).toBe(INVALID_INSTANT);
  });
});

describe("useTenantDate", () => {
  const instant = "2026-03-14T22:30:00Z";

  const driver = me({
    userId: "u1",
    displayName: "Driver",
    role: "driver",
    capabilities: ["CaptureInspection"],
  });

  function withActor(state: ActorState) {
    return function Wrapper({ children }: { children: ReactNode }) {
      return <ActorContext.Provider value={state}>{children}</ActorContext.Provider>;
    };
  }

  it("renders the tenant's zone once the actor arrives", () => {
    const { result } = renderHook(() => useTenantDate(), {
      wrapper: withActor(signedInAs(driver)),
    });
    expect(result.current(instant)).toBe("15 Mar 2026");
  });

  it("renders plainly in UTC while the actor request is still in flight", () => {
    const { result } = renderHook(() => useTenantDate(), { wrapper: withActor(LOADING_ACTOR) });
    expect(result.current(instant)).toBe("14 Mar 2026");
  });

  it("marks the date provisional once the actor request has errored", () => {
    const { result } = renderHook(() => useTenantDate(), { wrapper: withActor(signInFailed()) });
    expect(result.current(instant)).toBe("14 Mar 2026 (UTC)");
  });

  it("never marks the invalid-instant marker provisional", () => {
    const { result } = renderHook(() => useTenantDate(), { wrapper: withActor(signInFailed()) });
    expect(result.current("not-a-date")).toBe(INVALID_INSTANT);
  });

  it("returns the same callback across re-renders with the same actor", () => {
    const { result, rerender } = renderHook(() => useTenantDate(), {
      wrapper: withActor(signedInAs(driver)),
    });
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });
});

describe("formatTenantInstant", () => {
  it("renders a UTC instant as the tenant's civil date and time", () => {
    expect(formatTenantInstant("2026-09-22T07:10:45.563568Z", "Africa/Johannesburg")).toMatch(
      /^22 Sept? 2026 09:10$/,
    );
  });

  it("renders the same instant on another tenant's day in another zone", () => {
    expect(formatTenantInstant("2026-09-22T07:10:45.563568Z", "Africa/Johannesburg")).toMatch(
      /^22 Sept? 2026 09:10$/,
    );
    expect(formatTenantInstant("2026-09-22T07:10:45.563568Z", "Pacific/Midway")).toMatch(
      /^21 Sept? 2026 20:10$/,
    );
  });

  it("writes midnight as 00:00", () => {
    expect(formatTenantInstant("2026-09-21T22:00:00Z", "Africa/Johannesburg")).toMatch(
      /^22 Sept? 2026 00:00$/,
    );
  });

  it("marks an unparseable instant the same way the date formatter does", () => {
    expect(formatTenantInstant("not a date", "Africa/Johannesburg")).toBe("invalid date");
  });
});

describe("formatReadAt", () => {
  const JHB = "Africa/Johannesburg";
  const at = Date.UTC(2026, 11, 28, 21, 52);

  it("gives the time alone on the tenant's own day", () => {
    expect(formatReadAt(at, Date.UTC(2026, 11, 28, 21, 59), JHB)).toBe("at 23:52");
  });

  it("adds the day once the tenant's midnight has passed, while UTC still has the day before", () => {
    expect(formatReadAt(at, Date.UTC(2026, 11, 28, 22, 1), JHB)).toBe("at 23:52 on 28 Dec 2026");
    expect(formatReadAt(at, Date.UTC(2026, 11, 28, 22, 1), "UTC")).toBe("at 21:52");
  });

  it("says UTC when nobody's timezone could be read", () => {
    const { result } = renderHook(() => useReadAt(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <ActorContext.Provider value={signInFailed()}>{children}</ActorContext.Provider>
      ),
    });
    expect(result.current(at, at)).toBe("at 21:52 (UTC)");
  });
});

describe("useTenantInstant", () => {
  const instant = "2026-09-22T07:10:45.563568Z";

  const driver = me({
    userId: "u1",
    displayName: "Driver",
    role: "driver",
    capabilities: ["CaptureInspection"],
  });

  function withActor(state: ActorState) {
    return function Wrapper({ children }: { children: ReactNode }) {
      return <ActorContext.Provider value={state}>{children}</ActorContext.Provider>;
    };
  }

  it("renders the tenant's zone once the actor arrives", () => {
    const { result } = renderHook(() => useTenantInstant(), {
      wrapper: withActor(signedInAs(driver)),
    });
    expect(result.current(instant)).toMatch(/^22 Sept? 2026 09:10$/);
  });

  it("renders a tenant west of UTC on its own day", () => {
    const west = me({ ...driver, timezone: "Pacific/Midway" });
    const { result } = renderHook(() => useTenantInstant(), {
      wrapper: withActor(signedInAs(west)),
    });
    expect(result.current(instant)).toMatch(/^21 Sept? 2026 20:10$/);
  });

  it("marks the instant provisional once the actor request has errored", () => {
    const { result } = renderHook(() => useTenantInstant(), { wrapper: withActor(signInFailed()) });
    expect(result.current(instant)).toMatch(/^22 Sept? 2026 07:10 \(UTC\)$/);
  });

  it("never marks the invalid-instant marker provisional", () => {
    const { result } = renderHook(() => useTenantInstant(), { wrapper: withActor(signInFailed()) });
    expect(result.current("not-a-date")).toBe(INVALID_INSTANT);
  });
});

describe("tenantDayIso", () => {
  it("names the tenant's day, not UTC's or the runner's", () => {
    const at = Date.UTC(2026, 10, 24, 23, 30);
    expect(tenantDayIso(at, "Africa/Johannesburg")).toBe("2026-11-25");
    expect(tenantDayIso(at, "UTC")).toBe("2026-11-24");
    expect(tenantDayIso(at, "Pacific/Niue")).toBe("2026-11-24");
  });
});

describe("Today's day and hour", () => {
  const JHB = "Africa/Johannesburg";

  it("writes the tenant's day in full", () => {
    expect(formatTenantDayLong(Date.UTC(2026, 11, 10, 8), JHB)).toBe("Thursday 10 December");
    expect(formatTenantDayLong(Date.UTC(2026, 11, 10, 22, 30), JHB)).toBe("Friday 11 December");
  });

  it("reads the hour on the tenant's clock", () => {
    expect(tenantHour(Date.UTC(2026, 11, 10, 9, 59), JHB)).toBe(11);
    expect(tenantHour(Date.UTC(2026, 11, 10, 10, 0), JHB)).toBe(12);
    expect(tenantHour(Date.UTC(2026, 11, 10, 15, 59), JHB)).toBe(17);
    expect(tenantHour(Date.UTC(2026, 11, 10, 16, 0), JHB)).toBe(18);
    expect(tenantHour(Date.UTC(2026, 11, 10, 22, 0), JHB)).toBe(0);
  });
});
