import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { apiGet } from "../api/client";
import { retryQuery } from "../api/apiError";
import { getDevTenantId } from "../api/devTenant";
import { fetchNow } from "../api/fetchNow";
import { useActor } from "../auth/actorContext";
import { tenantDayKey } from "../time/tenantTime";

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

export interface CaptureConfig {
  treadReadingCount: number;
  treadGranularityMm: number;
  widthSpreadWarnMm: number;
  odometerMaxDailyKm: number;
  wearRateAlertMultiple: number;
  removalThresholdMm: number;
  captureSpares: boolean;
  photoRequirement?: string;
  photoMaxPerPosition?: number;
  photoMaxDimensionPx?: number;
  photoJpegQualityPct?: number;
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

export interface CaptureContext {
  vehicleId: string;
  fleetNumber: string;
  registration: string | null;
  unitKind: string;
  lastOdometerKm: number | null;
  lastOdometerAt: string | null;
  lastOdometerAgeDays?: number | null;
  // The highest reading on the latest day before the day of this read, not the
  // last reading. Null when there is no earlier day.
  odometerBaseKm?: number | null;
  odometerBaseAgeDays?: number | null;
  odometerCeilingKm?: number | null;
  odometerProjectedKm?: number | null;
  averageDailyKm: number | null;
  positions: CapturePosition[];
  // Null unless this unit leads a rig, so null on a trailer does not mean it is
  // uncoupled.
  combination: CaptureCombination | null;
  config: CaptureConfig;
  // Keyed "AXLE_CLASS:AXLE_TYPE"; a missing key means no known rate. A lifting
  // axle never has one, because it is often off the road.
  cohortWearRateMmPerMonth: Record<string, number>;
}

export function fetchCaptureContext(
  vehicleId: string,
  startedAt?: string,
): Promise<CaptureContext> {
  const query = startedAt === undefined ? "" : `?startedAt=${encodeURIComponent(startedAt)}`;
  return apiGet<CaptureContext>(`/api/capture/vehicles/${vehicleId}${query}`);
}

const tenantPart = () => getDevTenantId() ?? "default";

function captureContextKey(vehicleId: string, startedAt?: string) {
  return ["capture-context", tenantPart(), vehicleId, startedAt ?? null];
}

export function captureContextQuery(
  vehicleId: string,
  startedAt?: string,
  seed?: QueryClient,
  timeZone = "UTC",
) {
  const queryKey = captureContextKey(vehicleId, startedAt);
  return {
    queryKey,
    queryFn: () => fetchCaptureContext(vehicleId, startedAt),
    initialData:
      startedAt === undefined || !seed
        ? undefined
        : () => seed.getQueryData<CaptureContext>(captureContextKey(vehicleId)),
    staleTime:
      startedAt !== undefined
        ? Infinity
        : (query: { state: { dataUpdatedAt: number } }) =>
            tenantDayKey(query.state.dataUpdatedAt, timeZone) === tenantDayKey(Date.now(), timeZone)
              ? Infinity
              : 0,
    gcTime: Infinity,
    retry: (failures: number, error: unknown) =>
      seed?.getQueryData(queryKey) === undefined && retryQuery(failures, error),
  };
}

export async function refreshCaptureContexts(client: QueryClient, timeZone: string): Promise<void> {
  const fetches: Promise<void>[] = [];
  for (const entry of client
    .getQueryCache()
    .findAll({ queryKey: ["capture-context", tenantPart()] })) {
    const [, , vehicleId, startedAt] = entry.queryKey;
    if (entry.state.data === undefined || typeof vehicleId !== "string") continue;
    const window = typeof startedAt === "string" ? startedAt : undefined;
    fetches.push(fetchNow(client, captureContextQuery(vehicleId, window, client, timeZone)));
  }
  await Promise.all(fetches);
}

export function markCaptureContextsStale(client: QueryClient): void {
  void client.invalidateQueries({
    queryKey: ["capture-context", tenantPart()],
    refetchType: "none",
  });
}

export function useCaptureContext(vehicleId: string, startedAt?: string, enabled = true) {
  const client = useQueryClient();
  const timeZone = useActor()?.timezone ?? "UTC";
  return useQuery({ ...captureContextQuery(vehicleId, startedAt, client, timeZone), enabled });
}
