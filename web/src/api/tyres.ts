import { apiGet, apiPost } from "./client";
import type { Money } from "./money";
import type { DepotType } from "./units";

export interface Tyre {
  id: string;
  displayCode: string;
  state: string;
  disposals: Disposal[];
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

type NewTyresCost =
  | { costSource?: undefined; purchasePrice?: undefined; invoiceNumber?: undefined }
  | { costSource: "INVOICE"; purchasePrice: string; invoiceNumber?: string }
  | { costSource: "PRICE_LIST_ESTIMATE"; purchasePrice: string; invoiceNumber?: undefined };

export type NewTyres = NewTyresCost & {
  quantity?: number;
  displayCode?: string;
  sizeId: string;
  patternId: string;
  brandId?: string;
  depotId?: string;
  newTreadMm: string;
  purchaseDate?: string;
  receivedDate?: string;
};

export type Disposal = "SCRAPPED" | "SOLD" | "LOST";

export const DISPOSALS: { value: Disposal; label: string }[] = [
  { value: "SCRAPPED", label: "Scrapped" },
  { value: "SOLD", label: "Sold" },
  { value: "LOST", label: "Lost" },
];

export function isDisposed(state: string): boolean {
  return DISPOSALS.some((d) => d.value === state);
}

export type Destination = "AT_RETREADER" | "AT_BREAKDOWN_SUPPLIER";

export const DESTINATIONS: { value: Destination; label: string; depotType: DepotType }[] = [
  { value: "AT_RETREADER", label: "Retreader", depotType: "RETREADER" },
  {
    value: "AT_BREAKDOWN_SUPPLIER",
    label: "Breakdown supplier",
    depotType: "BREAKDOWN_SUPPLIER",
  },
];

export type ChosenCostSource = "INVOICE" | "PRICE_LIST_ESTIMATE";

export const COST_SOURCES: { value: ChosenCostSource; label: string }[] = [
  { value: "INVOICE", label: "Invoice" },
  { value: "PRICE_LIST_ESTIMATE", label: "Price list estimate" },
];

export interface TyreRegisterFilters {
  code?: string;
  codeAsOfDate?: string;
  awaitingCost?: boolean;
  onlyCodesToMark?: boolean;
}

export interface TyreRegister {
  tyres: Tyre[];
  codesToMark: number;
  moneyVisible: boolean;
}

export function fetchTyreRegister(opts?: TyreRegisterFilters): Promise<TyreRegister> {
  const params = new URLSearchParams();
  if (opts?.code) params.set("code", opts.code);
  if (opts?.codeAsOfDate) params.set("on", opts.codeAsOfDate);
  if (opts?.awaitingCost) params.set("awaitingCost", "true");
  if (opts?.onlyCodesToMark) params.set("codesToMark", "true");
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
  body: { price: string; source: ChosenCostSource },
): Promise<void> {
  return apiPost<void>(`/api/tyres/${tyreId}/cost`, body);
}

export function disposeTyre(
  tyreId: string,
  body: { disposal: Disposal; reason?: string; proceeds?: string },
): Promise<void> {
  return apiPost<void>(`/api/tyres/${tyreId}/dispose`, body);
}

export function dispatchTyre(
  tyreId: string,
  body: { destination: Destination; depotId: string; sentOn?: string },
): Promise<void> {
  return apiPost<void>(`/api/tyres/${tyreId}/dispatch`, body);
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

interface HistoryEntryBase {
  entryId: string;
  occurredAt: string;
  recordedAt: string;
  recordedBy: string | null;
  backdateReason: string | null;
}

interface AtPosition {
  fleetNumber: string | null;
  positionCode: string | null;
}

interface StretchClosed {
  treadMm: number | null;
  odometerKm: number | null;
  distanceKm: number | null;
  distanceSource: string | null;
}

type HistoryFacts =
  | { kind: "RECEIVED"; depotName: string | null; invoiceNumber: string | null }
  | { kind: "BRANDED"; displayCode: string | null; marked: boolean }
  | ({
      kind: "FITTED";
      treadMm: number | null;
      odometerKm: number | null;
      mountOrientation: string | null;
    } & AtPosition)
  | ({
      kind: "ROTATED";
      fromFleetNumber: string | null;
      fromPositionCode: string | null;
    } & AtPosition &
      StretchClosed)
  | ({ kind: "REMOVED"; removalReason: string | null } & AtPosition & StretchClosed)
  | {
      kind: "RETURNED_TO_STOCK" | "SENT_FOR_RETREAD" | "SENT_TO_BREAKDOWN_SUPPLIER";
      depotName: string | null;
    }
  | { kind: "TRANSFERRED"; fromDepotName: string | null; depotName: string | null }
  | {
      kind: "RETREAD_RETURNED";
      depotName: string | null;
      reportReference: string | null;
      previousPatternName: string | null;
      patternName: string | null;
      retreadCost: Money | null;
      casingValue: Money | null;
      treadMm: number | null;
      turnaroundDays: number | null;
      retreadCount: number | null;
    }
  | { kind: "SCRAPPED"; casingRejected: false; reason: string | null }
  | {
      kind: "SCRAPPED";
      casingRejected: true;
      reason: string | null;
      depotName: string | null;
      reportReference: string | null;
      casingValue: Money | null;
    }
  | { kind: "SOLD"; reason: string | null; proceeds: Money | null }
  | { kind: "LOST"; reason: string | null }
  | ({
      kind: "READING";
      treadMm: number | null;
      treadsMm: number[];
      treadAnatomy: string[];
      orientationKnown: boolean | null;
      pressureKpa: number | null;
      pressureBasis: string | null;
      damageFlag: boolean;
      damageType: string | null;
      wearPattern: string | null;
      note: string | null;
      inspectionId: string | null;
      inspectionState: string | null;
      voidReason: string | null;
      voidedBy: string | null;
      voidedAt: string | null;
      fitmentDiffers: boolean;
    } & AtPosition);

export type TyreHistoryEntry = HistoryEntryBase & HistoryFacts;

export type HistoryEntryOf<K extends TyreHistoryEntry["kind"]> = Extract<
  TyreHistoryEntry,
  { kind: K }
>;

export interface TyreHistoryRecord {
  tyre: TyreHistoryTyre;
  moneyVisible: boolean;
  removalReasonLabels: Record<string, string>;
  entries: TyreHistoryEntry[];
}

export function fetchTyreHistory(tyreId: string): Promise<TyreHistoryRecord> {
  return apiGet<TyreHistoryRecord>(`/api/tyres/${tyreId}/history`);
}
