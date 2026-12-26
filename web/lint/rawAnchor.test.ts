// @vitest-environment node
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const eslint = new ESLint({ cwd: fileURLToPath(new URL("..", import.meta.url)) });

async function banned(filePath: string, code: string): Promise<number[]> {
  const results = await eslint.lintText(code, { filePath });
  return results
    .flatMap((r) => r.messages)
    .filter((m) => m.fatal === true || m.message.startsWith("A raw anchor loads the page again"))
    .map((m) => m.line);
}

const RAW = [
  'export const a = <a href="/my">My inspections</a>;',
  "export const b = <a href={path} />;",
  "export const c = <a {...rest}>x</a>;",
  'export const d = <p><a className="x" href="https://example.com">x</a></p>;',
].join("\n");

const ROUTED = [
  'export const a = <Link to="/my">My inspections</Link>;',
  'export const b = <Button to="/my">My inspections</Button>;',
  "export const c = <abbr>x</abbr>;",
].join("\n");

describe("the raw anchor ban", { timeout: 60_000 }, () => {
  it.each(["src/capture/CaptureDone.tsx", "src/shell/RouteErrorBoundary.tsx"])(
    "refuses every form of a raw anchor in %s",
    async (file) => {
      expect(await banned(file, RAW)).toEqual([1, 2, 3, 4]);
    },
  );

  it("passes a router link and a button that is one", async () => {
    expect(await banned("src/capture/CaptureDone.tsx", ROUTED)).toEqual([]);
  });
});
