// Two things that the kit's panels and fields leave out, put right here for both sets. The plan names them for the kit.
import { useEffect } from "react";

const PANEL = ".tr-sheet, .tr-dialog";
const STOPS =
  "a[href], button:not([disabled]), input:not([disabled]):not([type='hidden']), select:not([disabled]), textarea:not([disabled]), summary, [tabindex], [contenteditable='true']";

// A panel keeps the Tab key to itself (ui/focusTrap.ts). From a line of text that only a script can focus, such as "Refreshed
// just now", it went to the first stop at the top. This goes on from the line's own place, as a page does (WCAG 2.4.3).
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
    // One in a closed fold takes no focus, so the one after it is tried.
    if (document.activeElement !== stop) continue;
    e.preventDefault();
    e.stopImmediatePropagation();
    return;
  }
  // Nothing is left that way, and the kit goes round.
}

// The kit writes what is wrong under a field, and a screen reader says it when the field takes the focus. After Enter in the
// field itself nothing moves, so nothing was said (ui/Field.tsx, WCAG 4.1.3).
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
    // In the capture phase on the window, so it answers before the kit does.
    window.addEventListener("keydown", onTab, true);
    document.addEventListener("submit", onSubmit, true);
    return () => {
      window.removeEventListener("keydown", onTab, true);
      document.removeEventListener("submit", onSubmit, true);
    };
  }, []);
}
