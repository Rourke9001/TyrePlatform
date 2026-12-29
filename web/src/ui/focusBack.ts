import { focusRegion } from "./focusRegion";
import { innermostTrap } from "./focusTrap";

export function focusBack(): void {
  const { activeElement, body } = document;
  if (activeElement !== null && activeElement !== body) return;
  const place =
    innermostTrap() ??
    document.querySelector<HTMLElement>("h1") ??
    document.querySelector<HTMLElement>("main");
  if (place !== null) focusRegion(place, { preventScroll: true });
}
