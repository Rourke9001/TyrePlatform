import type { MoveResult } from "../../api/receipts";
import type { RefusalWording } from "../../api/refusal";
import { plural } from "../../format/numbers";

export const RECEIPT_WORDING: RefusalWording = {
  speakable: ["TY026", "TY012", "TY013"],
  forbidden: "You do not have permission to price receipts.",
  fallback: "The receipt could not be updated. Try again, or call support if it keeps happening.",
};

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
