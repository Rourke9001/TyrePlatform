import { byNaturalCode } from "../format/naturalOrder";
import { inNaturalOrder, type TyreCatalogue } from "./catalogue";
import { apiGet } from "./client";
import type { Money } from "./money";

interface FleetSettingsFleet {
  timezone: string;
  currency: string;
  pressureUnit: string;
  distanceUnit: string;
  historyHorizon: string | null;
}

interface ThresholdInForce {
  operatingGroupName: string | null;
  axleClass: string | null;
  removalThresholdMm: number;
  warningThresholdMm: number | null;
  maxRetreads: number;
  retreadsPermitted: boolean;
  effectiveFrom: string | null;
}

export interface ConsentCurrent {
  purpose: string;
  granted: boolean;
  noticeVersion: string;
  givenAt: string;
}

interface PriceInForce {
  sizeName: string;
  brandName: string | null;
  typicalPrice: Money | null;
  effectiveFrom: string;
}

export interface FleetSettingsBody {
  fleet: FleetSettingsFleet;
  thresholds: ThresholdInForce[];
  consent: ConsentCurrent[];
  priceList: PriceInForce[];
  catalogue: TyreCatalogue;
  moneyVisible: boolean;
  photos: FleetSettingsPhotos;
}

interface FleetSettingsPhotos {
  requirement: string | null;
  maxPerPosition: number | null;
}

function bySizeThenBrand(a: PriceInForce, b: PriceInForce): number {
  return (
    byNaturalCode(a.sizeName, b.sizeName) || byNaturalCode(a.brandName ?? "", b.brandName ?? "")
  );
}

export async function fetchFleetSettings(): Promise<FleetSettingsBody> {
  const body = await apiGet<FleetSettingsBody>("/api/fleet-settings");
  return {
    ...body,
    priceList: [...body.priceList].sort(bySizeThenBrand),
    catalogue: inNaturalOrder(body.catalogue),
  };
}
