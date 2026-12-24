import {
  removeFitment,
  type OpenFitment,
  type Removal,
  type Unit,
} from "@web/api/units";
import { occurredOnBody, WHY_REQUIRED } from "@web/fleet/occurredOn";
import {
  ODOMETER_REQUIRED,
  odometerRefusal,
  readOdometer,
} from "@web/fleet/unit/odometer";
import { formatCount } from "@web/format/numbers";
import type { UnitLabels } from "@web/units/units";
import type { Saveable } from "../../office";

export interface TakeOffTyped {
  reason: string;
  tread: string;
  odometer: string;
  day: string;
  why: string;
}

export const NOTHING_TYPED: TakeOffTyped = {
  reason: "",
  tread: "",
  odometer: "",
  day: "",
  why: "",
};

// What the rules read. The page passes these each time it draws, never out of
// state, so a rule reads the truck as it stands.
export interface TakeOffFacts {
  truck: Unit;
  position: string;
  tyre: OpenFitment;
  today: string;
  units: UnitLabels;
}

// app.remove_tyre's own sentences (000067). TY012 and TY014 each carry several
// reasons, so the code alone cannot say which one this is.
const ALREADY_OFF = "this fitment is already closed";
const LATE_WITHOUT_WHY = "a movement recorded for an earlier day records why";

export const takeOff = ({
  truck,
  position,
  tyre,
  today,
  units,
}: TakeOffFacts): Saveable<TakeOffTyped, Removal, void> => ({
  what: "take this tyre off",

  check(typed) {
    const tread = typed.tread.trim();
    if (typed.reason === "") return { fault: "Choose a reason.", at: "reason" };
    if (tread === "") return { fault: "Enter the tread.", at: "tread" };
    if (truck.hasOdometer && typed.odometer.trim() === "") {
      return { fault: ODOMETER_REQUIRED, at: "odometer" };
    }
    const odometer = readOdometer(truck.hasOdometer ? typed.odometer : "");
    if (!odometer.ok) return { fault: odometerRefusal(units), at: "odometer" };
    // CR-012: the distance this tyre ran is the difference between the two.
    const fitted = tyre.fittedOdometer;
    if (
      odometer.value !== undefined &&
      fitted !== null &&
      odometer.value < fitted
    ) {
      return {
        fault: `The odometer cannot be below ${formatCount(fitted)}, the reading this tyre was fitted at.`,
        at: "odometer",
      };
    }
    const occurred = occurredOnBody(typed.day, typed.why, today);
    if (occurred === null) return { fault: WHY_REQUIRED, at: "why" };
    return {
      body: {
        reason: typed.reason,
        treadMm: tread,
        odometer: odometer.value,
        occurredOn: occurred.occurredOn,
        backdateReason: occurred.why,
      },
    };
  },

  send: (removal) => removeFitment(tyre.fitmentId, removal),
  told: () =>
    `${tyre.displayCode} is off ${truck.fleetNumber}, position ${position}.`,
  putRight: "If that was a mistake, fit it again at the same position.",

  refusals: {
    TY009: "server",
    TY012: (_, said) =>
      said === ALREADY_OFF
        ? { fault: `${tyre.displayCode} is already off this truck.` }
        : { fault: said, at: "day" },
    TY014: (_, said) =>
      said === LATE_WITHOUT_WHY
        ? { fault: WHY_REQUIRED, at: "why" }
        : { fault: said },
  },
});
