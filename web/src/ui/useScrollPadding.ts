import { useEffect, type RefObject } from "react";

export function useScrollPadding(
  ref: RefObject<HTMLElement | null>,
  edge: "top" | "bottom",
  active = true,
): void {
  useEffect(() => {
    const el = ref.current;
    if (!active || el === null || typeof ResizeObserver === "undefined") return;
    const html = document.documentElement;
    const property = `scroll-padding-${edge}`;
    const observer = new ResizeObserver(() => {
      const height = el.getBoundingClientRect().height;
      html.style.setProperty(property, `calc(${height}px + var(--space-2))`);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      html.style.removeProperty(property);
    };
  }, [ref, edge, active]);
}
