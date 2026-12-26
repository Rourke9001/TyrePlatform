import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fetchTyreCatalogue } from "./catalogue";
import { respond } from "../test/fixtures";

describe("fetchTyreCatalogue", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads the catalogue in one GET and hands back its three lists in natural order", async () => {
    const size = (name: string) => ({ id: name, name, platformCatalogueId: "ps1" });
    const pattern = (name: string) => ({ ...size(name), brandId: null, appliesTo: "NEW" });
    const body = {
      sizes: [size("12R22.5"), size("315/80R22.5"), size("295/80R22.5"), size("1200R20")],
      brands: [size("Dunlop"), size("Apollo")],
      patterns: [pattern("SP10"), pattern("SP2")],
    };
    vi.mocked(fetch).mockResolvedValue(respond(200, body));

    const catalogue = await fetchTyreCatalogue();

    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("/api/tyre-catalogue");
    expect(init?.method).toBe("GET");
    expect(catalogue).toEqual({
      sizes: [size("12R22.5"), size("295/80R22.5"), size("315/80R22.5"), size("1200R20")],
      brands: [size("Apollo"), size("Dunlop")],
      patterns: [pattern("SP2"), pattern("SP10")],
    });
  });
});
