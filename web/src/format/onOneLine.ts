export function onOneLine(text: string): string {
  return text.replaceAll(" ", "\u00a0");
}
