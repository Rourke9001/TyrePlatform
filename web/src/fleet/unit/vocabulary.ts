import type { MountOrientation, VehicleStatus } from "../../api/units";

export const MOUNT_ORIENTATIONS: readonly { value: MountOrientation; label: string }[] = [
  { value: "MARK_OUTBOARD", label: "Mark outboard" },
  { value: "MARK_INBOARD", label: "Mark inboard" },
  { value: "UNKNOWN", label: "Unknown" },
];

export const UNIT_STATUSES: readonly { value: VehicleStatus; label: string }[] = [
  { value: "ACTIVE", label: "Active" },
  { value: "WORKSHOP", label: "Workshop" },
  { value: "INACTIVE", label: "Inactive" },
  { value: "DISPOSED", label: "Disposed" },
  { value: "PARKED", label: "Parked" },
  { value: "OUT_OF_SERVICE", label: "Out of service" },
];

export function isRetired(status: string): boolean {
  return status === "DISPOSED" || status === "INACTIVE";
}

export function orientationLabel(value: string): string {
  return MOUNT_ORIENTATIONS.find((o) => o.value === value)?.label ?? value;
}

export function taskDriverLabel(name: string | null, via: string | null): string {
  if (name === null) return "No driver";
  return via === "TRIP" ? name : `${name} (nominated)`;
}

export function taskStatusLabel(escalated: boolean, overdue: boolean): string {
  if (escalated && overdue) return "Escalated, overdue";
  if (escalated) return "Escalated";
  if (overdue) return "Overdue";
  return "Open";
}
