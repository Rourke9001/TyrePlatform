import { describe, expect, it } from "vitest";

import { unitLabels } from "../../units/units";
import { readOdometer, readRequiredOdometer } from "./odometer";

const REQUIRED = "Enter the odometer: this unit needs a reading with every write.";
const MISSHAPEN =
  "Enter the odometer in whole kilometres, digits only, no spaces, commas, decimal point or units.";

describe("an odometer as typed", () => {
  it.each([
    ["nothing", "", { kind: "blank" }, { refusal: REQUIRED }],
    ["spaces", "   ", { kind: "blank" }, { refusal: REQUIRED }],
    ["words", "about 5000", { kind: "invalid" }, { refusal: MISSHAPEN }],
    ["a comma", "125,000", { kind: "invalid" }, { refusal: MISSHAPEN }],
    ["a decimal", "125000.5", { kind: "invalid" }, { refusal: MISSHAPEN }],
    ["digits with spaces round them", " 125000 ", { kind: "km", km: 125000 }, { km: 125000 }],
    ["zero", "0", { kind: "km", km: 0 }, { km: 0 }],
  ])("reads %s, and says what is wrong when a reading is required", (_, raw, reading, required) => {
    expect(readOdometer(raw)).toEqual(reading);
    expect(readRequiredOdometer(raw, unitLabels("KPA", "KM"))).toEqual(required);
  });
});
