import { apiGet, apiPost } from "./client";
import type { Money } from "./money";

// Wire shapes of the tyre register (api/internal/httpapi/tyres.go, TYRE-91).
// Tyre mirrors the server's projection exactly, so a screen that just
// received or costed a tyre holds the same shape it would have read from the
// register. The request shapes carry only what a screen actually sends.
// receiveTyresRequest accepts more, and a field is added here when something
// produces it, not before.

// Money fields carry the server's own omission: absent (never null) unless
// the actor holds ViewValuation, or the tyre has none recorded yet
// (CFL-002's awaiting-cost backlog). Kept as optional strings, never
// numbers. Money over the wire is always a string (web/CLAUDE.md).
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
  purchasePrice?: Money;
  randPerMm?: Money;
  casingValue?: Money;
  // What each figure rests on (NFR-PRO-001), sent with the money and hidden
  // with it: the stored cost source for the price, the rate's own basis
  // (RETREAD_COST or that cost source, BR-VAL-006), and the valuation's
  // basis for the casing (tyres.go).
  costSource?: string;
  rateBasis?: string;
  casingBasis?: string;
  // The receipt a received tyre is priced on (FR-CFG-041); null for a tyre
  // received before receipts existed.
  receiptId: string | null;
  // B22: a code the platform issued waits to be marked on the sidewall,
  // read from app.v_tyre_code_to_mark (TYRE-99).
  codePending: boolean;
  // Where the tyre is held (FR-TYR-012): null for a fitted or disposed tyre
  // and for one with none on record, as tyres.go answers.
  depotId: string | null;
  depotName: string | null;
}

export interface ReceivedTyre {
  id: string;
  displayCode: string;
}

// FR-TYR-040's intake body. What a receive must carry is app.receive_tyres'
// rule (000053): a size, a pattern and a new tread always, and a cost source
// with any price. The three are required here so a caller cannot leave one
// out; the quantity bound and every refusal stay server-side (TY011).
export interface NewTyres {
  quantity?: number;
  displayCode?: string;
  sizeId: string;
  patternId: string;
  brandId?: string;
  // B39: the active depot or store that takes the stock, required by
  // app.receive_tyres while the fleet has one (000062).
  depotId?: string;
  // Decimal text, cast in SQL; never a number (DR-007).
  newTreadMm: string;
  purchasePrice?: string;
  costSource?: string;
  // TYRE-418: the receipt's invoice number, sent only with an invoice price
  // (app.receive_tyres refuses it with any other, TY011).
  invoiceNumber?: string;
  // Calendar dates, YYYY-MM-DD. A blank received date is the tenant's today,
  // decided by the server (rule 6).
  purchaseDate?: string;
  receivedDate?: string;
}

// Mirrors app.tyre_state's disposal-reachable members (Appendix C's
// transition table).
export type Disposal = "SCRAPPED" | "SOLD" | "LOST";

const DISPOSALS: { value: Disposal; label: string }[] = [
  { value: "SCRAPPED", label: "Scrapped" },
  { value: "SOLD", label: "Sold" },
  { value: "LOST", label: "Lost" },
];

// app.dispose_tyre (000031) sells from REMOVED alone and scraps or loses from
// IN_STOCK or REMOVED; every other pairing it refuses with TY012. Enforcement
// stays there (ADR-0013 decision 5). This narrows the menu so a screen never
// offers a choice the write is certain to reject, which reads as a broken
// button rather than as a rule (NFR-USE-005). One mapping, here, because the
// register and its row form must not each carry their own copy of it.
export function disposalsFor(state: string): { value: Disposal; label: string }[] {
  return DISPOSALS.filter((d) =>
    d.value === "SOLD" ? state === "REMOVED" : state === "IN_STOCK" || state === "REMOVED",
  );
}

// DISPOSALS' three values ARE the terminal states (app.dispose_tyre never
// transitions out of one); reused here rather than duplicated so the two
// lists cannot drift apart.
export function isDisposed(state: string): boolean {
  return DISPOSALS.some((d) => d.value === state);
}

// app.dispatch_tyre's two destinations (000033), the FR-FIT-011/012 pair a
// REMOVED casing can leave the workshop for. Here rather than in the form for
// DISPOSALS' reason above: the register and its row form must not each carry
// their own copy of one vocabulary.
export type Destination = "AT_RETREADER" | "AT_BREAKDOWN_SUPPLIER";

export const DESTINATIONS: { value: Destination; label: string }[] = [
  { value: "AT_RETREADER", label: "Retreader" },
  { value: "AT_BREAKDOWN_SUPPLIER", label: "Breakdown supplier" },
];

// app.cost_source's third member, UNKNOWN, is what app.receive_tyres stores
// for an unpriced receive; a priced one must name a source (000053). It is
// never a choice a human makes, so it is not here.
// Shared by the receive form and the register's per-row cost form.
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

