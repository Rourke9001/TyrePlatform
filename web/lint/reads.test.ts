// @vitest-environment node
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const eslint = new ESLint({ cwd: fileURLToPath(new URL("..", import.meta.url)) });

const BANS = {
  dexie: "open Dexie",
  library: "imports the sign-in library",
  "last driver": "writes the last driver",
  read: "A page reads through Load",
  call: "Put the call in src/api/",
};
const TRIES = "Ask useFailure";
type Ban = keyof typeof BANS;

async function refusals(filePath: string, line: string): Promise<Ban[]> {
  const results = await eslint.lintText(`${line}\n`, { filePath });
  const messages = results.flatMap((r) => r.messages);
  if (messages.some((m) => m.fatal)) throw new Error(`${filePath} did not parse: ${line}`);
  return (Object.keys(BANS) as Ban[]).filter((ban) =>
    messages.some((m) => m.message.includes(BANS[ban])),
  );
}

async function bansOf(filePath: string): Promise<Ban[]> {
  const config = (await eslint.calculateConfigForFile(filePath)) as {
    rules: Record<string, [number, { patterns: { message: string }[] }]>;
  };
  const [, { patterns }] = config.rules["@typescript-eslint/no-restricted-imports"];
  return (Object.keys(BANS) as Ban[]).filter((ban) =>
    patterns.some((pattern) => pattern.message.includes(BANS[ban])),
  );
}

const ALL = Object.keys(BANS);
const without = (...allowed: Ban[]) => ALL.filter((ban) => !allowed.includes(ban as Ban));

const PAGE = "src/fleet/RetreadQueue.tsx";

describe("a page reads through Load", { timeout: 120_000 }, () => {
  it.each([
    "src/made-up/Page.tsx",
    "src/made-up/a.view.ts",
    "src/made-up/a.data.ts",
    PAGE,
    "src/fleet/rigs/RigForm.tsx",
    "src/dashboard/atRisk.view.ts",
    "src/driver/DriverHome.tsx",
    "src/office/reads.ts",
    "src/shell/Page.tsx",
    "src/time/tenantTime.ts",
    "src/ui/Button.tsx",
    "src/ui/gallery/Gallery.tsx",
    "src/format/numbers.ts",
    "src/domain/side.ts",
  ])("%s has all five import bans", async (file) => {
    expect(await bansOf(file)).toEqual(ALL);
  });

  it.each<[string, Ban[]]>([
    ["src/office/Load.tsx", ["read"]],
    ["src/fleet/unit/inspections.data.ts", ["read"]],
    ["src/fleet/unit/RotateForm.tsx", ["read"]],
    ["src/fleet/photos.data.ts", ["read"]],
    ["src/capture/useRigComposition.ts", ["read"]],
    ["src/auth/ActorProvider.tsx", ["read"]],
    ["src/theme/ThemeProvider.tsx", ["read"]],
    ["src/driver/driver.data.ts", ["read", "call"]],
    ["src/capture/captureContext.ts", ["read", "call"]],
    ["src/auth/me.ts", ["call"]],
    ["src/api/units.ts", ["call"]],
    ["src/capture/outbox.ts", ["dexie", "call"]],
    ["src/capture/draft.ts", ["dexie"]],
    ["src/auth/oidc.ts", ["library"]],
    ["src/auth/callback.ts", ["last driver"]],
  ])("%s may do only: %s", async (file, allowed) => {
    expect(await bansOf(file)).toEqual(without(...allowed));
  });

  it.each([
    'import { useQuery } from "@tanstack/react-query"; export const a = useQuery;',
    'import { useQueries as many } from "@tanstack/react-query"; export const a = many;',
    'import { useInfiniteQuery } from "@tanstack/react-query"; export const a = useInfiniteQuery;',
    'import { useSuspenseQuery } from "@tanstack/react-query"; export const a = useSuspenseQuery;',
    'import { QueryObserver } from "@tanstack/query-core"; export const a = QueryObserver;',
    'import * as query from "@tanstack/react-query"; export const a = query;',
    'export { useQuery } from "@tanstack/react-query";',
    'export { useQuery as ask } from "@tanstack/react-query";',
    'export * from "@tanstack/react-query";',
    'export const a = async () => (await import("@tanstack/react-query")).useQuery;',
  ])("refuses a read of its own: %s", async (line) => {
    expect(await refusals(PAGE, line)).toEqual(["read"]);
  });

  it.each([
    ...["apiGet", "apiGetBlob", "apiPatch", "apiPost", "apiPostAs", "apiPutBytesAs"].map(
      (name) => `import { ${name} } from "../api/client"; export const a = ${name};`,
    ),
    'import { apiGet as ask } from "../../api/client.ts"; export const a = ask;',
    'import * as client from "../api/client"; export const a = client;',
    'export { apiGet } from "../api/client";',
    'export * from "../api/client";',
    'export const a = async () => (await import("../api/client")).apiGet;',
    'export const a = async () => (await import("../api/client.ts")).apiGet;',
  ])("refuses a call of its own: %s", async (line) => {
    expect(await refusals(PAGE, line)).toEqual(["call"]);
  });

  it.each([
    'import { useMutation, useQueryClient } from "@tanstack/react-query"; export const a = [useMutation, useQueryClient];',
    'import { usePrefetchQuery } from "@tanstack/react-query"; export const a = usePrefetchQuery;',
    'import type { UseQueryResult } from "@tanstack/react-query"; export type A = UseQueryResult;',
    'import { ApiError } from "../api/client"; export const a = ApiError;',
    'import { fetchRigs } from "../api/combinations"; export const a = fetchRigs;',
  ])("lets a page have the rest: %s", async (line) => {
    expect(await refusals(PAGE, line)).toEqual([]);
  });

  it.each([
    ["src/fleet/unit/RotateForm.tsx", "export const a = (r: R) => r.failureReason === null;", true],
    ["src/office/Load.tsx", "export const a = ({ failureReason: last }: R) => last;", true],
    ["src/api/useFailure.ts", "export const a = ({ failureReason }: R) => failureReason;", false],
    [
      "src/fleet/unit/RotateForm.tsx",
      "export const a = (r: R) => ({ ...r, failureReason: null });",
      false,
    ],
  ])("%s works out a failure by itself: %s, refused %s", async (filePath, line, refused) => {
    const planted = `interface R { failureReason: Error | null }\n${line}\n`;
    const [{ messages }] = await eslint.lintText(planted, { filePath });
    expect(messages.some((m) => m.message.includes(TRIES))).toBe(refused);
  });

  it("holds for a file with an exception in what it may not do", async () => {
    const read = 'import { useQuery } from "@tanstack/react-query"; export const a = useQuery;';
    const call = 'import { apiGet } from "../api/client"; export const a = apiGet;';
    expect(await refusals("src/office/Load.tsx", read)).toEqual([]);
    expect(await refusals("src/office/Load.tsx", call)).toEqual(["call"]);
    expect(await refusals("src/auth/me.ts", call)).toEqual([]);
    expect(await refusals("src/auth/me.ts", read)).toEqual(["read"]);
    expect(await refusals("src/office/Load.test.tsx", read)).toEqual([]);
  });
});
