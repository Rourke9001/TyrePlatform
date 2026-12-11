import { createContext, useContext, useEffect } from "react";

// WCAG 2.4.2, TYRE-457: a title names the page and the tenant, so a tab, a
// history entry and a screen reader's page announcement tell screens apart.
export function documentTitle(page: string, tenant: string): string {
  return `${page}, ${tenant}`;
}

// RouteTitle provides the setter. The route's component is the one writer of
// document.title, so no order between a parent's and a child's effects can
// leave a stale name.
export const RecordTitleContext = createContext<((title: string | null) => void) | null>(null);

// A record screen passes its heading once it is on screen, and null in every
// render that does not show it (pending, 404, failed load), so the title
// never names a record the page does not. A no-op outside a RouteTitle.
export function useRecordTitle(title: string | null): void {
  const set = useContext(RecordTitleContext);
  useEffect(() => {
    set?.(title);
    return () => set?.(null);
  }, [set, title]);
}
