import { createContext, useContext, useEffect } from "react";

export function documentTitle(page: string, tenant: string): string {
  return `${page}, ${tenant}`;
}

export const PageNameContext = createContext("");

export const RecordTitleContext = createContext<((title: string | null) => void) | null>(null);

export function useRecordTitle(title: string | null): void {
  const set = useContext(RecordTitleContext);
  useEffect(() => {
    set?.(title);
    return () => set?.(null);
  }, [set, title]);
}
