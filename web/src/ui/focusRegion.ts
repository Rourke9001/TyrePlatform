// The tabindex goes again on blur, so a later click on blank space leaves
// focus on the body.
export function focusRegion(region: HTMLElement): void {
  region.setAttribute("tabindex", "-1");
  region.addEventListener("blur", () => region.removeAttribute("tabindex"), { once: true });
  region.focus();
}
