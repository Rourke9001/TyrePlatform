import { describe, expect, it } from "vitest";

import { appStyles } from "./appStyles";

const built = () =>
  new DOMParser().parseFromString(
    '<link rel="preload" as="style" crossorigin href="/assets/index-1.css"><style id="after"></style>',
    "text/html",
  );
const sheetOf = (page: Document) => page.querySelector('link[rel="stylesheet"]');

async function told(page: Document) {
  const states: string[] = [];
  void appStyles(page).then(() => states.push("ready"));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  await settle();
  return { states, settle };
}

describe("the app's own styles", () => {
  it("are ready once the stylesheet that the build named early has loaded", async () => {
    const page = built();
    const { states, settle } = await told(page);
    const sheet = sheetOf(page);
    expect(sheet?.getAttribute("href")).toBe("/assets/index-1.css");
    expect(sheet?.getAttribute("crossorigin")).toBe("");
    expect(sheet?.nextElementSibling?.id).toBe("after");
    expect(states).toEqual([]);
    sheet?.dispatchEvent(new Event("load"));
    await settle();
    expect(states).toEqual(["ready"]);
  });

  it("are never ready when the stylesheet fails", async () => {
    const page = built();
    const { states, settle } = await told(page);
    sheetOf(page)?.dispatchEvent(new Event("error"));
    await settle();
    expect(states).toEqual([]);
  });

  it("are ready at once in development, where no file holds them", async () => {
    const { states } = await told(document.implementation.createHTMLDocument());
    expect(states).toEqual(["ready"]);
  });
});