// fetchTyreRegister is the register read (FR-TYR-040..042). code and on
// together resolve a display code as of a date (a code is reissued after a
// tyre leaves the estate); awaitingCost narrows to the CFL-002 backlog and
// codesToMark to the codes waiting for the sidewall (B22), the two ANDed.
// No pairing is validated here. The server owns that 400 (ADR-0013 decision
// 5). codesToMark in the answer is the whole queue's count, whatever the
// filter.
export function fetchTyreRegister(
  opts?: TyreRegisterFilters,
): Promise<{ tyres: Tyre[]; codesToMark: number }> {
  const params = new URLSearchParams();
  if (opts?.code) params.set("code", opts.code);
  if (opts?.on) params.set("on", opts.on);
  if (opts?.awaitingCost) params.set("awaitingCost", "true");
  if (opts?.codesToMark) params.set("codesToMark", "true");
  const qs = params.toString();
  return apiGet<{ tyres: Tyre[]; codesToMark: number }>(`/api/tyres${qs ? `?${qs}` : ""}`);
}

// fetchTyres is the register's rows alone, for a picker that needs no count.
export function fetchTyres(opts?: TyreRegisterFilters): Promise<Tyre[]> {
  return fetchTyreRegister(opts).then((body) => body.tyres);
}

// TYRE-99: record that a code is on the sidewall, for one tyre or for every
// tyre on a receipt still waiting. A blank day is the tenant's today, decided
// by the server (rule 6). Every refusal is app.mark_code_on_sidewall's TY012.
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

// setTyreCost is FR-TYR-041's costing step, the discharge for CFL-002's
// backlog. A second costing, a negative amount and TY012's RLS-hidden tyre
// are all app.set_tyre_cost's refusals, forwarded verbatim.
export function setTyreCost(
  tyreId: string,
  body: { price: string; source: string },
): Promise<void> {
  return apiPost<void>(`/api/tyres/${tyreId}/cost`, body);
}

// disposeTyre is the disposal step (Appendix C's transition table): scrap,
// sale or loss.
// The transition table, the reason/proceeds pairing and TY012's
// cross-tenant refusal are all app.dispose_tyre's, forwarded verbatim.
export function disposeTyre(
  tyreId: string,
  body: { disposal: Disposal; reason?: string; proceeds?: string },
): Promise<void> {
  return apiPost<void>(`/api/tyres/${tyreId}/dispose`, body);
}

// dispatchTyreResponse's own contract (tyres.go): retreadJobId is present
// only for the retreader destination, omitted rather than null for the
// breakdown-supplier branch that opens no job.
export interface DispatchResult {
  retreadJobId?: string;
}

// dispatchTyre is FR-FIT-011/012's write: a removed casing leaves the
// workshop for the retreader or the breakdown supplier. Which destinations a
// depot's type may receive, the BR-FIT-009 retread cap and which state a
// casing must be in to go are all app.dispatch_tyre's alone, forwarded
// verbatim.
export function dispatchTyre(
  tyreId: string,
  body: { destination: string; depotId: string; sentOn?: string },
): Promise<DispatchResult> {
  return apiPost<DispatchResult>(`/api/tyres/${tyreId}/dispatch`, body);
}

// returnTyreToStock is FR-FIT-013's receipt back, answering 204. depotId is
// optional: an absent one leaves the casing where the register already has
// it (tyres.go's own comment). This says the fleet has it back, not that it
// moved. Which states restock and which depot types may hold stock are
// app.return_tyre_to_stock's rules. occurredOn is the day it came back,
// absent for today, and backdateReason says why an earlier day is late
// (FR-FIT-016 as amended).
export function returnTyreToStock(
  tyreId: string,
  body: { depotId?: string; occurredOn?: string; backdateReason?: string },
): Promise<void> {
  return apiPost<void>(`/api/tyres/${tyreId}/return`, body);
}

// transferTyre is FR-FIT-011's move of a tyre in stock to another depot or
// store, answering 204. Which states transfer and which depots receive are
// app.transfer_tyre's rules (000075); occurredOn and backdateReason are the
// day rule's, as Return to stock sends them.
export function transferTyre(
  tyreId: string,
  body: { toDepotId: string; occurredOn?: string; backdateReason?: string },
): Promise<void> {
  return apiPost<void>(`/api/tyres/${tyreId}/transfer`, body);
}

// One tyre's history (TYRE-287), mirroring api/internal/httpapi/tyre_history.go.
// Every entry has one flat shape: a fact its kind does not carry is null, a
// list is [] and a flag false. The three money fields are null where none
// was recorded and where moneyVisible is false (FR-AUT-005a).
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
  // A transfer's origin; its destination is depotName (FR-FIT-011).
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

// The whole record, newest first, in the server's order.
export function fetchTyreHistory(tyreId: string): Promise<TyreHistoryRecord> {
  return apiGet<TyreHistoryRecord>(`/api/tyres/${tyreId}/history`);
}
