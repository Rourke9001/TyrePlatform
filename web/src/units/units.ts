import { useMemo } from "react";

import { useActor } from "../auth/actorContext";

export interface UnitLabels {
  pressure: string;
  distance: string;
  distanceWord: string;
}

const PRESSURE: Readonly<Partial<Record<string, string>>> = { KPA: "kPa" };
const DISTANCE: Readonly<Partial<Record<string, { short: string; word: string }>>> = {
  KM: { short: "km", word: "kilometres" },
};

export function unitLabels(
  pressureUnit: string | undefined,
  distanceUnit: string | undefined,
): UnitLabels {
  const pressure = pressureUnit ?? "KPA";
  const distance = distanceUnit ?? "KM";
  const known = DISTANCE[distance];
  return {
    pressure: PRESSURE[pressure] ?? pressure,
    distance: known?.short ?? distance,
    distanceWord: known?.word ?? distance,
  };
}

export function useUnitLabels(): UnitLabels {
  const actor = useActor();
  const pressure = actor?.pressureUnit;
  const distance = actor?.distanceUnit;
  return useMemo(() => unitLabels(pressure, distance), [pressure, distance]);
}
