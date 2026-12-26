import { useCallback, useState } from "react";

import { useActor, useActorSettled } from "../auth/actorContext";

export const INVALID_INSTANT = "invalid date";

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

const formatters = new Map<string, Intl.DateTimeFormat>();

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

export function tenantDayKey(at: number, timeZone: string): string {
  return tenantDateFormatter(timeZone).format(at);
}

const isoDayFormatters = new Map<string, Intl.DateTimeFormat>();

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

export function formatTenantInstant(instant: string | Date, timeZone: string): string {
  const at = instant instanceof Date ? instant : new Date(instant);
  if (Number.isNaN(at.getTime())) {
    return INVALID_INSTANT;
  }
  const parts = tenantInstantFormatter(timeZone).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("day")} ${part("month")} ${part("year")} ${part("hour")}:${part("minute")}`;
}

export function useTenantDate(): (instant: string | Date) => string {
  const actor = useActor();
  const settled = useActorSettled();
  const timeZone = actor?.timezone ?? "UTC";
  const provisional = settled && actor === null;
  return useCallback(
    (instant: string | Date) => {
      const text = formatTenantDate(instant, timeZone);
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
