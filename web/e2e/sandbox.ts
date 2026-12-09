import { randomUUID } from "node:crypto";

import { expect, type APIResponse, type Page, type Response } from "@playwright/test";

// Sandbox Fleet fixture surface shared by fitments.spec.ts,
// observations.spec.ts, rigs.spec.ts, rotation.spec.ts, tasks.spec.ts and
// tyres.spec.ts. Specs never import each other (TYRE-80); this is where their
// common write-flow helpers live instead.

// Seed-derived ids, per admin.ts: md5('sbcontroller1') holds ViewFleet,
// ManageAssets and ManageAssignments, and md5('sbdriver1') is the Sandbox
// driver these flows nominate, schedule and submit as.
export const TENANT = "33333333-3333-3333-3333-333333333333";
export const CONTROLLER = "c8b320df-8f90-ce76-e180-9d35ea293a9c";
export const SANDBOX_DRIVER = "40f019ce-192e-92d1-5b15-2eb7b65369df";

// The dev actor headers a raw request has to state itself (admin.ts).
export const ACTOR = { "X-Tenant-ID": TENANT, "X-User-ID": CONTROLLER };
export const DRIVER_ACTOR = { "X-Tenant-ID": TENANT, "X-User-ID": SANDBOX_DRIVER };

export function postedResponse(page: Page, path: RegExp): Promise<Response> {
  return page.waitForResponse(
    (res) => path.test(new URL(res.url()).pathname) && res.request().method() === "POST",
  );
}

// Without the res.ok() check a step chained under this promise could pass on
// a 422 refusal as readily as on a real write.
export function posted(page: Page, path: RegExp): Promise<Response> {
  return postedResponse(page, path).then((res) => {
    expect(res.ok()).toBeTruthy();
    return res;
  });
}

// For calls expected to be refused (future-dated dispatch, INV-2's
// still-fitted check): posted()'s res.ok() would fail before the refusal text
// is read, so asserting the refusal here catches an unexpected success too.
export function postedRefusal(page: Page, path: RegExp): Promise<Response> {
  return postedResponse(page, path).then((res) => {
    expect(res.ok()).toBeFalsy();
    return res;
  });
}

export async function apiGet(
  page: Page,
  path: string,
  headers: Record<string, string> = ACTOR,
): Promise<unknown> {
  const res = await page.request.get(path, { headers });
  expect(res.ok(), await res.text()).toBeTruthy();
  return res.json();
}

