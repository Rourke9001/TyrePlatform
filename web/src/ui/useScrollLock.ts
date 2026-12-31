import { useLayoutEffect } from "react";

let locks = 0;

export function useScrollLock(active: boolean): void {
  useLayoutEffect(() => {
    if (!active) return;
    const html = document.documentElement;
    if (locks === 0) {
      const withScrollbar = html.clientWidth;
      html.style.overflow = "hidden";
      html.style.paddingRight = `${html.clientWidth - withScrollbar}px`;
    }
    locks += 1;
    return () => {
      locks -= 1;
      if (locks > 0) return;
      html.style.overflow = "";
      html.style.paddingRight = "";
    };
  }, [active]);
}
