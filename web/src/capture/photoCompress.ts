import { PHOTO_MAX_BYTES } from "../api/photos";

export type CompressResult =
  | { ok: true; bytes: ArrayBuffer }
  | { ok: false; reason: "undecodable" | "encode_failed" | "too_large" };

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
    return { ok: false, reason: "encode_failed" };
  } finally {
    bitmap.close();
  }
}
