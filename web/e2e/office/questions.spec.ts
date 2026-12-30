import { expect, test, type Locator, type Page } from "@playwright/test";

import { actAsSandboxUser } from "../admin";
import { scrollTop } from "../menu";
import {
  apiGet,
  configFor,
  createUnit,
  inspectedTruck,
  SANDBOX_CONTROLLER,
  SANDBOX_CONTROLLER_HEADERS,
  uniqueRunSuffix,
  type AxleConfiguration,
} from "../sandbox";

const WIDTHS = [390, 1280];
const QUESTIONS = [
  { opens: "End trip", keep: "Keep it going", action: "End trip" },
  { opens: "Log a rejected casing", keep: "Keep it at the retreader", action: "Reject and scrap" },
  { opens: "End rig, refused", keep: "Keep it coupled", action: "End rig" },
];

async function open(page: Page, opens: string): Promise<Locator> {
  await page.getByRole("button", { name: opens, exact: true }).first().click();
  const question = page.getByRole("dialog").and(page.locator("[aria-modal=true]"));
  await question.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  return question;
}

async function placeOf(target: Locator) {
  const box = await target.boundingBox();
  if (box === null) throw new Error("it has no box on screen");
  return box;
}

const placeAfterTheWheel = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(window.scrollY)));
      }),
  );

test.beforeEach(async ({ page }) => {
  await actAsSandboxUser(page, SANDBOX_CONTROLLER);
});

for (const width of WIDTHS) {
  test(`nothing moves under the finger while a question saves, ${width} wide`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/dev/design");
    for (const { opens, keep, action } of QUESTIONS) {
      const question = await open(page, opens);
      const act = question.getByRole("button", { name: action, exact: true });
      const stay = question.getByRole("button", { name: keep, exact: true });
      const places = async () => [await placeOf(question), await placeOf(act), await placeOf(stay)];

      const asked = await places();
      await act.click();
      await expect(act).toHaveAttribute("aria-busy", "true");
      expect(await places(), `${opens}, the first press`).toEqual(asked);

      if (opens === "End rig, refused") {
        await expect(question.getByRole("alert")).toBeVisible();
        const refused = await places();
        await act.click();
        await expect(act).toHaveAttribute("aria-busy", "true");
        expect(await places(), `${opens}, the press after a refusal`).toEqual(refused);
        await expect(question.getByRole("alert")).toBeVisible();
        await page.keyboard.press("Escape");
      }
      await expect(question).toHaveCount(0);
    }
  });

  test(`Tab goes through a question as the eye does, ${width} wide`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/dev/design");
    for (const { opens, keep, action } of QUESTIONS) {
      const question = await open(page, opens);
      const act = question.getByRole("button", { name: action, exact: true });
      const stay = question.getByRole("button", { name: keep, exact: true });
      await page.keyboard.press("Tab");
      await expect(stay).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(act).toBeFocused();
      const first = await placeOf(stay);
      const second = await placeOf(act);
      const beside = first.y === second.y && first.x < second.x;
      expect(beside || first.y < second.y, `${keep} stands before ${action}`).toBe(true);
      await page.keyboard.press("Escape");
      await expect(question).toHaveCount(0);
    }
  });
}

for (const [width, height] of [
  [844, 390],
  [640, 400],
  [427, 267],
  [390, 300],
  [320, 256],
] as const) {
  test(`whoever reaches a button of a question sees that it cannot be undone, ${width} by ${height}`, async ({
    page,
  }) => {
    const { unitId, inspectionId } = await inspectedTruck(
      page,
      `Q518-${width}-${uniqueRunSuffix()}`,
    );
    await page.setViewportSize({ width, height });
    await page.goto(`/fleet/units/${unitId}/inspections/${inspectionId}`);
    const question = await open(page, "Void inspection");
    const reason = question.getByRole("textbox", { name: "Reason" });
    const final = question.getByText("This cannot be undone.");
    const keep = question.getByRole("button", { name: "Keep it" });
    const act = question.getByRole("button", { name: "Void inspection" });

    await page.keyboard.press("Tab");
    await expect(reason).toBeFocused();
    await expect(reason).toBeInViewport({ ratio: 1 });
    await page.keyboard.type("Wrong truck");
    for (const button of [keep, act]) {
      await page.keyboard.press("Tab");
      await expect(button).toBeFocused();
      await expect(button).toBeInViewport({ ratio: 1 });
      await expect(final).toBeInViewport({ ratio: 1 });
    }

    const colleague = await page.request.post(`/api/inspections/${inspectionId}/void`, {
      headers: SANDBOX_CONTROLLER_HEADERS,
      data: { reason: "Read twice" },
    });
    expect(colleague.ok()).toBe(true);
    await page.keyboard.press("Enter");
    for (const part of [question.getByRole("alert"), final, act]) {
      await expect(part).toBeInViewport({ ratio: 1 });
    }
  });
}

test("whoever reaches a button of a long question has all its words and its field above it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto("/dev/design");
  const question = await open(page, "Close a problem");
  await page.keyboard.press("Tab");
  await expect(question.getByRole("textbox", { name: "What was done" })).toBeFocused();
  for (const name of ["Keep it open", "Close exception"]) {
    await page.keyboard.press("Tab");
    const button = question.getByRole("button", { name });
    await expect(button).toBeFocused();
    for (const part of [
      question.getByText("Tread below the threshold."),
      question.getByRole("textbox"),
      question.getByText("This cannot be undone."),
      button,
    ]) {
      await expect(part).toBeInViewport({ ratio: 1 });
    }
  }
});

