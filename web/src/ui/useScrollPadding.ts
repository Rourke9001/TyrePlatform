import { useLayoutEffect, type RefObject } from "react";

const covers = new Set<() => void>();

export function measureCovers(): void {
  for (const cover of covers) cover();
}

export function useScrollPadding(
  ref: RefObject<HTMLElement | null>,
  edge: "top" | "bottom",
  active = true,
): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!active || el === null || typeof ResizeObserver === "undefined") return;
    const html = document.documentElement;
    const property = `--covered-${edge}`;
    const cover = () => {
      const height = el.getBoundingClientRect().height;
      html.style.setProperty(property, `calc(${height}px + var(--space-2))`);
    };
    covers.add(cover);
    cover();
    const observer = new ResizeObserver(cover);
    observer.observe(el);
    return () => {
      covers.delete(cover);
      observer.disconnect();
      html.style.removeProperty(property);
    };
  }, [ref, edge, active]);
}
