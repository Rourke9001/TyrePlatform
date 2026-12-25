import { useEffect, useEffectEvent, useInsertionEffect, useRef, type RefObject } from "react";

const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "summary",
  "[tabindex]",
  "[contenteditable='true']",
].join(",");

function tabbable(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => el.getAttribute("tabindex") !== "-1" && el.closest("[hidden], [inert]") === null,
  );
}

type Opener = HTMLElement | SVGElement;

function focused(): Opener | null {
  const el = document.activeElement;
  return el instanceof HTMLElement || el instanceof SVGElement ? el : null;
}

const open: HTMLElement[] = [];

// Safari does not focus a button on click, so a caller that knows its opener
// passes returnTo.
export function useFocusTrap(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  onEscape: () => void,
  returnTo?: RefObject<Opener | null>,
): void {
  const escape = useEffectEvent(onEscape);
  const returnTarget = useEffectEvent(() => returnTo?.current ?? null);
  const opener = useRef<Opener | null>(null);
  useInsertionEffect(() => {
    if (!active) return;
    opener.current = focused();
  }, [active]);
  useEffect(() => {
    const root = ref.current;
    if (!active || root === null) return;
    let back = returnTarget() ?? opener.current;
    if (back === null || back === document.body || !back.isConnected) {
      const now = focused();
      if (now !== null && now !== document.body && !root.contains(now)) back = now;
    }
    open.push(root);
    if (!root.contains(document.activeElement)) root.focus();
    const innermost = () => open[open.length - 1] === root;

    const onKeyDown = (event: KeyboardEvent) => {
      if (!innermost()) return;
      if (event.key === "Escape") {
        if (event.defaultPrevented) return;
        event.preventDefault();
        escape();
        return;
      }
      if (event.key !== "Tab") return;
      event.preventDefault();
      const stops = tabbable(root);
      if (stops.length === 0) {
        root.focus();
        return;
      }
      const n = stops.length;
      const at =
        document.activeElement instanceof HTMLElement ? stops.indexOf(document.activeElement) : -1;
      const step = event.shiftKey ? -1 : 1;
      let next = at === -1 ? (event.shiftKey ? n - 1 : 0) : (at + step + n) % n;
      for (let tried = 0; tried < n; tried++) {
        stops[next].focus();
        if (document.activeElement === stops[next]) return;
        next = (next + step + n) % n;
      }
      root.focus();
    };
    const onFocusIn = (event: FocusEvent) => {
      if (innermost() && event.target instanceof Node && !root.contains(event.target)) {
        root.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("focusin", onFocusIn);
      open.splice(open.indexOf(root), 1);
      opener.current = null;
      if (back?.isConnected) back.focus();
    };
  }, [active, ref]);
}
