import { apiGet } from "./client";

type PatternUse = "NEW" | "RETREAD" | "BOTH";

interface TyreSize {
  id: string;
  name: string;
  platformCatalogueId: string | null;
}

interface TyreBrand {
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
