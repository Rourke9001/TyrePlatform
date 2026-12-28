import type { MoveResult, OpenReceipt } from "../../api/receipts";
import type { RefusalWording } from "../../api/refusal";
import { formatCount, plural } from "../../format/numbers";

export const RECEIPT_WORDING: RefusalWording = {
  speakable: ["TY026", "TY012", "TY013"],
  forbidden: "You do not have permission to price receipts.",
  fallback: "The receipt could not be updated. Try again, or call support if it keeps happening.",
};

export function whatThePriceCovers(
  price: string,
  { quantity, inFleet }: Pick<OpenReceipt, "quantity" | "inFleet">,
): string {
  if (inFleet === 0) {
    const gone =
      quantity === 1
        ? "Its tyre is no longer in the fleet"
        : `None of its ${formatCount(quantity)} tyres is still in the fleet`;
    return `${gone}, so no tyre gets the price of ${price}.`;
  }
  const tyres = plural(inFleet, "tyre", "tyres");
  if (inFleet === quantity) {
    return `${price} for ${quantity === 1 ? tyres : `each of ${tyres}`}.`;
  }
  const left = inFleet === 1 ? `the ${tyres}` : `each of the ${tyres}`;
  return `${price} for ${left} still in the fleet, of ${formatCount(quantity)} delivered.`;
}

export function moveMessage(move: "invoice" | "list-price", result: MoveResult): string {
  const lead = move === "invoice" ? "Invoice recorded." : "List price applied.";
  if (result.priced === 0) {
    return `${lead} No tyre on this receipt is still in the fleet, so none was priced.`;
  }
  const priced = `${lead} ${plural(result.priced, "tyre", "tyres")} priced.`;
  if (result.leftFleet === 0) return priced;
  const one = result.leftFleet === 1;
  const kept = one ? "keeps what it had" : "keep what they had";
  return `${priced} ${plural(result.leftFleet, "tyre", "tyres")} ${one ? "has" : "have"} left the fleet and ${kept}.`;
}
