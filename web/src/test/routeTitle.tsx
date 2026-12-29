import type { ReactElement } from "react";

import { Page } from "../shell/Page";
import { deriveBrandTheme } from "../theme/derive";
import { ThemeContext } from "../theme/themeContext";

export const TEST_TENANT = "Sandbox Fleet";

export function withTitle(page: string, ui: ReactElement): ReactElement {
  const branding = { displayName: TEST_TENANT, primaryColor: "#E2202A", logoUrl: null };
  return (
    <ThemeContext value={{ branding, theme: deriveBrandTheme(branding.primaryColor) }}>
      <Page name={page}>{ui}</Page>
    </ThemeContext>
  );
}
