// A picked photograph made into a JPEG the server takes (FR-OFF-017,
// TYRE-152 spec D7). A canvas holds only pixels, so the phone's location and
// every other EXIF field are gone from what is stored and sent; the browser
// test pins that (Lead's call 13).

import { PHOTO_MAX_BYTES } from "../api/photos";

export type CompressResult =
  | { ok: true; bytes: ArrayBuffer }
  | { ok: false; reason: "undecodable" | "encode_failed" | "too_large" };

// The steps down in quality when the first encoding passes the cap.
const STEP_DOWN_PCT = [0, 15, 30];

function encode(canvas: HTMLCanvasElement, qualityPct: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", qualityPct / 100));
}

export async function compressPhoto(
  file: Blob,
  opts: { maxDimensionPx: number; qualityPct: number },
  maxBytes: number = PHOTO_MAX_BYTES,
): Promise<CompressResult> {
  let bitmap: ImageBitmap;
  try {
    // from-image turns the picture upright by its EXIF orientation.
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return { ok: false, reason: "undecodable" };
  }
  try {
    const scale = Math.min(1, opts.maxDimensionPx / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (ctx === null) return { ok: false, reason: "encode_failed" };
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const step of STEP_DOWN_PCT) {
      const quality = opts.qualityPct - step;
      if (quality <= 0) break;
      const blob = await encode(canvas, quality);
      if (blob === null) return { ok: false, reason: "encode_failed" };
      if (blob.size <= maxBytes) return { ok: true, bytes: await blob.arrayBuffer() };
    }
    return { ok: false, reason: "too_large" };
  } catch {
    // A canvas or blob that throws kept nothing, as a null blob does, and is
    // no store fault (TYRE-448).
    return { ok: false, reason: "encode_failed" };
  } finally {
    bitmap.close();
  }
}
