import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import {
  disposalsFor,
  disposeTyre,
  dispatchTyre,
  receiveTyres,
  returnTyreToStock,
  setTyreCost,
  transferTyre,
  fetchTyreRegister,
  fetchTyres,
  markReceiptCodes,
  markTyreCode,
  fetchTyreHistory,
} from "./tyres";
import { ApiError } from "./client";
import { respond, tyreHistoryRecord } from "../test/fixtures";

function respondNoContent(): Response {
  return new Response(null, { status: 204 });
}

function jsonBody(init: RequestInit | undefined): unknown {
  if (typeof init?.body !== "string") throw new Error("expected a JSON string body");
  return JSON.parse(init.body);
}

describe("the tyre register API module", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("fetchTyres", () => {
    it("reads the register with no filters and unwraps the envelope", async () => {
      vi.mocked(fetch).mockResolvedValue(
        respond(200, {
          tyres: [
            {
              id: "t1",
              displayCode: "H1-POS1",
              state: "IN_SERVICE",
              status: "OK",
              retreadCount: 0,
              sizeName: "295/80R22.5",
              brandName: "Bridgestone",
              patternName: "R150",
              receivedDate: "2026-01-01",
              awaitingCost: false,
            },
          ],
        }),
      );

      const tyres = await fetchTyres();

      expect(vi.mocked(fetch).mock.calls[0][0]).toBe("/api/tyres");
      expect(tyres).toHaveLength(1);
      expect(tyres[0].displayCode).toBe("H1-POS1");
    });

    it("narrows to the awaiting-cost backlog", async () => {
      vi.mocked(fetch).mockResolvedValue(respond(200, { tyres: [] }));

      await fetchTyres({ awaitingCost: true });

      expect(vi.mocked(fetch).mock.calls[0][0]).toBe("/api/tyres?awaitingCost=true");
    });

    it("omits awaitingCost from the query string when false", async () => {
      vi.mocked(fetch).mockResolvedValue(respond(200, { tyres: [] }));

      await fetchTyres({ awaitingCost: false });

      expect(vi.mocked(fetch).mock.calls[0][0]).toBe("/api/tyres");
    });

    it("resolves a display code as of a date", async () => {
      vi.mocked(fetch).mockResolvedValue(respond(200, { tyres: [] }));

      await fetchTyres({ code: "H1-POS1", on: "2026-01-01" });

      expect(vi.mocked(fetch).mock.calls[0][0]).toBe("/api/tyres?code=H1-POS1&on=2026-01-01");
    });

    it("carries a refusal's message and code", async () => {
      vi.mocked(fetch).mockResolvedValue(
        respond(403, { code: "forbidden", message: "ManageAssets is required" }),
      );

      const error = await fetchTyres().catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe("forbidden");
      expect((error as ApiError).message).toBe("ManageAssets is required");
    });
  });

  describe("fetchTyreRegister", () => {
    it("narrows to codes to mark and carries the queue's count", async () => {
      vi.mocked(fetch).mockResolvedValue(respond(200, { tyres: [], codesToMark: 3 }));

      const body = await fetchTyreRegister({ codesToMark: true });

      expect(vi.mocked(fetch).mock.calls[0][0]).toBe("/api/tyres?codesToMark=true");
      expect(body.codesToMark).toBe(3);
      expect(body.tyres).toEqual([]);
    });
  });

  describe("markTyreCode and markReceiptCodes", () => {
    it("posts one tyre's marking with its day and unwraps the marked tyres", async () => {
      vi.mocked(fetch).mockResolvedValue(
        respond(200, { tyres: [{ id: "t1", displayCode: "BAC-00001" }] }),
      );

      const marked = await markTyreCode("t1", { markedOn: "2026-10-01" });

      const [url, init] = vi.mocked(fetch).mock.calls[0];
      expect(url).toBe("/api/tyres/t1/code-marked");
      expect(jsonBody(init)).toStrictEqual({ markedOn: "2026-10-01" });
      expect(marked).toEqual([{ id: "t1", displayCode: "BAC-00001" }]);
    });

    it("posts a receipt's marking", async () => {
      vi.mocked(fetch).mockResolvedValue(
        respond(200, { tyres: [{ id: "t1", displayCode: "BAC-00001" }] }),
      );

      await markReceiptCodes("r1", {});

      const [url, init] = vi.mocked(fetch).mock.calls[0];
      expect(url).toBe("/api/tyre-receipts/r1/codes-marked");
      expect(jsonBody(init)).toStrictEqual({});
    });
  });

  describe("receiveTyres", () => {
    it("posts the intake body and unwraps the minted tyres", async () => {
      vi.mocked(fetch).mockResolvedValue(
        respond(201, { tyres: [{ id: "t1", displayCode: "H1-POS1" }] }),
      );

      const received = await receiveTyres({
        quantity: 2,
        sizeId: "s1",
        patternId: "p1",
        newTreadMm: "25.0",
        purchasePrice: "1500.00",
        costSource: "INVOICE",
      });

      const [url, init] = vi.mocked(fetch).mock.calls[0];
      expect(url).toBe("/api/tyres");
      expect(init?.method).toBe("POST");
      expect(jsonBody(init)).toEqual({
        quantity: 2,
        sizeId: "s1",
        patternId: "p1",
        newTreadMm: "25.0",
        purchasePrice: "1500.00",
        costSource: "INVOICE",
      });
      expect(received).toEqual([{ id: "t1", displayCode: "H1-POS1" }]);
    });

    it("carries a display-code-taken refusal's message and code", async () => {
      vi.mocked(fetch).mockResolvedValue(
        respond(409, {
          code: "display_code_taken",
          message: "an active tyre already carries that display code",
        }),
      );

      const error = await receiveTyres({
        quantity: 1,
        sizeId: "s1",
        patternId: "p1",
        newTreadMm: "25.0",
      }).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe("display_code_taken");
      expect((error as ApiError).message).toBe("an active tyre already carries that display code");
    });
  });

  describe("setTyreCost", () => {
    it("posts the cost under the tyre it belongs to and resolves with nothing", async () => {
      vi.mocked(fetch).mockResolvedValue(respondNoContent());

      const result = await setTyreCost("t1", { price: "1218.78", source: "INVOICE" });

      const [url, init] = vi.mocked(fetch).mock.calls[0];
      expect(url).toBe("/api/tyres/t1/cost");
      expect(init?.method).toBe("POST");
      expect(jsonBody(init)).toEqual({ price: "1218.78", source: "INVOICE" });
      expect(result).toBeUndefined();
    });

    it("carries TY013's message and code", async () => {
      vi.mocked(fetch).mockResolvedValue(
        respond(409, { code: "TY013", message: "this tyre already carries a cost" }),
      );

      const error = await setTyreCost("t1", { price: "1218.78", source: "INVOICE" }).catch(
        (e: unknown) => e,
      );

      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe("TY013");
      expect((error as ApiError).message).toBe("this tyre already carries a cost");
    });
  });

  describe("disposeTyre", () => {
    it("posts the disposal under the tyre it belongs to and resolves with nothing", async () => {
      vi.mocked(fetch).mockResolvedValue(respondNoContent());

      const result = await disposeTyre("t1", { disposal: "SCRAPPED", reason: "worn out" });

      const [url, init] = vi.mocked(fetch).mock.calls[0];
      expect(url).toBe("/api/tyres/t1/dispose");
      expect(init?.method).toBe("POST");
      expect(jsonBody(init)).toEqual({ disposal: "SCRAPPED", reason: "worn out" });
      expect(result).toBeUndefined();
    });

    it("carries TY012's message and code", async () => {
      vi.mocked(fetch).mockResolvedValue(
        respond(409, { code: "TY012", message: "no such transition from this state" }),
      );

      const error = await disposeTyre("t1", { disposal: "SOLD", proceeds: "500.00" }).catch(
        (e: unknown) => e,
      );

      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe("TY012");
      expect((error as ApiError).message).toBe("no such transition from this state");
    });
  });

  describe("dispatchTyre", () => {
    it("posts the dispatch under the tyre it moves and unwraps the opened job id", async () => {
      vi.mocked(fetch).mockResolvedValue(respond(201, { retreadJobId: "rj1" }));

      const result = await dispatchTyre("t1", { destination: "AT_RETREADER", depotId: "d1" });

      const [url, init] = vi.mocked(fetch).mock.calls[0];
      expect(url).toBe("/api/tyres/t1/dispatch");
      expect(init?.method).toBe("POST");
      expect(jsonBody(init)).toEqual({ destination: "AT_RETREADER", depotId: "d1" });
      expect(result).toEqual({ retreadJobId: "rj1" });
    });

    it("omits retreadJobId when the destination opens no job", async () => {
      vi.mocked(fetch).mockResolvedValue(respond(201, {}));

      const result = await dispatchTyre("t1", {
        destination: "AT_BREAKDOWN_SUPPLIER",
        depotId: "d2",
        sentOn: "2026-02-01",
      });

      expect(jsonBody(vi.mocked(fetch).mock.calls[0][1])).toEqual({
        destination: "AT_BREAKDOWN_SUPPLIER",
        depotId: "d2",
        sentOn: "2026-02-01",
      });
      expect(result.retreadJobId).toBeUndefined();
    });

    it("carries TY015's message and code", async () => {
      vi.mocked(fetch).mockResolvedValue(
        respond(409, { code: "TY015", message: "this casing has no retread left in it" }),
      );

      const error = await dispatchTyre("t1", {
        destination: "AT_RETREADER",
        depotId: "d1",
      }).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe("TY015");
    });
  });

  describe("returnTyreToStock", () => {
    it("posts the return under the tyre it belongs to and resolves with nothing", async () => {
      vi.mocked(fetch).mockResolvedValue(respondNoContent());

      const result = await returnTyreToStock("t1", { depotId: "d1" });

      const [url, init] = vi.mocked(fetch).mock.calls[0];
      expect(url).toBe("/api/tyres/t1/return");
      expect(init?.method).toBe("POST");
      expect(jsonBody(init)).toEqual({ depotId: "d1" });
      expect(result).toBeUndefined();
    });

    it("sends no depotId when the casing returns to where the register already has it", async () => {
      vi.mocked(fetch).mockResolvedValue(respondNoContent());

      await returnTyreToStock("t1", {});

      expect(jsonBody(vi.mocked(fetch).mock.calls[0][1])).toEqual({});
    });
  });

  describe("transferTyre", () => {
    it("posts the transfer under the tyre it moves and resolves with nothing", async () => {
      vi.mocked(fetch).mockResolvedValue(respondNoContent());

      const result = await transferTyre("t1", {
        toDepotId: "d2",
        occurredOn: "2026-11-20",
        backdateReason: "yard book",
      });

      const [url, init] = vi.mocked(fetch).mock.calls[0];
      expect(url).toBe("/api/tyres/t1/transfer");
      expect(init?.method).toBe("POST");
      expect(jsonBody(init)).toStrictEqual({
        toDepotId: "d2",
        occurredOn: "2026-11-20",
        backdateReason: "yard book",
      });
      expect(result).toBeUndefined();
    });
  });

  describe("disposalsFor", () => {
    const labels = (state: string) => disposalsFor(state).map((d) => d.value);

    it("offers a sale from REMOVED alone, and scrap or loss from stock or removed", () => {
      expect(labels("REMOVED")).toStrictEqual(["SCRAPPED", "SOLD", "LOST"]);
      expect(labels("IN_STOCK")).toStrictEqual(["SCRAPPED", "LOST"]);
      expect(labels("AT_BREAKDOWN_SUPPLIER")).toStrictEqual([]);
    });
  });
});

describe("fetchTyreHistory", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads one tyre's history by its id", async () => {
    vi.mocked(fetch).mockResolvedValue(respond(200, tyreHistoryRecord()));

    const got = await fetchTyreHistory("t9");

    expect(vi.mocked(fetch).mock.calls[0][0]).toBe("/api/tyres/t9/history");
    expect(got).toStrictEqual(tyreHistoryRecord());
  });
});
