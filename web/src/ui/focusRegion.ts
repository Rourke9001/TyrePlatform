export function focusRegion(region: HTMLElement, options?: FocusOptions): void {
  if (region.hasAttribute("tabindex")) {
    region.focus(options);
    return;
  }
  const release = () => {
    if (document.activeElement === region) return;
    region.removeEventListener("blur", release);
    region.removeAttribute("tabindex");
  };
  region.setAttribute("tabindex", "-1");
  region.addEventListener("blur", release);
  region.focus(options);
}
