import { byNaturalCode } from "../format/naturalOrder";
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

function byName(a: { name: string }, b: { name: string }): number {
  return byNaturalCode(a.name, b.name);
}

export function inNaturalOrder(catalogue: TyreCatalogue): TyreCatalogue {
  return {
    sizes: [...catalogue.sizes].sort(byName),
    brands: [...catalogue.brands].sort(byName),
    patterns: [...catalogue.patterns].sort(byName),
  };
}

export async function fetchTyreCatalogue(): Promise<TyreCatalogue> {
  return inNaturalOrder(await apiGet<TyreCatalogue>("/api/tyre-catalogue"));
}
