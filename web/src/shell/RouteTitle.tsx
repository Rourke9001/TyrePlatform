import { useEffect, useState, type ReactNode } from "react";

import { useBranding } from "../theme/themeContext";
import { documentTitle, RecordTitleContext } from "./pageTitle";

// Each route names its page once, beside the route, outside its gate, so a
// refused or hidden route still names the page (WCAG 2.4.2, TYRE-457). A
// record screen below replaces the page name with its own through
// useRecordTitle.
export function RouteTitle({ page, children }: { page: string; children: ReactNode }) {
  const { branding } = useBranding();
  const [record, setRecord] = useState<string | null>(null);
  const tenant = branding.displayName;
  useEffect(() => {
    document.title = documentTitle(record ?? page, tenant);
  }, [record, page, tenant]);
  return <RecordTitleContext value={setRecord}>{children}</RecordTitleContext>;
}
