import { useLayoutEffect } from "react";

export function useScrollLock(active: boolean): void {
  useLayoutEffect(() => {
    if (!active) return;
    const html = document.documentElement;
    const withScrollbar = html.clientWidth;
    html.style.overflow = "hidden";
    html.style.paddingRight = `${html.clientWidth - withScrollbar}px`;
    return () => {
      html.style.overflow = "";
      html.style.paddingRight = "";
    };
  }, [active]);
}
