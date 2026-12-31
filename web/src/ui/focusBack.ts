import { focusRegion } from "./focusRegion";
import { innermostTrap } from "./focusTrap";

const PART = "form, section, article, li, tr";
const FIELD = [
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
].join();
const HEADING = "h1, h2, h3, h4";

const within = (root: ParentNode, selector: string) =>
  Array.from(root.querySelectorAll<HTMLElement>(selector));
const shown = (element: Element) =>
  element.isConnected && element.closest("[hidden], [inert]") === null;

function lostFocus(): boolean {
  const { activeElement, body } = document;
  return activeElement === null || activeElement === body;
}

export function focusBack(): void {
  if (!lostFocus()) return;
  const place =
    innermostTrap() ??
    document.querySelector<HTMLElement>("h1") ??
    document.querySelector<HTMLElement>("main");
  if (place !== null) focusRegion(place, { preventScroll: true });
}

export function focusBackToPartOf(button: Element): () => void {
  const parts: Element[] = [];
  for (let part = button.closest(PART); part; part = part.parentElement?.closest(PART) ?? null) {
    parts.push(part);
  }
  const above = within(document, `${FIELD}, ${HEADING}`).filter(
    (element) => element.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
  return () => {
    const part = parts.find(shown);
    if (part?.querySelector("h1") !== null || innermostTrap() !== null || !lostFocus()) {
      return focusBack();
    }
    const field = within(part, FIELD).find((each) => shown(each) && !above.includes(each));
    if (field !== undefined) return field.focus({ preventScroll: true });
    const heading = above.filter((each) => each.matches(HEADING) && shown(each)).at(-1);
    if (heading === undefined) return focusBack();
    focusRegion(heading, { preventScroll: true });
  };
}
