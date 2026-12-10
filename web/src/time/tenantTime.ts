import { useCallback, useState } from "react";

import { useActor, useActorSettled } from "../auth/actorContext";

// What an unparseable instant renders as: Intl.DateTimeFormat.format()
// throws RangeError on an invalid Date, and a throw here would blank the
// one screen a driver opens to start a capture (TYRE-95).
export const INVALID_INSTANT = "invalid date";

// The only path a stored instant takes to a screen (rule 6, DR-010,
// FR-TEN-005): storage is UTC, a person reads their tenant's civil time.
// en-ZA, not the browser's locale, since the tenant's calendar must not
// reorder per viewer.
export function formatTenantDate(instant: string | Date, timeZone: string): string {
  // A calendar date has no instant to project: new Date("2026-01-05") parses
  // as UTC midnight, and projecting that through a west-of-UTC zone shifts
  // the day, the mirror of the bug rule 6 exists to prevent. Formatted in
  // UTC instead.
  if (typeof instant === "string" && /^\d{4}-\d{2}-\d{2}$/.test(instant)) {
    const asUtcMidnight = new Date(`${instant}T00:00:00Z`);
    // The regex only shapes the string; "2026-13-01" matches it but is not a
    // real date. Same guard as the instant branch below, for the same
    // reason. .format() throws on an Invalid Date rather than returning one.
    if (Number.isNaN(asUtcMidnight.getTime())) {
      return INVALID_INSTANT;
    }
    return tenantDateFormatter("UTC").format(asUtcMidnight);
  }
  const at = instant instanceof Date ? instant : new Date(instant);
  if (Number.isNaN(at.getTime())) {
    return INVALID_INSTANT;
  }
  return tenantDateFormatter(timeZone).format(at);
}

// Constructing an Intl.DateTimeFormat costs roughly 10x a .format() call,
// and a list pays it per cell on the phone NFR-USE-001 judges. Keyed per
// zone, since a session sees at most a handful; a wrong key renders every
// tenant in the first tenant's zone (rule 6).
const formatters = new Map<string, Intl.DateTimeFormat>();

// Exported for the cache's identity tests. Nothing renders through it:
// formatTenantDate carries the INVALID_INSTANT guard this does not, and it is
// the single path an instant takes to a screen (rule 6).
export function tenantDateFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-ZA", {
      timeZone,
      year: "numeric",
      month: "short",
      day: "2-digit",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

// The tenant's calendar date of an instant, as a key that tells two days
// apart, never shown (rule 6).
export function tenantDayKey(at: number, timeZone: string): string {
  return tenantDateFormatter(timeZone).format(at);
}

const isoDayFormatters = new Map<string, Intl.DateTimeFormat>();

// The tenant's calendar date of an instant as YYYY-MM-DD, the day a form
// calls today (rule 6). Built from formatToParts, never toISOString, which
// answers UTC's day: 23:30 UTC is already tomorrow in Johannesburg.
export function tenantDayIso(at: number | Date, timeZone: string): string {
  let formatter = isoDayFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-ZA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    isoDayFormatters.set(timeZone, formatter);
  }
  const parts = formatter.formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

const dayLongFormatters = new Map<string, Intl.DateTimeFormat>();
const hourFormatters = new Map<string, Intl.DateTimeFormat>();

function cached(
  cache: Map<string, Intl.DateTimeFormat>,
  timeZone: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  let formatter = cache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-ZA", { timeZone, ...options });
    cache.set(timeZone, formatter);
  }
  return formatter;
}

// Today's eyebrow, "Thursday 10 December", on the tenant's calendar (rule 6,
// TYRE-448 spec D7). Built from parts, so the locale's comma never shows.
export function formatTenantDayLong(at: number | Date, timeZone: string): string {
  const parts = cached(dayLongFormatters, timeZone, {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("weekday")} ${part("day")} ${part("month")}`;
}

// The hour, 0 to 23, on the tenant's clock: Today greets by it (spec D7).
export function tenantHour(at: number | Date, timeZone: string): number {
  const parts = cached(hourFormatters, timeZone, {
    hour: "numeric",
    hourCycle: "h23",
  }).formatToParts(at);
  return Number(parts.find((p) => p.type === "hour")?.value ?? "0");
}

// The tenant's today, in the actor's zone, UTC until GET /api/me arrives.
// Read from the instant the form mounted, as the capture screens hold
// theirs; it only decides when a form shows its reason field, and the
// database judges the day (000067).
export function useTenantToday(): string {
  const actor = useActor();
  const [mountedAt] = useState(() => Date.now());
  return tenantDayIso(mountedAt, actor?.timezone ?? "UTC");
}

const instantFormatters = new Map<string, Intl.DateTimeFormat>();

// Keyed per zone for the same cost reason as tenantDateFormatter above. Not
// exported: formatTenantInstant is the one path an instant takes to a screen.
function tenantInstantFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = instantFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-ZA", {
      timeZone,
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    instantFormatters.set(timeZone, formatter);
  }
  return formatter;
}

// U17: every dashboard figure shares one as-at instant, so it is shown
// with its time as well as its date.
export function formatTenantInstant(instant: string | Date, timeZone: string): string {
  const at = instant instanceof Date ? instant : new Date(instant);
  if (Number.isNaN(at.getTime())) {
    return INVALID_INSTANT;
  }
  // en-ZA's own pattern puts a comma between the date and the time, and the
  // accepted mockups write a space, so the parts are joined here.
  const parts = tenantInstantFormatter(timeZone).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("day")} ${part("month")} ${part("year")} ${part("hour")}:${part("minute")}`;
}

// UTC is the fallback while GET /api/me has not resolved (TYRE-95). In
// flight: render plainly, since the transient flash costs less than gating
// the landing screen. Errored: the fallback never lifts, so dates are
// marked provisional with the zone they were actually rendered in.
export function useTenantDate(): (instant: string | Date) => string {
  const actor = useActor();
  const settled = useActorSettled();
  const timeZone = actor?.timezone ?? "UTC";
  // Settled-with-no-actor means GET /api/me failed: fetchMe cannot succeed
  // with a null body, so this holds only as long as that stays true. An
  // "anonymous but successful" /api/me would need an explicit errored flag
  // in ActorState instead.
  const provisional = settled && actor === null;
  // Stable so a child that takes the formatter as a prop can memoise on it.
  return useCallback(
    (instant: string | Date) => {
      const text = formatTenantDate(instant, timeZone);
      // An unparseable instant is unparseable in every zone; a provisional
      // marker on it would imply the value could resolve once the actor does.
      return provisional && text !== INVALID_INSTANT ? `${text} (UTC)` : text;
    },
    [timeZone, provisional],
  );
}

export function useTenantInstant(): (instant: string | Date) => string {
  const actor = useActor();
  const settled = useActorSettled();
  const timeZone = actor?.timezone ?? "UTC";
  const provisional = settled && actor === null;
  return useCallback(
    (instant: string | Date) => {
      const text = formatTenantInstant(instant, timeZone);
      return provisional && text !== INVALID_INSTANT ? `${text} (UTC)` : text;
    },
    [timeZone, provisional],
  );
}
