import { expect, test } from "@playwright/test";

import { exifSegment, spliceAfterSoi } from "./exifJpeg";

test.skip(({ isMobile }) => !isMobile, "the compression path is the phone's");

const SEGMENT = exifSegment({ orientation: 6, gpsLatitude: [33, 55, 0] });

test("a sideways photograph comes out upright, scaled, under the cap and with no EXIF", async ({
  page,
}) => {
  await page.goto("/");
  const modulePath = "/src/capture/photoCompress.ts";

  const original = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 32;
    const ctx = canvas.getContext("2d");
    if (ctx === null) throw new Error("no 2d context");
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(0, 0, 32, 32);
    ctx.fillStyle = "#0000ff";
    ctx.fillRect(32, 0, 32, 32);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.95));
    if (blob === null) throw new Error("no JPEG from the canvas");
    return [...new Uint8Array(await blob.arrayBuffer())];
  });
  const input = spliceAfterSoi(original, SEGMENT);

  const got = await page.evaluate(
    async ({ bytes, path }) => {
      const file = new Blob([new Uint8Array(bytes)], { type: "image/jpeg" });

      async function decodeWithImgElement(blob: Blob): Promise<HTMLImageElement> {
        const img = new Image();
        img.src = URL.createObjectURL(blob);
        await img.decode();
        return img;
      }
      const control = await decodeWithImgElement(file);

      type Compress = (
        file: Blob,
        opts: { maxDimensionPx: number; qualityPct: number },
        maxBytes?: number,
      ) => Promise<{ ok: true; bytes: ArrayBuffer } | { ok: false; reason: string }>;
      const { compressPhoto } = (await import(/* @vite-ignore */ path)) as {
        compressPhoto: Compress;
      };

      const out = await compressPhoto(file, { maxDimensionPx: 40, qualityPct: 70 });
      if (!out.ok)
        return { control: [control.naturalWidth, control.naturalHeight], out: out.reason };
      const outBytes = new Uint8Array(out.bytes);
      const img = await decodeWithImgElement(new Blob([outBytes], { type: "image/jpeg" }));
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (ctx === null) throw new Error("no 2d context");
      ctx.drawImage(img, 0, 0);
      const at = (x: number, y: number) => [...ctx.getImageData(x, y, 1, 1).data.slice(0, 3)];
      const exif = [...new TextEncoder().encode("Exif\0\0")];
      const hasExif = outBytes.some((_, i) => exif.every((b, j) => outBytes[i + j] === b));

      const tooLarge = await compressPhoto(file, { maxDimensionPx: 40, qualityPct: 70 }, 1);
      const text = await compressPhoto(new Blob(["not a picture"], { type: "text/plain" }), {
        maxDimensionPx: 40,
        qualityPct: 70,
      });
      return {
        control: [control.naturalWidth, control.naturalHeight],
        size: [img.naturalWidth, img.naturalHeight],
        top: at(Math.floor(img.naturalWidth / 2), 4),
        bottom: at(Math.floor(img.naturalWidth / 2), img.naturalHeight - 5),
        hasExif,
        length: outBytes.length,
        tooLarge: tooLarge.ok ? "ok" : tooLarge.reason,
        text: text.ok ? "ok" : text.reason,
      };
    },
    { bytes: input, path: modulePath },
  );

  expect(
    got.control,
    "this browser turns the 64 by 32 original by its EXIF, so an upright result is not luck",
  ).toEqual([32, 64]);
  expect(got).toMatchObject({
    size: [20, 40],
    hasExif: false,
    tooLarge: "too_large",
    text: "undecodable",
  });
  const [r1, g1, b1] = got.top ?? [];
  expect(r1).toBeGreaterThan(200);
  expect(Math.max(g1, b1)).toBeLessThan(80);
  const [r2, g2, b2] = got.bottom ?? [];
  expect(b2).toBeGreaterThan(200);
  expect(Math.max(r2, g2)).toBeLessThan(80);
  expect(got.length).toBeLessThanOrEqual(1024 * 1024);
});
