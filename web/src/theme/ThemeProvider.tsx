import { useEffect, useLayoutEffect, useMemo, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchBranding, type Branding } from "../api/branding";
import { getDevTenantId } from "../api/devTenant";
import { BRANDING_PREFIX, brandingTenant, devHeaderPath } from "../api/token";
import { deriveBrandTheme } from "./derive";
import { PLATFORM_BRAND, applyCssVars, brandVars } from "./tokens";
import { useActor } from "../auth/actorContext";
import { ThemeContext } from "./themeContext";
import "./fonts";

const PLATFORM_BRANDING: Branding = {
  displayName: "Tyre Track",
  primaryColor: PLATFORM_BRAND,
  logoUrl: null,
};

function brandingTenantKey(actorTenant: string | null): string | null {
  if (devHeaderPath()) return getDevTenantId() ?? "default";
  return brandingTenant() ?? actorTenant;
}

function cacheKey(tenantKey: string): string {
  return `${BRANDING_PREFIX}${tenantKey}`;
}

function readCachedBranding(tenantKey: string): Branding | null {
  try {
    const raw = window.localStorage.getItem(cacheKey(tenantKey));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as Branding).displayName === "string" &&
      typeof (parsed as Branding).primaryColor === "string"
    ) {
      return parsed as Branding;
    }
    return null;
  } catch {
    return null;
  }
}

function writeCachedBranding(tenantKey: string, branding: Branding): void {
  try {
    window.localStorage.setItem(cacheKey(tenantKey), JSON.stringify(branding));
  } catch {
    // Only the cached brand is lost.
  }
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const tenantKey = brandingTenantKey(useActor()?.tenantId ?? null);

  const cached = useMemo(
    () => (tenantKey === null ? null : readCachedBranding(tenantKey)),
    [tenantKey],
  );

  const query = useQuery({
    queryKey: ["branding", tenantKey ?? "unknown"],
    queryFn: fetchBranding,
    staleTime: 5 * 60 * 1000,
  });

  const branding = query.data ?? cached ?? PLATFORM_BRANDING;
  const theme = useMemo(() => deriveBrandTheme(branding.primaryColor), [branding.primaryColor]);

  useLayoutEffect(() => {
    applyCssVars(document.documentElement, brandVars(theme));
  }, [theme]);

  useEffect(() => {
    if (query.data && tenantKey !== null) writeCachedBranding(tenantKey, query.data);
  }, [tenantKey, query.data]);

  const value = useMemo(() => ({ branding, theme }), [branding, theme]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
