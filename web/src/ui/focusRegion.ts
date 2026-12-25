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
