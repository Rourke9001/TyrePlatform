import { endTrip as sendEndTrip, type Trip } from "@web/api/trips";
import type { Saveable } from "../../office";

export const endTrip: Saveable<Trip, Trip, Trip> = {
  what: "end this trip",
  check: (trip) => ({ body: trip }),
  send: (trip) => sendEndTrip(trip.id),
  told: ({ driver, motive }) =>
    `${driver.displayName}'s trip on ${motive.fleetNumber} has ended.`,
  putRight: ({ driver, motive }) => ({
    title: `End ${driver.displayName}'s trip?`,
    body: `${driver.displayName} comes off ${motive.fleetNumber} now. An ended trip cannot be opened again.`,
    action: "End the trip",
    keep: "Keep the trip open",
  }),
  refusals: { TY012: "server", TY028: "server" },
};
