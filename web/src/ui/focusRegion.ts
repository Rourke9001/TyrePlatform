// A click on blank space focuses the nearest ancestor with a tabindex, so the
// region has one only while it holds focus.
export function focusRegion(region: HTMLElement): void {
  const release = () => {
    if (document.activeElement === region) return;
    region.removeEventListener("blur", release);
    region.removeAttribute("tabindex");
  };
  region.setAttribute("tabindex", "-1");
  region.addEventListener("blur", release);
  region.focus();
}
