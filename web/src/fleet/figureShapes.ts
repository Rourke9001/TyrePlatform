const PRICE_SHAPE = /^\d+(\.\d{0,2})?$/;
const TREAD_SHAPE = /^\d{1,3}(\.\d?)?$/;

export function priceShapeError(name: string): string {
  return `Enter the ${name} as digits with a point before the cents, for example 4319.91. Leave out spaces, commas and the currency sign.`;
}

export const TREAD_SHAPE_ERROR =
  "Enter the depth in millimetres, for example 25.0. Use at most three digits and one decimal place.";

export function priceMisshapen(text: string): boolean {
  const trimmed = text.trim();
  return trimmed !== "" && !PRICE_SHAPE.test(trimmed);
}

export function withoutLeadingZeros(price: string): string {
  return price.trim().replace(/^0+(?=\d)/, "");
}

export function treadMisshapen(text: string): boolean {
  return text !== "" && !TREAD_SHAPE.test(text.trim());
}
