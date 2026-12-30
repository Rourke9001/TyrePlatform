import {
  useEffect,
  useEffectEvent,
  useInsertionEffect,
  useRef,
  useSyncExternalStore,
  type RefObject,
} from "react";

import { useScrollLock } from "./useScrollLock";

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

type Focusable = HTMLElement | SVGElement;

function tabbable(root: HTMLElement): Focusable[] {
  return Array.from(root.querySelectorAll<Focusable>(FOCUSABLE)).filter(
    (el) => el.getAttribute("tabindex") !== "-1" && el.closest("[hidden], [inert]") === null,
  );
}

function focused(): Focusable | null {
  const el = document.activeElement;
  return el instanceof HTMLElement || el instanceof SVGElement ? el : null;
}

const openTraps: HTMLElement[] = [];
const watchers = new Set<() => void>();

function trapsChanged(): void {
  for (const watcher of watchers) watcher();
}

function watchTraps(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => watchers.delete(watcher);
}

export function innermostTrap(): HTMLElement | null {
  return openTraps.filter((trap) => trap.isConnected).at(-1) ?? null;
}

export function useInnermostTrap(): HTMLElement | null {
  return useSyncExternalStore(watchTraps, innermostTrap);
}

// Safari does not focus a button on click, so a caller that knows its opener
// passes returnTo.
export function useFocusTrap(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  onEscape: () => void,
  returnTo?: RefObject<Focusable | null>,
): void {
  useScrollLock(active);
  const escape = useEffectEvent(onEscape);
  const returnTarget = useEffectEvent(() => returnTo?.current ?? null);
  const opener = useRef<Focusable | null>(null);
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
    openTraps.push(root);
    trapsChanged();
    if (!root.contains(document.activeElement)) root.focus();
    const innermost = () => openTraps[openTraps.length - 1] === root;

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
      const at = stops.findIndex((stop) => stop === document.activeElement);
      const step = event.shiftKey ? -1 : 1;
      let next = at === -1 ? (event.shiftKey ? n - 1 : 0) : (at + step + n) % n;
      for (let tried = 0; tried < n; tried++) {
        stops[next].focus();
        if (document.activeElement === stops[next]) {
          stops[next].scrollIntoView({ block: "nearest" });
          return;
        }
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
      openTraps.splice(openTraps.indexOf(root), 1);
      trapsChanged();
      opener.current = null;
      if (back?.isConnected) back.focus();
    };
  }, [active, ref]);
}
