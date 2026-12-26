import { describe, expect, it } from "vitest";

import { NAV_GROUPS, NAV_ITEMS, navGroupsFor, navItemsFor } from "./navigation";

describe("navItemsFor", () => {
  it("gives a driver exactly their own destinations", () => {
    const items = navItemsFor(["CaptureInspection"]);
    expect(items.map((i) => i.to)).toEqual(["/my"]);
  });

  it("gives a tenant-wide actor every destination they hold", () => {
    const admin = [
      "ViewFleet",
      "CaptureInspection",
      "ManageAssignments",
      "ManageAssets",
      "LogRetread",
      "ViewValuation",
      "ManageConfig",
      "ManageUsers",
    ];
    expect(navItemsFor(admin)).toEqual([...NAV_ITEMS]);
  });

  it("renders nothing for an actor with no capabilities", () => {
    expect(navItemsFor([])).toEqual([]);
  });

  it("ignores a capability it has no destination for", () => {
    expect(navItemsFor(["SomethingAddedLater"])).toEqual([]);
  });

  it("keeps registry order regardless of the order capabilities arrive in", () => {
    const forward = navItemsFor(["ViewFleet", "CaptureInspection"]);
    const reversed = navItemsFor(["CaptureInspection", "ViewFleet"]);
    expect(forward).toEqual(reversed);
  });

  it("offers the admin screens only to the capabilities that can use them", () => {
    const assets = navItemsFor(["ViewFleet", "ManageAssets"]).map((i) => i.to);
    expect(assets).toContain("/admin/units/new");
    expect(assets).not.toContain("/admin/users/new");

    const users = navItemsFor(["ViewFleet", "ManageUsers"]).map((i) => i.to);
    expect(users).toContain("/admin/users/new");

    expect(navItemsFor(["CaptureInspection"]).map((i) => i.to)).toEqual(["/my"]);
  });

  it("offers add-a-user, but not add-a-unit, to an actor holding InviteDriver alone", () => {
    const items = navItemsFor(["InviteDriver"]).map((i) => i.to);
    expect(items).toContain("/admin/users/new");
    expect(items).not.toContain("/admin/units/new");
  });

  it("offers Receipts to an actor holding ManageAssets, and not otherwise", () => {
    expect(navItemsFor(["ManageAssets"]).map((i) => i.to)).toContain("/fleet/tyres/receipts");
    expect(navItemsFor(["ViewFleet", "ViewValuation"]).map((i) => i.to)).not.toContain(
      "/fleet/tyres/receipts",
    );
  });

  it("offers Fleet settings to an actor holding ManageConfig, and not otherwise", () => {
    expect(navItemsFor(["ManageConfig"]).map((i) => i.to)).toEqual(["/settings"]);
    expect(navItemsFor(["ViewFleet", "ManageAssets"]).map((i) => i.to)).not.toContain("/settings");
  });

  it("labels the /fleet entry Units, not Vehicles", () => {
    const fleet = navItemsFor(["ViewFleet"]).find((i) => i.to === "/fleet");
    expect(fleet?.label).toBe("Units");
  });

  it("shows Units without Tyres to an actor who can view the fleet but not manage assets", () => {
    const items = navItemsFor(["ViewFleet"]).map((i) => i.to);
    expect(items).toContain("/fleet");
    expect(items).not.toContain("/fleet/tyres");
  });

  it("shows Tyres, labelled and gated on ManageAssets, to an actor who holds it", () => {
    const tyres = navItemsFor(["ViewFleet", "ManageAssets"]).find((i) => i.to === "/fleet/tyres");
    expect(tyres?.label).toBe("Tyres");
    expect(tyres?.capability).toBe("ManageAssets");
  });

  it("gives a controller both Units and Tyres, and a driver neither", () => {
    const controller = navItemsFor(["ViewFleet", "ManageAssets"]).map((i) => i.to);
    expect(controller).toContain("/fleet");
    expect(controller).toContain("/fleet/tyres");

    const driver = navItemsFor(["CaptureInspection"]).map((i) => i.to);
    expect(driver).not.toContain("/fleet");
    expect(driver).not.toContain("/fleet/tyres");
  });

  it("gives a ViewFleet holder the dashboard, the exceptions, Units, Rigs and Fitments, and nothing else", () => {
    const labels = navItemsFor(["ViewFleet"]).map((i) => i.label);
    expect(labels).toEqual(["Dashboard", "Exceptions", "Units", "Rigs", "Fitments"]);
  });

  it("gives a ViewFleet holder the Rigs destination", () => {
    const rigs = navItemsFor(["ViewFleet"]).find((i) => i.to === "/fleet/rigs");
    expect(rigs?.label).toBe("Rigs");
    expect(rigs?.capability).toBe("ViewFleet");
  });

  it("keeps Tyres, Rigs and Fitments in registry order for a ManageAssets holder", () => {
    const labels = navItemsFor(["ViewFleet", "ManageAssets"])
      .map((item) => item.label)
      .filter((label) => ["Tyres", "Rigs", "Fitments"].includes(label));
    expect(labels).toEqual(["Tyres", "Rigs", "Fitments"]);
  });

  it("gives a LogRetread holder Retreads alone", () => {
    const labels = navItemsFor(["LogRetread"]).map((i) => i.label);
    expect(labels).toEqual(["Retreads"]);
  });

  it("gives a ManageAssets holder Tyres, Receipts and Add a unit, without Units", () => {
    const labels = navItemsFor(["ManageAssets"]).map((i) => i.label);
    expect(labels).toEqual(["Tyres", "Receipts", "Add a unit"]);
  });
});

describe("navGroupsFor", () => {
  it("places every item in exactly one group, in registry order", () => {
    const grouped = NAV_GROUPS.flatMap((group) => group.paths);
    expect(grouped).toEqual(NAV_ITEMS.map((item) => item.to));
  });

  it("names the groups Overview, Fleet and Organisation, and leaves My inspections unnamed", () => {
    expect(NAV_GROUPS.map((group) => group.label)).toEqual([
      "Overview",
      "Fleet",
      undefined,
      "Organisation",
    ]);
    expect(NAV_GROUPS[2].paths).toEqual(["/my"]);
  });

  it("filters each group through navItemsFor and drops a group left empty", () => {
    const groups = navGroupsFor(["ViewFleet"]);
    expect(groups.map((group) => group.label)).toEqual(["Overview", "Fleet"]);
    expect(groups.flatMap((group) => group.items)).toEqual(navItemsFor(["ViewFleet"]));
  });

  it("gives a driver one unnamed group with their own destination", () => {
    const groups = navGroupsFor(["CaptureInspection"]);
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBeUndefined();
    expect(groups[0].items.map((item) => item.label)).toEqual(["My inspections"]);
  });
});
