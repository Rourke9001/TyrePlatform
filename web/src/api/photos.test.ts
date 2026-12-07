import { beforeEach, describe, expect, it, vi } from "vitest";

import { uploadPhoto } from "./photos";

describe("uploadPhoto", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it("puts the bytes at the inspection's photograph, each query value encoded", async () => {
    vi.stubGlobal("fetch", vi.fn());
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ photoId: "p1" }), { status: 201 }),
    );

    await uploadPhoto(
      {
        inspectionClientUuid: "c-1",
        photoClientUuid: "p-1",
        vehicleId: "v 1",
        positionId: "pos/1",
        capturedAt: "2026-12-07T08:00:00.000Z",
        bytes: new Uint8Array([0xff, 0xd8, 0xff]).buffer,
      },
      { accessToken: null, subject: null },
    );

    const url = vi.mocked(fetch).mock.calls[0][0];
    if (typeof url !== "string") throw new Error("fetch was not given a string URL");
    expect(url).toContain(
      "/api/inspections/c-1/photos/p-1?vehicleId=v+1&positionId=pos%2F1&capturedAt=2026-12-07T08%3A00%3A00.000Z",
    );
    expect(vi.mocked(fetch).mock.calls[0][1]?.method).toBe("PUT");
  });
});
