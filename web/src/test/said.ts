export function said(question: Element): string[] {
  const lines = Array.from(question.querySelectorAll("p"), (p) => p.textContent ?? "");
  return lines.filter((line) => line !== "");
}
