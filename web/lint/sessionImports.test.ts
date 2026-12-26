// @vitest-environment node
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const eslint = new ESLint({ cwd: fileURLToPath(new URL("..", import.meta.url)) });

async function refused(filePath: string, line: string): Promise<boolean> {
  const results = await eslint.lintText(`${line}\n`, { filePath });
  const messages = results.flatMap((r) => r.messages);
  if (messages.some((m) => m.fatal)) throw new Error(`${filePath} did not parse: ${line}`);
  return messages.some(
    (m) =>
      m.message.includes("Only src/auth/oidc.ts imports the sign-in library") ||
      m.message.includes("Only src/auth/callback.ts writes the last driver"),
  );
}

const ONE_FILE_IN_EACH_LINT_BLOCK = [
  "src/fleet/RetreadQueue.tsx",
  "src/ui/Button.tsx",
  "src/ui/gallery/Gallery.tsx",
  "src/format/numbers.ts",
  "src/domain/side.ts",
  "src/time/tenantTime.ts",
  "src/api/client.ts",
  "src/shell/RouteErrorBoundary.tsx",
  "src/capture/CaptureFlow.tsx",
  "src/capture/outbox.ts",
  "src/dashboard/atRisk.view.ts",
  "src/driver/driver.view.ts",
];

const LIBRARY = [
  'import { UserManager } from "oidc-client-ts"; export const a = UserManager;',
  'import * as library from "oidc-client-ts"; export const a = library;',
  'import type { User } from "oidc-client-ts"; export type A = User;',
  'export { UserManager } from "oidc-client-ts";',
  'export * from "oidc-client-ts";',
  'export const a = () => import("oidc-client-ts");',
];

const LAST_DRIVER = [
  'import { rememberSubject } from "../api/token"; export const a = rememberSubject;',
  'import { rememberSubject as write } from "../api/token.ts"; export const a = write;',
  'import { rememberSubject } from "./token"; export const a = rememberSubject;',
  'import * as token from "../api/token"; export const a = token;',
  'export { rememberSubject } from "../api/token";',
  'export const a = async () => (await import("../api/token")).rememberSubject("x");',
  'export const a = async () => { const { rememberSubject } = await import("../api/token"); rememberSubject("x"); };',
];

describe("who may touch the sign-in session", { timeout: 120_000 }, () => {
  it("refuses the sign-in library and the last driver in every lint block", async () => {
    for (const file of ONE_FILE_IN_EACH_LINT_BLOCK) {
      expect(await refused(file, LIBRARY[0]), file).toBe(true);
      expect(await refused(file, LAST_DRIVER[0]), file).toBe(true);
    }
  });

  it("refuses every way of writing the import", async () => {
    for (const line of [...LIBRARY, ...LAST_DRIVER]) {
      expect(await refused("src/capture/CaptureFlow.tsx", line), line).toBe(true);
    }
  });

  it("lets the one module import each, and neither import the other", async () => {
    expect(await refused("src/auth/oidc.ts", LIBRARY[0])).toBe(false);
    expect(await refused("src/auth/oidc.ts", LAST_DRIVER[0])).toBe(true);
    expect(await refused("src/auth/callback.ts", LAST_DRIVER[0])).toBe(false);
    expect(await refused("src/auth/callback.ts", LIBRARY[0])).toBe(true);
  });

  it("lets a screen read the session, and a test helper plant one", async () => {
    const read = 'import { bearerMode } from "../api/token"; export const a = bearerMode;';
    expect(await refused("src/capture/CaptureFlow.tsx", read)).toBe(false);
    expect(await refused("src/test/librarySession.ts", LIBRARY[0])).toBe(false);
    expect(await refused("src/api/token.test.ts", LAST_DRIVER[2])).toBe(false);
  });
});
