import { useCallback, useState } from "react";

import { useActor, useActorSettled } from "../auth/actorContext";

export const INVALID_INSTANT = "invalid date";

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

const dateFormatters = new Map<string, Intl.DateTimeFormat>();

function tenantDateFormatter(timeZone: string): Intl.DateTimeFormat {
  return cached(dateFormatters, timeZone, { year: "numeric", month: "short", day: "2-digit" });
}

export function formatTenantDate(instant: string | Date, timeZone: string): string {
  if (typeof instant === "string" && /^\d{4}-\d{2}-\d{2}$/.test(instant)) {
    const asUtcMidnight = new Date(`${instant}T00:00:00Z`);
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

const isoDayFormatters = new Map<string, Intl.DateTimeFormat>();

export function tenantDayIso(at: number | Date, timeZone: string): string {
  const parts = cached(isoDayFormatters, timeZone, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

const dayLongFormatters = new Map<string, Intl.DateTimeFormat>();
const hourFormatters = new Map<string, Intl.DateTimeFormat>();

export function formatTenantDayLong(at: number | Date, timeZone: string): string {
  const parts = cached(dayLongFormatters, timeZone, {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("weekday")} ${part("day")} ${part("month")}`;
}

export function tenantHour(at: number | Date, timeZone: string): number {
  const parts = cached(hourFormatters, timeZone, {
    hour: "numeric",
    hourCycle: "h23",
  }).formatToParts(at);
  return Number(parts.find((p) => p.type === "hour")?.value ?? "0");
}

export function useTenantToday(): string {
  const actor = useActor();
  const [mountedAt] = useState(() => Date.now());
  return tenantDayIso(mountedAt, actor?.timezone ?? "UTC");
}

const instantFormatters = new Map<string, Intl.DateTimeFormat>();

function dayAndTime(at: number | Date, timeZone: string): { day: string; time: string } {
  const parts = cached(instantFormatters, timeZone, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    day: `${part("day")} ${part("month")} ${part("year")}`,
    time: `${part("hour")}:${part("minute")}`,
  };
}

export function formatTenantInstant(instant: string | Date, timeZone: string): string {
  const at = instant instanceof Date ? instant : new Date(instant);
  if (Number.isNaN(at.getTime())) {
    return INVALID_INSTANT;
  }
  const { day, time } = dayAndTime(at, timeZone);
  return `${day} ${time}`;
}

export function formatReadAt(at: number, now: number, timeZone: string): string {
  const { day, time } = dayAndTime(at, timeZone);
  return tenantDayIso(at, timeZone) === tenantDayIso(now, timeZone)
    ? `at ${time}`
    : `at ${time} on ${day}`;
}

function useTenantZone(): { timeZone: string; provisional: boolean } {
  const actor = useActor();
  const settled = useActorSettled();
  return { timeZone: actor?.timezone ?? "UTC", provisional: settled && actor === null };
}

export function useReadAt(): (at: number, now: number) => string {
  const { timeZone, provisional } = useTenantZone();
  return (at, now) => `${formatReadAt(at, now, timeZone)}${provisional ? " (UTC)" : ""}`;
}

function useTenantFormat(
  format: (instant: string | Date, timeZone: string) => string,
): (instant: string | Date) => string {
  const { timeZone, provisional } = useTenantZone();
  return useCallback(
    (instant: string | Date) => {
      const text = format(instant, timeZone);
      return provisional && text !== INVALID_INSTANT ? `${text} (UTC)` : text;
    },
    [format, timeZone, provisional],
  );
}

export function useTenantDate(): (instant: string | Date) => string {
  return useTenantFormat(formatTenantDate);
}

export function useTenantInstant(): (instant: string | Date) => string {
  return useTenantFormat(formatTenantInstant);
}
