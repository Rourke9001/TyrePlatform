import { expect, it } from "vitest";

import limits from "../../../api/internal/httpapi/testdata/capture_limits.json";
import { PRESSURE_CEILING_KPA, TREAD_CEILING_MM } from "./entry";
import { DAYS_PER_MONTH } from "./history";

it("copies the limits the database holds", () => {
  expect({
    treadCeilingMm: TREAD_CEILING_MM,
    pressureCeilingKpa: PRESSURE_CEILING_KPA,
    daysPerMonth: DAYS_PER_MONTH,
  }).toEqual(limits);
});
