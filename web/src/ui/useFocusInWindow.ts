import { useEffect, type RefObject } from "react";

import { innermostTrap } from "./focusTrap";
import { measureCovers } from "./useScrollPadding";

interface Place {
  field: Element;
  top: number;
  bottom: number;
  clear: { top: number; bottom: number };
}

function placeOfFocus(): Place | null {
  const field = document.activeElement;
  if (field === null || field === document.body || innermostTrap() !== null) return null;
  const { top, bottom } = field.getBoundingClientRect();
  const { scrollPaddingTop, scrollPaddingBottom } = getComputedStyle(document.documentElement);
  return {
    field,
    top: top + window.scrollY,
    bottom: bottom + window.scrollY,
    clear: {
      top: parseFloat(scrollPaddingTop) || 0,
      bottom: window.innerHeight - (parseFloat(scrollPaddingBottom) || 0),
    },
  };
}

const inSight = ({ top, bottom, clear }: Place) =>
  Math.min(bottom - window.scrollY, clear.bottom) - Math.max(top - window.scrollY, clear.top);

const fits = ({ top, bottom, clear }: Place) => bottom - top <= clear.bottom - clear.top;

export function useFocusInWindow(page: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (page.current === null || typeof ResizeObserver === "undefined") return;
    let last = placeOfFocus();
    const note = () => {
      last = placeOfFocus();
    };
    const observer = new ResizeObserver(() => {
      measureCovers();
      const now = placeOfFocus();
      if (
        last !== null &&
        now !== null &&
        fits(now) &&
        inSight(last) > 0 &&
        inSight(now) < inSight(last)
      ) {
        now.field.scrollIntoView({ block: "nearest" });
      }
      note();
    });
    observer.observe(page.current);
    document.addEventListener("focus", note, true);
    return () => {
      observer.disconnect();
      document.removeEventListener("focus", note, true);
    };
  }, [page]);
}
