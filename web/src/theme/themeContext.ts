import { createContext, useContext } from "react";
import type { Branding } from "../api/branding";
import type { BrandTheme } from "./derive";

export interface ThemeContextValue {
  branding: Branding;
  theme: BrandTheme;
}

export const ThemeContext = createContext<ThemeContextValue | null>(null);

export function useBranding(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error("useBranding must be used inside ThemeProvider");
  }
  return ctx;
}
