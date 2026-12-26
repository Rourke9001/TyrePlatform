// @vitest-environment node
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const eslint = new ESLint({ cwd: fileURLToPath(new URL("..", import.meta.url)) });

async function refused(code: string, filePath: string): Promise<number> {
  const messages = (await eslint.lintText(`${code}\n`, { filePath })).flatMap((r) => r.messages);
  const fatal = messages.find((m) => m.fatal);
  if (fatal) throw new Error(`${filePath}: the planted file did not parse: ${fatal.message}`);
  return messages.filter(
    (m) => m.ruleId === "no-restricted-syntax" && m.message.startsWith("Only src/shell/RouteTitle"),
  ).length;
}

const write = 'document.title = "Tyres";';

describe("a write to the page's title", { timeout: 60_000 }, () => {
  it.each([
    write,
    'document["title"] = "Tyres";',
    'document.title += ", late";',
    'window.document.title = "Tyres";',
    'globalThis["document"].title = "Tyres";',
    '[document.title] = ["Tyres"];',
    '({ page: document.title } = { page: "Tyres" });',
    '({ page: document.title = "Tyres" } = {});',
    'Object.assign(document, { title: "Tyres" });',
  ])("is refused in a screen: %s", async (code) => {
    expect(await refused(code, "src/dashboard/Dashboard.tsx")).toBe(1);
  });

  it.each(["src/time/tenantTime.ts", "src/shell/RouteErrorBoundary.tsx", "src/ui/AppShell.tsx"])(
    "is refused in %s, which has its own list of bans",
    async (path) => {
      expect(await refused(write, path)).toBe(1);
    },
  );

  it.each(["src/shell/RouteTitle.tsx", "src/routes.test.tsx"])("is allowed in %s", async (path) => {
    expect(await refused(write, path)).toBe(0);
  });

  it("is not seen in a read, or in another object's title", async () => {
    const code =
      'export const now = document.title;\nexport const card = { title: "" };\ncard.title = now;';
    expect(await refused(code, "src/dashboard/Dashboard.tsx")).toBe(0);
  });
});
