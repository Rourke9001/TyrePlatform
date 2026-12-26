export interface NavItem {
  readonly to: string;
  readonly label: string;
  readonly capability: string | readonly string[];
}

export const NAV_ITEMS: readonly NavItem[] = [
  { to: "/", label: "Dashboard", capability: "ViewFleet" },
  { to: "/exceptions", label: "Exceptions", capability: "ViewFleet" },
  { to: "/fleet", label: "Units", capability: "ViewFleet" },
  { to: "/fleet/tyres", label: "Tyres", capability: "ManageAssets" },
  { to: "/fleet/tyres/receipts", label: "Receipts", capability: "ManageAssets" },
  { to: "/fleet/rigs", label: "Rigs", capability: "ViewFleet" },
  { to: "/fleet/fitments", label: "Fitments", capability: "ViewFleet" },
  { to: "/fleet/tyres/retreads", label: "Retreads", capability: "LogRetread" },
  { to: "/my", label: "My inspections", capability: "CaptureInspection" },
  { to: "/settings", label: "Fleet settings", capability: "ManageConfig" },
  { to: "/admin/units/new", label: "Add a unit", capability: "ManageAssets" },
  { to: "/admin/users/new", label: "Add a user", capability: ["ManageUsers", "InviteDriver"] },
] as const;

export function navItemsFor(capabilities: string[]): NavItem[] {
  const held = new Set(capabilities);
  return NAV_ITEMS.filter((item) =>
    typeof item.capability === "string"
      ? held.has(item.capability)
      : item.capability.some((capability) => held.has(capability)),
  );
}

export interface NavGroupSpec {
  readonly label?: string;
  readonly paths: readonly string[];
}

export const NAV_GROUPS: readonly NavGroupSpec[] = [
  { label: "Overview", paths: ["/", "/exceptions"] },
  {
    label: "Fleet",
    paths: [
      "/fleet",
      "/fleet/tyres",
      "/fleet/tyres/receipts",
      "/fleet/rigs",
      "/fleet/fitments",
      "/fleet/tyres/retreads",
    ],
  },
  { paths: ["/my"] },
  { label: "Organisation", paths: ["/settings", "/admin/units/new", "/admin/users/new"] },
];

export interface NavGroup {
  label?: string;
  items: NavItem[];
}

export function navGroupsFor(capabilities: string[]): NavGroup[] {
  const held = navItemsFor(capabilities);
  return NAV_GROUPS.map((group) => ({
    label: group.label,
    items: held.filter((item) => group.paths.includes(item.to)),
  })).filter((group) => group.items.length > 0);
}
