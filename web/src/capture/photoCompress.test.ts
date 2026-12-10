import { afterEach, describe, expect, it, vi } from "vitest";

import { compressPhoto } from "./photoCompress";

// jsdom has no image decoder or canvas, so each is stood in for here; the
// browser test (e2e/photoCompress.spec.ts) runs the real ones.
function decodes(): void {
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(() => Promise.resolve({ width: 40, height: 30, close: () => undefined })),
  );
}

function canvasWith(drawImage: () => void, toBlob: (cb: (b: Blob | null) => void) => void): void {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage,
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(toBlob);
}

const opts = { maxDimensionPx: 40, qualityPct: 70 };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// TYRE-448: an encode that throws is a photograph not kept, never a store
// fault, so it answers as a null blob does.
describe("compressPhoto", () => {
  it("answers encode_failed when drawing the picture throws", async () => {
    decodes();
    canvasWith(
      () => {
        throw new Error("draw failed");
      },
      (cb) => cb(new Blob(["x"])),
    );
    await expect(compressPhoto(new Blob(["x"]), opts)).resolves.toEqual({
      ok: false,
      reason: "encode_failed",
    });
  });

  it("answers encode_failed when the encoded bytes cannot be read", async () => {
    decodes();
    const blob = new Blob(["x"]);
    vi.spyOn(blob, "arrayBuffer").mockRejectedValue(new Error("read failed"));
    canvasWith(
      () => undefined,
      (cb) => cb(blob),
    );
    await expect(compressPhoto(new Blob(["x"]), opts)).resolves.toEqual({
      ok: false,
      reason: "encode_failed",
    });
  });

  it("keeps a picture that encodes", async () => {
    decodes();
    canvasWith(
      () => undefined,
      (cb) => cb(new Blob(["jpeg"])),
    );
    const out = await compressPhoto(new Blob(["x"]), opts);
    expect(out.ok).toBe(true);
  });
});