test("whoever reaches the button that replaces a colleague's words has them all above it, on a small phone", async ({
  page,
}) => {
  const configs = (await apiGet(page, "/api/axle-configurations")) as AxleConfiguration[];
  const truck = `R531-${uniqueRunSuffix()}`;
  const unitId = await createUnit(page, truck, "HORSE", configFor(configs, "HORSE_6X4"));
  await page.setViewportSize({ width: 390, height: 500 });
  await page.goto(`/fleet/units/${unitId}`);
  const boxes = [
    { field: "registration", label: "Registration", theirs: "SBX777GP", yours: "SBX999GP" },
    {
      field: "description",
      label: "Description",
      theirs: "Brakes fail, keep it here until the workshop has signed",
      yours: "Long haul east, reefer",
    },
    { field: "bodyType", label: "Body type", theirs: "Flat deck", yours: "Tanker" },
    { field: "unitDescriptor", label: "Unit descriptor", theirs: "Link B", yours: "Link C" },
  ];
  for (const { label, yours } of boxes) {
    await page.getByRole("textbox", { name: label, exact: true }).fill(yours);
  }
  const colleague = await page.request.patch(`/api/vehicles/${unitId}`, {
    headers: SANDBOX_CONTROLLER_HEADERS,
    data: {
      ...Object.fromEntries(boxes.map(({ field, theirs }) => [field, theirs])),
      seen: Object.fromEntries(boxes.map(({ field }) => [field, ""])),
    },
  });
  expect(colleague.ok()).toBe(true);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText('Unit descriptor is now "Link B".')).toBeInViewport({ ratio: 1 });

  const question = await open(page, "Save changes");
  const act = question.getByRole("button", { name: "Replace and save" });
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(act).toBeFocused();
  await expect(act).toBeInViewport({ ratio: 1 });
  await expect(question.getByText('"Link B" becomes "Link C"')).toBeInViewport({ ratio: 1 });
});

for (const [layer, opens] of [
  ["a question", "End trip"],
  ["a sheet", "Open the bottom sheet"],
  ["a photo", "Open photo: LINK-A position 3"],
]) {
  test(`the page stays still behind ${layer}`, async ({ page }) => {
    await page.goto("/dev/design");
    const dialog = await open(page, opens);
    const place = await scrollTop(page);
    await page.mouse.move(400, 360);
    await page.mouse.wheel(0, -300);
    expect(await placeAfterTheWheel(page), "while it is open").toBe(place);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    const back = await scrollTop(page);
    await page.mouse.wheel(0, -300);
    expect(await placeAfterTheWheel(page), "once it is closed").toBe(back - 300);
  });
}

for (const [opens, marked] of [
  ["End trip", ["TRK-01", "TRL-01", "TRL-02"]],
  ["Log a rejected casing", ["T-104", "25 Dec 2026"]],
] as const) {
  test(`a code and a date each stand on one line in ${opens}, whatever the width`, async ({
    page,
  }) => {
    await page.goto("/dev/design");
    const question = await open(page, opens);
    for (let width = 320; width <= 480; width += 8) {
      await page.setViewportSize({ width, height: 900 });
      const linesOf = await question.evaluate((el, words) => {
        const found: Record<string, number> = {};
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
          for (const word of words) {
            const at = (node.textContent ?? "").indexOf(word);
            if (at === -1) continue;
            const range = document.createRange();
            range.setStart(node, at);
            range.setEnd(node, at + word.length);
            const lines = new Set(Array.from(range.getClientRects(), (r) => r.top)).size;
            found[word] = Math.max(found[word] ?? 0, lines);
          }
        }
        return found;
      }, marked);
      expect(linesOf, `${width} wide`).toEqual(Object.fromEntries(marked.map((w) => [w, 1])));
    }
  });
}

for (const width of [320, ...WIDTHS]) {
  test(`a long reference stays inside its question, ${width} wide`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/dev/design");
    const question = await open(page, "Log a rejected casing");
    await expect(question).toContainText("RPT-7731-CASING-4-OF-9-BLOEMFONTEIN-SHOP-2");
    const tooWide = await question.evaluate((el) =>
      [el, ...Array.from(el.querySelectorAll("*"))]
        .filter((part) => part.clientWidth > 0 && part.scrollWidth > part.clientWidth)
        .map((part) => part.className),
    );
    expect(tooWide).toEqual([]);
  });
}

test("a long, wide fleet number in a title stays inside its question, 320 wide", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const configs = (await apiGet(page, "/api/axle-configurations")) as AxleConfiguration[];
  const fleet = `MAMMOTH-WHM-${uniqueRunSuffix().slice(0, 6)}`;
  const unitId = await createUnit(page, fleet, "HORSE", configFor(configs, "HORSE_6X4"));
  await page.goto(`/fleet/units/${unitId}`);
  await page.getByRole("combobox", { name: "Status", exact: true }).selectOption("DISPOSED");
  await page.getByLabel("Reason", { exact: true }).fill("Sold");
  const question = await open(page, "Set status");
  await expect(question.getByRole("heading")).toHaveText(`Set ${fleet} to Disposed?`);
  const { needs, has } = await question.evaluate(async (el) => {
    await document.fonts.ready;
    return { needs: el.scrollWidth, has: el.clientWidth };
  });
  expect(needs).toBeLessThanOrEqual(has);
});
