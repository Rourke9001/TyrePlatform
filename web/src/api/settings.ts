import type { TyreCatalogue } from "./catalogue";
import { apiGet } from "./client";
import type { Money } from "./money";

export interface FleetSettingsFleet {
  timezone: string;
  currency: string;
  pressureUnit: string;
  distanceUnit: string;
  historyHorizon: string | null;
}

export interface ThresholdInForce {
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

export interface PriceInForce {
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
  photos?: FleetSettingsPhotos;
}

export interface FleetSettingsPhotos {
  requirement: string;
  maxPerPosition: number;
}

export function fetchFleetSettings(): Promise<FleetSettingsBody> {
  return apiGet<FleetSettingsBody>("/api/fleet-settings");
}
