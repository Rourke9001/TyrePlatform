import { apiGet, apiPost } from "./client";
import type { Money } from "./money";

export interface PriceEstimate {
  typicalPrice: Money;
  effectiveFrom: string;
  brandSpecific: boolean;
}

export function fetchPriceEstimate(q: {
  sizeId: string;
  patternId: string;
  brandId?: string;
  receivedDate?: string;
}): Promise<PriceEstimate | null> {
  const params = new URLSearchParams({ sizeId: q.sizeId, patternId: q.patternId });
  if (q.brandId) params.set("brandId", q.brandId);
  if (q.receivedDate) params.set("receivedDate", q.receivedDate);
  return apiGet<{ estimate: PriceEstimate | null }>(
    `/api/tyre-price-estimate?${params.toString()}`,
  ).then((body) => body.estimate);
}

export interface OpenReceipt {
  id: string;
  priceState: string;
  receivedDate: string;
  depotName: string | null;
  sizeName: string;
  brandName: string | null;
  patternName: string;
  quantity: number;
  inFleet: number;
  displayCodes: string[];
  unitPrice: Money | null;
}

export interface OpenReceipts {
  receipts: OpenReceipt[];
  moneyVisible: boolean;
}

export function fetchOpenReceipts(): Promise<OpenReceipts> {
  return apiGet<OpenReceipts>("/api/tyre-receipts/open");
}

export interface MoveResult {
  priced: number;
  leftFleet: number;
}

export function recordReceiptInvoice(
  id: string,
  body: { price: string; invoiceNumber?: string; invoiceDate?: string },
): Promise<MoveResult> {
  return apiPost<MoveResult>(`/api/tyre-receipts/${id}/invoice`, body);
}

export function applyReceiptListPrice(id: string): Promise<MoveResult> {
  return apiPost<MoveResult>(`/api/tyre-receipts/${id}/list-price`, {});
}

export function keepReceiptEstimate(id: string): Promise<void> {
  return apiPost<void>(`/api/tyre-receipts/${id}/keep-estimate`, {});
}
