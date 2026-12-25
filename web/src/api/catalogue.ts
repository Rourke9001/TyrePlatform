import { apiGet } from "./client";

export type PatternUse = "NEW" | "RETREAD" | "BOTH";

export interface TyreSize {
  id: string;
  name: string;
  platformCatalogueId: string | null;
}

export interface TyreBrand {
  id: string;
  name: string;
  platformCatalogueId: string | null;
}

export interface TyrePattern {
  id: string;
  name: string;
  brandId: string | null;
  appliesTo: PatternUse;
  platformCatalogueId: string | null;
}

export interface TyreCatalogue {
  sizes: TyreSize[];
  brands: TyreBrand[];
  patterns: TyrePattern[];
}

export function fetchTyreCatalogue(): Promise<TyreCatalogue> {
  return apiGet<TyreCatalogue>("/api/tyre-catalogue");
}
