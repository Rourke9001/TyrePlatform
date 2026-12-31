import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { apiGet } from "../api/client";
import { askAgain } from "../api/answerOf";
import { getDevTenantId } from "../api/devTenant";
import { fetchNow } from "../api/fetchNow";
import type { UnitKind } from "../api/vehicles";
import { useActor } from "../auth/actorContext";
import { tenantDayIso } from "../time/tenantTime";

export interface CapturePosition {
  id: string;
  vehicleId: string;
  code: string;
  sequence: number;
  axleClass: string;
  axleType: string;
  side: "LEFT" | "RIGHT" | null;
  // Which tyre of a dual pair, not the outer or inner band of a tread reading.
  // Null on a spare.
  slot?: "SINGLE" | "OUTER" | "INNER" | null;
  axleNumber: number | null;
  isSpare: boolean;
  unitLabel: string | null;
  tyreId: string | null;
  tyreCode: string | null;
  previousGoverningMm: number | null;
  previousReadingAt: string | null;
  // Calendar days in the tenant's timezone, counted by the server. Optional
  // because an older API does not send it.
  previousReadingAgeDays?: number | null;
  fitmentSincePrevious: boolean;
  targetKpa: number | null;
  warnUnderPct: number | null;
  criticalUnderPct: number | null;
  warnOverPct: number | null;
  criticalOverPct: number | null;
}

const TREAD_GRANULARITIES_MM = [0.1, 0.5, 1] as const;

export type TreadGranularityMm = (typeof TREAD_GRANULARITIES_MM)[number];

export interface CaptureConfig {
  treadReadingCount: number;
  treadGranularityMm: TreadGranularityMm;
  widthSpreadWarnMm: number;
  wearRateAlertMultiple: number;
  removalThresholdMm: number;
  captureSpares: boolean;
  photoRequirement?: string | null;
  photoMaxPerPosition?: number | null;
  photoMaxDimensionPx?: number | null;
  photoJpegQualityPct?: number | null;
  damageTypes?: string[];
}

interface CaptureMember {
  vehicleId: string;
  fleetNumber: string;
  sequence: number;
  descriptor: string | null;
}

interface CaptureCombination {
  id: string;
  members: CaptureMember[];
}

type AxleClassAndType = `${string}:${string}`;

export interface CaptureContext {
  vehicleId: string;
  fleetNumber: string;
  registration: string | null;
  unitKind: UnitKind;
  lastOdometerKm: number | null;
  lastOdometerAt: string | null;
  lastOdometerAgeDays?: number | null;
  // The highest reading on the latest day before the day of this read, not the
  // last reading. Null when there is no earlier day.
  odometerBaseKm?: number | null;
  odometerBaseAgeDays?: number | null;
  odometerCeilingKm?: number | null;
  odometerProjectedKm?: number | null;
  positions: CapturePosition[];
  // Null unless this unit leads a rig, so null on a trailer does not mean it is
  // uncoupled.
  combination: CaptureCombination | null;
  config: CaptureConfig;
  // A lifting axle never has a rate, because it is often off the road.
  cohortWearRateMmPerMonth: Partial<Record<AxleClassAndType, number>>;
}

export class TreadStepUnknown extends Error {
  constructor(stepMm: number) {
    super(`The keypad has no tread step of ${stepMm} mm`);
    this.name = "TreadStepUnknown";
  }
}

export async function fetchCaptureContext(
  vehicleId: string,
  draftStartedAt?: string,
): Promise<CaptureContext> {
  const query =
    draftStartedAt === undefined ? "" : `?startedAt=${encodeURIComponent(draftStartedAt)}`;
  const context = await apiGet<CaptureContext>(`/api/capture/vehicles/${vehicleId}${query}`);
  if (!TREAD_GRANULARITIES_MM.includes(context.config.treadGranularityMm)) {
    throw new TreadStepUnknown(context.config.treadGranularityMm);
  }
  return context;
}

const tenantPart = () => getDevTenantId() ?? "default";

export const allCaptureContexts = () => ["capture-context", tenantPart()];

export const captureContextsOf = (vehicleId: string) => [...allCaptureContexts(), vehicleId];

export const captureContextKey = (vehicleId: string, draftStartedAt?: string) => [
  ...captureContextsOf(vehicleId),
  draftStartedAt ?? null,
];

function contextRead(client: QueryClient, vehicleId: string, draftStartedAt?: string) {
  const queryKey = captureContextKey(vehicleId, draftStartedAt);
  return {
    queryKey,
    queryFn: () => fetchCaptureContext(vehicleId, draftStartedAt),
    gcTime: Infinity,
    retry: (failures: number, error: unknown) =>
      client.getQueryData(queryKey) === undefined && askAgain(failures, error),
  };
}

export function currentContextQuery(client: QueryClient, vehicleId: string, timeZone: string) {
  return {
    ...contextRead(client, vehicleId),
    staleTime: (query: { state: { dataUpdatedAt: number } }) =>
      tenantDayIso(query.state.dataUpdatedAt, timeZone) === tenantDayIso(Date.now(), timeZone)
        ? Infinity
        : 0,
  };
}

export function draftContextQuery(client: QueryClient, vehicleId: string, draftStartedAt: string) {
  return {
    ...contextRead(client, vehicleId, draftStartedAt),
    initialData: () => client.getQueryData<CaptureContext>(captureContextKey(vehicleId)),
    staleTime: Infinity,
  };
}

export function captureContextQuery(
  client: QueryClient,
  vehicleId: string,
  timeZone: string,
  draftStartedAt: string | undefined,
) {
  return draftStartedAt === undefined
    ? currentContextQuery(client, vehicleId, timeZone)
    : draftContextQuery(client, vehicleId, draftStartedAt);
}

export async function refetchLoadedCaptureContexts(
  client: QueryClient,
  timeZone: string,
): Promise<void> {
  const fetches: Promise<void>[] = [];
  for (const entry of client.getQueryCache().findAll({ queryKey: allCaptureContexts() })) {
    const [, , vehicleId, startedAt] = entry.queryKey;
    if (entry.state.data === undefined || typeof vehicleId !== "string") continue;
    const draftStartedAt = typeof startedAt === "string" ? startedAt : undefined;
    fetches.push(
      fetchNow(client, captureContextQuery(client, vehicleId, timeZone, draftStartedAt)),
    );
  }
  await Promise.all(fetches);
}

export function useCaptureContext(vehicleId: string, draftStartedAt?: string, enabled = true) {
  const client = useQueryClient();
  const timeZone = useActor()?.timezone ?? "UTC";
  return useQuery({ ...captureContextQuery(client, vehicleId, timeZone, draftStartedAt), enabled });
}
