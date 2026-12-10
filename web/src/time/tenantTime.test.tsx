import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { ActorContext } from "../auth/actorContext";
import type { Me } from "../auth/me";
import { me } from "../test/fixtures";
import {
  formatTenantDayLong,
  tenantHour,
  formatTenantDate,
  formatTenantInstant,
  INVALID_INSTANT,
  tenantDateFormatter,
  tenantDayIso,
  useTenantDate,
  useTenantInstant,
} from "./tenantTime";

// A fixed instant in two zones 25 hours apart. Their civil dates can never
// agree, so this asserts the zone is honoured no matter where it runs, which
// is the whole point of the rule (rule 6, FR-TEN-005).
describe("formatTenantDate", () => {
  const instant = "2026-01-01T23:00:00Z";

  // Exact strings, not toContain: "2026" contains "02", so a substring
  // assertion on the day could never fail (docs/lessons.md, 20 Aug).
  it("renders the tenant's civil date, not the runner's", () => {
    expect(formatTenantDate(instant, "Pacific/Kiritimati")).toBe("02 Jan 2026");
    expect(formatTenantDate(instant, "Pacific/Midway")).toBe("01 Jan 2026");
  });

  it("puts a South African tenant on its own day for an instant captured abroad", () => {
    // 22:30 UTC is already the next day in Johannesburg (UTC+2).
    expect(formatTenantDate("2026-03-14T22:30:00Z", "Africa/Johannesburg")).toBe("15 Mar 2026");
    expect(formatTenantDate("2026-03-14T22:30:00Z", "America/Los_Angeles")).toBe("14 Mar 2026");
  });

  // Pinned against Pacific/Midway (UTC-11), where projecting the instant
  // loses a day; formatTenantDate's own comment says why a calendar date is
  // formatted in UTC instead.
  it("formats a bare YYYY-MM-DD date in the date itself, not the instant UTC midnight becomes in the zone", () => {
    expect(formatTenantDate("2026-01-05", "Pacific/Midway")).toBe("05 Jan 2026");
  });

  // The pilot tenant's +02:00 zone rolls a UTC-midnight instant forward, the
  // opposite direction to Midway's. Both are pinned so the date-only branch is
  // proven for each direction, not one.
  it("keeps the pilot tenant's zone correct for a calendar date", () => {
    expect(formatTenantDate("2026-01-05", "Africa/Johannesburg")).toBe("05 Jan 2026");
  });

  // A full ISO instant must still take the zone-projecting path, not the
  // date-only regex branch; restated with the module's top-level `instant`
  // fixture so a too-broad regex fails here even if it agreed with the case
  // above by luck.
  it("still projects a full ISO instant through the tenant zone, not the date-only path", () => {
    expect(formatTenantDate(instant, "Africa/Johannesburg")).toBe("02 Jan 2026");
  });

  it("accepts a Date as readily as an ISO string", () => {
    expect(formatTenantDate(new Date(instant), "Pacific/Midway")).toEqual(
      formatTenantDate(instant, "Pacific/Midway"),
    );
  });

  // The server is the authority over the wire, and
  // Intl.DateTimeFormat.format() raises RangeError on an invalid Date. A
  // throw here unwinds DriverHome's map to a blank screen (TYRE-95), so a
  // bad instant must come back as a marker, never an exception.
  it("returns the marker rather than throwing on an unparseable instant", () => {
    expect(formatTenantDate("", "Africa/Johannesburg")).toBe(INVALID_INSTANT);
    expect(formatTenantDate("not-a-date", "Africa/Johannesburg")).toBe(INVALID_INSTANT);
    // The type says string, the wire may disagree; the cast is the test's
    // way of being the misbehaving server.
    expect(formatTenantDate(undefined as unknown as string, "Africa/Johannesburg")).toBe(
      INVALID_INSTANT,
    );
    expect(formatTenantDate(new Date("not-a-date"), "Africa/Johannesburg")).toBe(INVALID_INSTANT);
  });

  // The date-only branch's regex shapes the string (four digits, two, two)
  // but does not validate calendar semantics. "2026-13-01" matches it and
  // is not a real date. Same failure mode as the instant branch above, same
  // fix: the marker, not a thrown RangeError.
  it("returns the marker rather than throwing on a regex-shaped but invalid calendar date", () => {
    expect(formatTenantDate("2026-13-01", "Africa/Johannesburg")).toBe(INVALID_INSTANT);
  });
});

