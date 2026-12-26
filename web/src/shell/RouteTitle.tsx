import { useEffect, useState, type ReactNode } from "react";

import { useBranding } from "../theme/themeContext";
import { documentTitle, RecordTitleContext } from "./pageTitle";

export function RouteTitle({ page, children }: { page: string; children: ReactNode }) {
  const { branding } = useBranding();
  const [record, setRecord] = useState<string | null>(null);
  const tenant = branding.displayName;
  useEffect(() => {
    document.title = documentTitle(record ?? page, tenant);
  }, [record, page, tenant]);
  return <RecordTitleContext value={setRecord}>{children}</RecordTitleContext>;
}
