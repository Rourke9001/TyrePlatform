import type { ReactElement } from "react";

import { RouteTitle } from "../shell/RouteTitle";
import { deriveBrandTheme } from "../theme/derive";
import { ThemeContext } from "../theme/themeContext";

export const TEST_TENANT = "Sandbox Fleet";

export function withTitle(page: string, ui: ReactElement): ReactElement {
  const branding = { displayName: TEST_TENANT, primaryColor: "#E2202A", logoUrl: null };
  return (
    <ThemeContext value={{ branding, theme: deriveBrandTheme(branding.primaryColor) }}>
      <RouteTitle page={page}>{ui}</RouteTitle>
    </ThemeContext>
  );
}