// The cache is keyed per zone (tenantDateFormatter's own comment says why);
// the assertion that matters is that a wrong key would render every tenant
// in the first tenant's zone, not the construction cost saved.
describe("tenantDateFormatter", () => {
  const instant = "2026-01-01T23:00:00Z";

  it("returns the same instance for the same zone", () => {
    expect(tenantDateFormatter("Pacific/Kiritimati")).toBe(
      tenantDateFormatter("Pacific/Kiritimati"),
    );
  });

  it("gives a different zone its own formatter, formatting in that zone", () => {
    const kiritimati = tenantDateFormatter("Pacific/Kiritimati");
    const midway = tenantDateFormatter("Pacific/Midway");
    expect(midway).not.toBe(kiritimati);
    // The two zones are 25 hours apart, so their civil dates can never agree.
    expect(formatTenantDate(instant, "Pacific/Kiritimati")).toBe("02 Jan 2026");
    expect(formatTenantDate(instant, "Pacific/Midway")).toBe("01 Jan 2026");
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

  function withActor(actor: Me | null, settled: boolean) {
    return function Wrapper({ children }: { children: ReactNode }) {
      return <ActorContext.Provider value={{ actor, settled }}>{children}</ActorContext.Provider>;
    };
  }

  it("renders the tenant's zone once the actor arrives", () => {
    const { result } = renderHook(() => useTenantDate(), { wrapper: withActor(driver, true) });
    expect(result.current(instant)).toBe("15 Mar 2026");
  });

  // An accepted trade-off: the in-flight fallback renders plainly, so the
  // driver's landing screen is never gated on the /api/me round-trip.
  it("renders plainly in UTC while the actor request is still in flight", () => {
    const { result } = renderHook(() => useTenantDate(), { wrapper: withActor(null, false) });
    expect(result.current(instant)).toBe("14 Mar 2026");
  });

  // Staging 401s everyone until TYRE-2 (TYRE-95): when /api/me has failed
  // the UTC fallback never lifts, so the date must say it is provisional
  // rather than read a day out with full confidence.
  it("marks the date provisional once the actor request has errored", () => {
    const { result } = renderHook(() => useTenantDate(), { wrapper: withActor(null, true) });
    expect(result.current(instant)).toBe("14 Mar 2026 (UTC)");
  });

  it("never marks the invalid-instant marker provisional", () => {
    const { result } = renderHook(() => useTenantDate(), { wrapper: withActor(null, true) });
    expect(result.current("not-a-date")).toBe(INVALID_INSTANT);
  });

  // The identity matters, not just the output: a child that takes the
  // formatter as a prop can only memoise on it if re-renders with the same
  // actor state hand back the same function.
  it("returns the same callback across re-renders with the same actor", () => {
    const { result, rerender } = renderHook(() => useTenantDate(), {
      wrapper: withActor(driver, true),
    });
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });
});

describe("formatTenantInstant", () => {
  // Africa/Johannesburg is UTC+2 with no daylight time: 07:10Z is 09:10.
  // The wire's asAt carries six fractional digits (Go's time.Time).
  it("renders a UTC instant as the tenant's civil date and time", () => {
    expect(formatTenantInstant("2026-09-22T07:10:45.563568Z", "Africa/Johannesburg")).toMatch(
      /^22 Sept? 2026 09:10$/,
    );
  });

  // Rule 6: the same instant in a zone eleven hours west of UTC is the
  // previous day, so neither the runner's zone nor the first zone the
  // cache met can pass for the tenant's.
  it("renders the same instant on another tenant's day in another zone", () => {
    expect(formatTenantInstant("2026-09-22T07:10:45.563568Z", "Africa/Johannesburg")).toMatch(
      /^22 Sept? 2026 09:10$/,
    );
    expect(formatTenantInstant("2026-09-22T07:10:45.563568Z", "Pacific/Midway")).toMatch(
      /^21 Sept? 2026 20:10$/,
    );
  });

  // hourCycle h23: some ICU builds write midnight as "24:00" under hour12.
  it("writes midnight as 00:00", () => {
    expect(formatTenantInstant("2026-09-21T22:00:00Z", "Africa/Johannesburg")).toMatch(
      /^22 Sept? 2026 00:00$/,
    );
  });

  it("marks an unparseable instant the same way the date formatter does", () => {
    expect(formatTenantInstant("not a date", "Africa/Johannesburg")).toBe("invalid date");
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

  function withActor(actor: Me | null, settled: boolean) {
    return function Wrapper({ children }: { children: ReactNode }) {
      return <ActorContext.Provider value={{ actor, settled }}>{children}</ActorContext.Provider>;
    };
  }

  it("renders the tenant's zone once the actor arrives", () => {
    const { result } = renderHook(() => useTenantInstant(), { wrapper: withActor(driver, true) });
    expect(result.current(instant)).toMatch(/^22 Sept? 2026 09:10$/);
  });

  it("renders a tenant west of UTC on its own day", () => {
    const west = me({ ...driver, timezone: "Pacific/Midway" });
    const { result } = renderHook(() => useTenantInstant(), { wrapper: withActor(west, true) });
    expect(result.current(instant)).toMatch(/^21 Sept? 2026 20:10$/);
  });

  // Staging 401s everyone until TYRE-2 (TYRE-95): when /api/me has failed
  // the UTC fallback never lifts, so the instant must say it is provisional
  // rather than read the time out with full confidence.
  it("marks the instant provisional once the actor request has errored", () => {
    const { result } = renderHook(() => useTenantInstant(), { wrapper: withActor(null, true) });
    expect(result.current(instant)).toMatch(/^22 Sept? 2026 07:10 \(UTC\)$/);
  });

  it("never marks the invalid-instant marker provisional", () => {
    const { result } = renderHook(() => useTenantInstant(), { wrapper: withActor(null, true) });
    expect(result.current("not-a-date")).toBe(INVALID_INSTANT);
  });
});

// The day a form calls today, in the tenant's zone, as the YYYY-MM-DD an
// occurredOn carries (rule 6): 23:30 UTC is already tomorrow in Johannesburg.
describe("tenantDayIso", () => {
  it("names the tenant's day, not UTC's or the runner's", () => {
    const at = Date.UTC(2026, 10, 24, 23, 30);
    expect(tenantDayIso(at, "Africa/Johannesburg")).toBe("2026-11-25");
    expect(tenantDayIso(at, "UTC")).toBe("2026-11-24");
    expect(tenantDayIso(at, "Pacific/Niue")).toBe("2026-11-24");
  });
});

// TYRE-448 (spec D7): Today's eyebrow and greeting read the tenant's day and
// hour, never the phone's (rule 6; Review Focus 5).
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
