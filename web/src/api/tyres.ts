import { apiGet, apiPost } from "./client";
import type { Money } from "./money";

export interface Tyre {
  id: string;
  displayCode: string;
  state: string;
  status: string;
  retreadCount: number;
  sizeName: string | null;
  brandName: string | null;
  patternName: string | null;
  receivedDate: string | null;
  awaitingCost: boolean;
  purchasePrice: Money | null;
  randPerMm: Money | null;
  casingValue: Money | null;
  costSource: string | null;
  rateBasis: string | null;
  casingBasis: string | null;
  receiptId: string | null;
  codePending: boolean;
  depotId: string | null;
  depotName: string | null;
}

export interface ReceivedTyre {
  id: string;
  displayCode: string;
}

export interface NewTyres {
  quantity?: number;
  displayCode?: string;
  sizeId: string;
  patternId: string;
  brandId?: string;
  depotId?: string;
  newTreadMm: string;
  purchasePrice?: string;
  costSource?: string;
  invoiceNumber?: string;
  purchaseDate?: string;
  receivedDate?: string;
}

export type Disposal = "SCRAPPED" | "SOLD" | "LOST";

const DISPOSALS: { value: Disposal; label: string }[] = [
  { value: "SCRAPPED", label: "Scrapped" },
  { value: "SOLD", label: "Sold" },
  { value: "LOST", label: "Lost" },
];

export function disposalsFor(state: string): { value: Disposal; label: string }[] {
  return DISPOSALS.filter((d) =>
    d.value === "SOLD" ? state === "REMOVED" : state === "IN_STOCK" || state === "REMOVED",
  );
}

export function isDisposed(state: string): boolean {
  return DISPOSALS.some((d) => d.value === state);
}

export type Destination = "AT_RETREADER" | "AT_BREAKDOWN_SUPPLIER";

export const DESTINATIONS: { value: Destination; label: string }[] = [
  { value: "AT_RETREADER", label: "Retreader" },
  { value: "AT_BREAKDOWN_SUPPLIER", label: "Breakdown supplier" },
];

export type CostSource = "INVOICE" | "PRICE_LIST_ESTIMATE";

export const COST_SOURCES: { value: CostSource; label: string }[] = [
  { value: "INVOICE", label: "Invoice" },
  { value: "PRICE_LIST_ESTIMATE", label: "Price list estimate" },
];

export interface TyreRegisterFilters {
  code?: string;
  on?: string;
  awaitingCost?: boolean;
  codesToMark?: boolean;
}

export interface TyreRegister {
  tyres: Tyre[];
  codesToMark: number;
  moneyVisible: boolean;
}

export function fetchTyreRegister(opts?: TyreRegisterFilters): Promise<TyreRegister> {
  const params = new URLSearchParams();
  if (opts?.code) params.set("code", opts.code);
  if (opts?.on) params.set("on", opts.on);
  if (opts?.awaitingCost) params.set("awaitingCost", "true");
  if (opts?.codesToMark) params.set("codesToMark", "true");
  const qs = params.toString();
  return apiGet<TyreRegister>(`/api/tyres${qs ? `?${qs}` : ""}`);
}

export function fetchTyres(opts?: TyreRegisterFilters): Promise<Tyre[]> {
  return fetchTyreRegister(opts).then((body) => body.tyres);
}

export function markTyreCode(tyreId: string, body: { markedOn?: string }): Promise<ReceivedTyre[]> {
  return apiPost<{ tyres: ReceivedTyre[] }>(`/api/tyres/${tyreId}/code-marked`, body).then(
    (res) => res.tyres,
  );
}

export function markReceiptCodes(
  receiptId: string,
  body: { markedOn?: string },
): Promise<ReceivedTyre[]> {
  return apiPost<{ tyres: ReceivedTyre[] }>(
    `/api/tyre-receipts/${receiptId}/codes-marked`,
    body,
  ).then((res) => res.tyres);
}

export function receiveTyres(body: NewTyres): Promise<ReceivedTyre[]> {
  return apiPost<{ tyres: ReceivedTyre[] }>("/api/tyres", body).then((res) => res.tyres);
}

export function setTyreCost(
  tyreId: string,
  body: { price: string; source: string },
): Promise<void> {
  return apiPost<void>(`/api/tyres/${tyreId}/cost`, body);
}

export function disposeTyre(
  tyreId: string,
  body: { disposal: Disposal; reason?: string; proceeds?: string },
): Promise<void> {
  return apiPost<void>(`/api/tyres/${tyreId}/dispose`, body);
}

export interface DispatchResult {
  retreadJobId?: string;
}

export function dispatchTyre(
  tyreId: string,
  body: { destination: string; depotId: string; sentOn?: string },
): Promise<DispatchResult> {
  return apiPost<DispatchResult>(`/api/tyres/${tyreId}/dispatch`, body);
}

export function returnTyreToStock(
  tyreId: string,
  body: { depotId?: string; occurredOn?: string; backdateReason?: string },
): Promise<void> {
  return apiPost<void>(`/api/tyres/${tyreId}/return`, body);
}

export function transferTyre(
  tyreId: string,
  body: { toDepotId: string; occurredOn?: string; backdateReason?: string },
): Promise<void> {
  return apiPost<void>(`/api/tyres/${tyreId}/transfer`, body);
}

export interface TyreHistoryTyre {
  id: string;
  displayCode: string;
  sizeName: string | null;
  brandName: string | null;
  patternName: string | null;
  state: string;
  status: string;
  retreadCount: number;
}

export interface TyreHistoryEntry {
  entryId: string;
  kind: string;
  occurredAt: string;
  recordedAt: string;
  recordedBy: string | null;
  depotName: string | null;
  fromDepotName: string | null;
  invoiceNumber: string | null;
  displayCode: string | null;
  marked: boolean;
  fleetNumber: string | null;
  positionCode: string | null;
  fromFleetNumber: string | null;
  fromPositionCode: string | null;
  treadMm: number | null;
  odometerKm: number | null;
  distanceKm: number | null;
  distanceSource: string | null;
  mountOrientation: string | null;
  removalReason: string | null;
  reason: string | null;
  backdateReason: string | null;
  reportReference: string | null;
  retreadCost: Money | null;
  casingValue: Money | null;
  turnaroundDays: number | null;
  previousPatternName: string | null;
  patternName: string | null;
  retreadCount: number | null;
  casingRejected: boolean;
  proceeds: Money | null;
  inspectionId: string | null;
  inspectionState: string | null;
  treadsMm: number[];
  treadAnatomy: string[];
  orientationKnown: boolean | null;
  pressureKpa: number | null;
  pressureBasis: string | null;
  damageFlag: boolean;
  damageType: string | null;
  wearPattern: string | null;
  note: string | null;
  voidReason: string | null;
  voidedBy: string | null;
  voidedAt: string | null;
  fitmentDiffers: boolean;
}

export interface TyreHistoryRecord {
  tyre: TyreHistoryTyre;
  moneyVisible: boolean;
  removalReasonLabels: Record<string, string>;
  entries: TyreHistoryEntry[];
}

export function fetchTyreHistory(tyreId: string): Promise<TyreHistoryRecord> {
  return apiGet<TyreHistoryRecord>(`/api/tyres/${tyreId}/history`);
}
