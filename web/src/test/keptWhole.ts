export function keptWhole(within: Element): (string | null)[] {
  return [...within.querySelectorAll(".tr-whole")].map((part) => part.textContent);
}
