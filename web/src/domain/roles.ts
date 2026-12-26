const ROLE_LABELS: Record<string, string> = {
  DRIVER: "Driver",
  TECHNICIAN: "Technician",
  CONTROLLER: "Controller",
  DEPOT_MANAGER: "Depot manager",
  ORG_ADMIN: "Organisation admin",
  PLATFORM_ADMIN: "Platform admin",
};

export function roleLabel(code: string): string {
  return ROLE_LABELS[code] ?? code;
}
