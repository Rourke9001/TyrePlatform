import { useActor } from "../auth/actorContext";
import { groupThousands } from "../format/groupThousands";

export type Money = string & { readonly __money: "rand" };

export function formatMoney(m: Money, currency: string): string {
  const [whole, cents = "00"] = m.split(".");
  const negative = whole.startsWith("-");
  const digits = negative ? whole.slice(1) : whole;
  const grouped = groupThousands(digits);
  return `${negative ? "-" : ""}${symbolFor(currency)}${grouped}.${cents.padEnd(2, "0")}`;
}

const SYMBOLS: Readonly<Partial<Record<string, string>>> = { ZAR: "R" };

function symbolFor(currency: string): string {
  if (currency === "") return "";
  return SYMBOLS[currency] ?? `${currency} `;
}

export function currencyName(currency: string): string {
  const symbol = SYMBOLS[currency];
  return symbol === undefined ? currency : `${currency} (${symbol})`;
}

export function useCurrency(): string {
  return useActor()?.currency ?? "";
}

export function moneyText(value: Money | null, visible: boolean, currency: string): string {
  if (!visible) return "Hidden";
  if (value === null) return "Not valued";
  return formatMoney(value, currency);
}

export function moneyOrEmpty(
  value: Money | null,
  visible: boolean,
  tyreCount: number,
  empty: string,
  currency: string,
): string {
  if (visible && tyreCount === 0) return empty;
  return moneyText(value, visible, currency);
}
