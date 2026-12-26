import { randomUUID } from "node:crypto";

import { expect, type APIResponse, type Locator, type Page, type Response } from "@playwright/test";

export const TENANT = "33333333-3333-3333-3333-333333333333";
export const CONTROLLER = "c8b320df-8f90-ce76-e180-9d35ea293a9c";
export const SANDBOX_DRIVER = "40f019ce-192e-92d1-5b15-2eb7b65369df";

export const ACTOR = { "X-Tenant-ID": TENANT, "X-User-ID": CONTROLLER };
export const DRIVER_ACTOR = { "X-Tenant-ID": TENANT, "X-User-ID": SANDBOX_DRIVER };

export function uniqueRunSuffix(): string {
  return randomUUID().slice(0, 8).toUpperCase();
}

export function postedResponse(page: Page, path: RegExp): Promise<Response> {
  return page.waitForResponse(
    (res) => path.test(new URL(res.url()).pathname) && res.request().method() === "POST",
  );
}

export function posted(page: Page, path: RegExp): Promise<Response> {
  return postedResponse(page, path).then((res) => {
    expect(res.ok()).toBeTruthy();
    return res;
  });
}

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

export const SANDBOX_SIZE = "295/80R22.5";
export const SANDBOX_PATTERN = "SBX Drive";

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

export const SANDBOX_DEPOT = "Sandbox Depot";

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

export function tileName(code: string, occupant: string): RegExp {
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^Position ${escape(code)}: ${escape(occupant)}(, .+)?$`);
}

export async function cellUnder(table: Locator, row: Locator, heading: string): Promise<Locator> {
  const column = table.getByRole("columnheader", { name: heading, exact: true });
  await expect(column, `the table has no "${heading}" column`).toBeVisible();
  const index = await column.evaluate((th: HTMLTableCellElement) => th.cellIndex);
  return row.getByRole("rowheader").or(row.getByRole("cell")).nth(index);
}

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
  homeDepotId?: string,
): Promise<string> {
  const created = (await apiPost(page, "/api/vehicles", {
    fleetNumber,
    unitKind,
    configurationId,
    homeDepotId,
  })) as { id: string };
  return created.id;
}

export interface MinimalInspectionOptions {
  vehicleId: string;
  positionId: string;
  treadCount: number;
}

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

export async function jpegFromPage(page: Page): Promise<Buffer> {
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 48;
    canvas.height = 32;
    const ctx = canvas.getContext("2d");
    if (ctx === null) throw new Error("no 2d context");
    ctx.fillStyle = "#336699";
    ctx.fillRect(0, 0, 48, 32);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.7));
    if (blob === null) throw new Error("no JPEG from the canvas");
    return [...new Uint8Array(await blob.arrayBuffer())];
  });
  return Buffer.from(bytes);
}
