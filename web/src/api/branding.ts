import { apiGet } from "./client";

export interface Branding {
  displayName: string;
  primaryColor: string;
  logoUrl: string | null;
}

export function fetchBranding(): Promise<Branding> {
  return apiGet<Branding>("/api/org/branding");
}
