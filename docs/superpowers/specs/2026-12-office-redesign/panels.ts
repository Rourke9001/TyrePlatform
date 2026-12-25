import { useEffect } from "react";

const PANEL = ".tr-sheet, .tr-dialog";
const STOPS =
  "a[href], button:not([disabled]), input:not([disabled]):not([type='hidden']), select:not([disabled]), textarea:not([disabled]), summary, [tabindex], [contenteditable='true']";

function onTab(e: KeyboardEvent) {
  if (e.key !== "Tab" || e.altKey || e.ctrlKey || e.metaKey) return;
  const at = document.activeElement;
  const panel = at?.closest(PANEL);
  if (!at || !panel || at === panel) return;
  const stops = [...panel.querySelectorAll<HTMLElement>(STOPS)].filter(
    (x) =>
      x.getAttribute("tabindex") !== "-1" && !x.closest("[hidden], [inert]"),
  );
  if (stops.some((x) => x === at)) return;
  const way = e.shiftKey
    ? Node.DOCUMENT_POSITION_PRECEDING
    : Node.DOCUMENT_POSITION_FOLLOWING;
  const ahead = stops.filter((x) => at.compareDocumentPosition(x) & way);
  if (e.shiftKey) ahead.reverse();
  for (const stop of ahead) {
    stop.focus();
    if (document.activeElement !== stop) continue;
    e.preventDefault();
    e.stopImmediatePropagation();
    return;
  }
}

let region: HTMLElement | null = null;
function onSubmit() {
  const at = document.activeElement;
  const home = at?.closest(PANEL) ?? document.querySelector("main");
  if (!at || !home) return;
  if (region?.parentElement !== home) {
    region?.remove();
    region = document.createElement("div");
    region.className = "tr-vh";
    region.setAttribute("role", "status");
    home.append(region);
  }
  const box = region;
  box.textContent = "";
  setTimeout(() => {
    if (
      document.activeElement !== at ||
      at.getAttribute("aria-invalid") !== "true"
    )
      return;
    box.textContent = (at.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .filter((id) => id.endsWith("-error"))
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ");
  }, 150);
}

export function usePanels() {
  useEffect(() => {
    window.addEventListener("keydown", onTab, true);
    document.addEventListener("submit", onSubmit, true);
    return () => {
      window.removeEventListener("keydown", onTab, true);
      document.removeEventListener("submit", onSubmit, true);
    };
  }, []);
}