// The tenant's day `days` back, as YYYY-MM-DD. Today is the server's: the
// removal forecast echoes app.tenant_today as its from when none is sent
// (resolveForecastWindow). The runner's clock never names the day
// (docs/lessons.md 2026-09-03); the step back is calendar arithmetic on
// that date alone.
export async function tenantDayAgo(page: Page, days: number): Promise<string> {
  const { from } = (await apiGet(page, "/api/analytics/removal-forecast")) as { from: string };
  const day = new Date(`${from}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - days);
  return day.toISOString().slice(0, 10);
}

export async function apiPost(page: Page, path: string, data: unknown): Promise<unknown> {
  const res = await page.request.post(path, { headers: ACTOR, data });
  expect(res.ok(), await res.text()).toBeTruthy();
  return res.json();
}

// FR-AUT-005 as amended: a nomination lets the Sandbox driver capture a unit
// no trip of theirs holds, and the rig it heads (spec, Capture). The task is
// due the tenant's today unless a day is named, so a submit with a reading
// on the unit closes it and the reach goes with it (U150).
export async function nominateSandboxDriver(
  page: Page,
  unitId: string,
  dueOn?: string,
): Promise<{ id: string }> {
  return (await apiPost(page, `/api/vehicles/${unitId}/inspection-tasks`, {
    nomineeUserId: SANDBOX_DRIVER,
    ...(dueOn === undefined ? {} : { dueOn }),
  })) as { id: string };
}

// The seeded catalogue entries a receive names (gen_seed_fixture.py,
// TYRE-318): app.receive_tyres refuses a receive without a size, a NEW
// pattern and a new tread. SBX Drive is the branded NEW pattern.
export const SANDBOX_SIZE = "295/80R22.5";
export const SANDBOX_PATTERN = "SBX Drive";

// Read by name through the endpoint the form uses, so a raw receive and the
// pickers name the same rows.
export async function sandboxCatalogue(page: Page): Promise<{ sizeId: string; patternId: string }> {
  const catalogue = (await apiGet(page, "/api/tyre-catalogue")) as {
    sizes: { id: string; name: string }[];
    patterns: { id: string; name: string }[];
  };
  const sizeId = catalogue.sizes.find((s) => s.name === SANDBOX_SIZE)?.id ?? "";
  const patternId = catalogue.patterns.find((p) => p.name === SANDBOX_PATTERN)?.id ?? "";
  expect(sizeId, `${SANDBOX_SIZE} is not in Sandbox's catalogue`).not.toBe("");
  expect(patternId, `${SANDBOX_PATTERN} is not in Sandbox's catalogue`).not.toBe("");
  return { sizeId, patternId };
}

// A receive names the depot or store that takes the stock while the fleet
// has one (B39, 000062). The Sandbox controller and admin hold no depot of
// their own, so the form pre-selects nothing and a spec chooses it.
export const SANDBOX_DEPOT = "Sandbox Depot";

// The second stock location, the destination of the transfer step (TYRE-100).
export const SANDBOX_STORE = "Sandbox Store";

export async function sandboxDepot(page: Page): Promise<string> {
  const depots = (await apiGet(page, "/api/depots")) as { id: string; name: string }[];
  const id = depots.find((d) => d.name === SANDBOX_DEPOT)?.id ?? "";
  expect(id, `${SANDBOX_DEPOT} is not among Sandbox's active depots`).not.toBe("");
  return id;
}

export interface AxleConfiguration {
  id: string;
  code: string;
}

export interface CaptureContext {
  positions: { id: string; isSpare: boolean }[];
  config: { treadReadingCount: number };
}

export interface Position {
  id: string;
  code: string;
  isSpare: boolean;
}

// A plan tile's name, which ends with the position's condition word once
// the unit's latest inspection is judged ("Position 5: TY100, Not read",
// TYRE-325), so a spec matches the code and occupant and lets any follow.
export function tileName(code: string, occupant: string): RegExp {
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^Position ${escape(code)}: ${escape(occupant)}(, .+)?$`);
}

// A fleet's axle configurations are tenant data (FR-VEH-002), so the ids are
// read rather than assumed. Only the codes the Sandbox seed plants are.
export function configFor(configs: AxleConfiguration[], code: string): string {
  const found = configs.filter((c) => c.code === code);
  expect(found, `no ${code} axle configuration in Sandbox Fleet`).not.toHaveLength(0);
  return found[0].id;
}

export async function createUnit(
  page: Page,
  fleetNumber: string,
  unitKind: string,
  configurationId: string,
): Promise<string> {
  const created = (await apiPost(page, "/api/vehicles", {
    fleetNumber,
    unitKind,
    configurationId,
  })) as { id: string };
  return created.id;
}

export interface MinimalInspectionOptions {
  vehicleId: string;
  positionId: string;
  treadCount: number;
}

// The body observations.spec.ts and tasks.spec.ts both post: one reading,
// treads filled from the tenant's configured count. A field a caller needs
// beyond that (task_id, combination_id, a fixed started_at) comes through as
// an override rather than a parameter of its own.
export function submitMinimalInspection(
  page: Page,
  headers: Record<string, string>,
  options: MinimalInspectionOptions & Record<string, unknown>,
): Promise<APIResponse> {
  const { vehicleId, positionId, treadCount, ...overrides } = options;
  return page.request.post("/api/inspections", {
    headers,
    data: {
      client_uuid: randomUUID(),
      vehicle_id: vehicleId,
      started_at: new Date(Date.now() - 120_000).toISOString(),
      submitted_at: new Date().toISOString(),
      duration_seconds: 120,
      readings: [
        {
          vehicle_id: vehicleId,
          position_id: positionId,
          tyre_id: null,
          pressure_kpa: 800,
          treads: Array.from({ length: treadCount }, (_, i) => 8 + i * 0.2),
        },
      ],
      ...overrides,
    },
  });
}
