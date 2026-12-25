export const PRICE_SHAPE = /^\d+(\.\d{1,2})?$/;

export const PRICE_SHAPE_ERROR =
  "Enter the price as digits with a point before the cents, for example 4319.91. Leave out spaces, commas and the currency sign.";

export function priceMisshapen(text: string): boolean {
  const trimmed = text.trim();
  return trimmed !== "" && !PRICE_SHAPE.test(trimmed);
}
