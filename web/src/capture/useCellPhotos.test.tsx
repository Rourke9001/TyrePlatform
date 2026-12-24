import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { heldPhoto, stubObjectUrls } from "../test/fixtures";
import * as queue from "./photoQueue";
import { inspectionEnded, readStorageFaults } from "./storageFaults";
import { useCellPhotos } from "./useCellPhotos";

const settings: queue.PhotoSettings = {
  requirement: "optional",
  maxPerPosition: 2,
  maxDimensionPx: 1600,
  jpegQualityPct: 70,
};

let urls: ReturnType<typeof stubObjectUrls>;
beforeEach(() => {
  urls = stubObjectUrls();
});
afterEach(() => {
  vi.restoreAllMocks();
});

function held(n: number) {
  return Array.from({ length: n }, (_, i) => {
    const row = heldPhoto({ clientUuid: `ph-${String(i + 1)}` });
    return { clientUuid: row.clientUuid, bytes: row.bytes };
  });
}

const ended = vi.fn();
const useP1Photos = (s: queue.PhotoSettings | null = settings) =>
  useCellPhotos("insp-1", "v1", "p1", s, ended);

// Spec D4: a cell's held photographs as the sheet shows them, and what
// adding and removing one answers.
describe("useCellPhotos", () => {
  it("shows each held photograph as one on the phone", async () => {
    vi.spyOn(queue, "heldPhotosAt").mockResolvedValue(held(2));
    const { result } = renderHook(() => useP1Photos());
    await waitFor(() => expect(result.current.photos).toHaveLength(2));
    expect(result.current.photos.map((p) => [p.id, p.state])).toEqual([
      ["ph-1", "saved"],
      ["ph-2", "saved"],
    ]);
    expect(result.current.photos[0].src).toMatch(/^blob:test\//);
    expect(result.current.room).toBe(0);
  });

  it("says the phone is short of space on no_room", async () => {
    vi.spyOn(queue, "heldPhotosAt").mockResolvedValue([]);
    vi.spyOn(queue, "addPhoto").mockResolvedValue({ ok: false, reason: "no_room" });
    const { result } = renderHook(() => useP1Photos());
    act(() => result.current.add([new File(["x"], "a.jpg")]));
    await waitFor(() => expect(result.current.storageLow).toBe(true));
    expect(result.current.refusal).toBeNull();
  });

  // TYRE-543: "no_draft" is the inspection on screen ended in another window,
  // which taking the photograph again cannot put right.
  it("leaves an inspection that has ended, with no refusal to retry", async () => {
    vi.spyOn(queue, "heldPhotosAt").mockResolvedValue([]);
    vi.spyOn(queue, "addPhoto").mockResolvedValue({ ok: false, reason: "no_draft" });
    const { result } = renderHook(() => useP1Photos());
    act(() => result.current.add([new File(["x"], "a.jpg")]));
    await waitFor(() => expect(ended).toHaveBeenCalledOnce());
    expect(result.current.refusal).toBeNull();
  });

  // CR-6: the notice is about the last try, so a photograph kept later, or
  // one removed, takes it away.
  it("takes the short-of-space notice away once a photograph is kept or removed", async () => {
    vi.spyOn(queue, "heldPhotosAt").mockResolvedValue([]);
    vi.spyOn(queue, "removeHeldPhoto").mockResolvedValue();
    const add = vi.spyOn(queue, "addPhoto").mockResolvedValue({ ok: false, reason: "no_room" });
    const { result } = renderHook(() => useP1Photos());
    act(() => result.current.add([new File(["x"], "a.jpg")]));
    await waitFor(() => expect(result.current.storageLow).toBe(true));
    add.mockResolvedValue({ ok: true, clientUuid: "ph-1" });
    act(() => result.current.add([new File(["x"], "b.jpg")]));
    await waitFor(() => expect(result.current.storageLow).toBe(false));

    add.mockResolvedValue({ ok: false, reason: "no_room" });
    act(() => result.current.add([new File(["x"], "c.jpg")]));
    await waitFor(() => expect(result.current.storageLow).toBe(true));
    act(() => result.current.remove("ph-1"));
    await waitFor(() => expect(result.current.storageLow).toBe(false));
  });

  // TYRE-448: the notice answers the last try, so a refusal after a short of
  // space takes the short-of-space notice away, and the other way round.
  it("answers only the last try when a refusal and short of space follow each other", async () => {
    vi.spyOn(queue, "heldPhotosAt").mockResolvedValue([]);
    const add = vi.spyOn(queue, "addPhoto").mockResolvedValue({ ok: false, reason: "no_room" });
    const { result } = renderHook(() => useP1Photos());
    act(() => result.current.add([new File(["x"], "a.jpg")]));
    await waitFor(() => expect(result.current.storageLow).toBe(true));

    add.mockResolvedValue({ ok: false, reason: "undecodable" });
    act(() => result.current.add([new File(["x"], "b.jpg")]));
    await waitFor(() => expect(result.current.refusal).not.toBeNull());
    expect(result.current.storageLow).toBe(false);

    add.mockResolvedValue({ ok: false, reason: "no_room" });
    act(() => result.current.add([new File(["x"], "c.jpg")]));
    await waitFor(() => expect(result.current.storageLow).toBe(true));
    expect(result.current.refusal).toBeNull();

    add.mockRejectedValue(new Error("estimate refused"));
    try {
      act(() => result.current.add([new File(["x"], "d.jpg")]));
      await waitFor(() => expect(result.current.refusal).not.toBeNull());
      expect(result.current.storageLow).toBe(false);
    } finally {
      inspectionEnded();
    }
  });

  // TYRE-448: two photographs kept at once can settle out of order, and the
  // notice answers the one taken last.
  it("answers the last try when an earlier one settles after it", async () => {
    vi.spyOn(queue, "heldPhotosAt").mockResolvedValue([]);
    const settles: ((r: queue.AddPhotoResult) => void)[] = [];
    vi.spyOn(queue, "addPhoto").mockImplementation(
      () => new Promise((resolve) => settles.push(resolve)),
    );
    const { result } = renderHook(() => useP1Photos());
    act(() => result.current.add([new File(["x"], "a.jpg")]));
    act(() => result.current.add([new File(["x"], "b.jpg")]));
    expect(settles).toHaveLength(2);
    await act(async () => {
      settles[1]({ ok: false, reason: "limit" });
      await Promise.resolve();
    });
    await act(async () => {
      settles[0]({ ok: false, reason: "undecodable" });
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.adding).toBe(false));
    expect(result.current.refusal).toBe("This tyre has all the photos it can take.");
  });

  it("keeps the last try's photograph clear of an earlier try's refusal", async () => {
    const reads = vi.spyOn(queue, "heldPhotosAt").mockResolvedValue([]);
    const settles: ((r: queue.AddPhotoResult) => void)[] = [];
    vi.spyOn(queue, "addPhoto").mockImplementation(
      () => new Promise((resolve) => settles.push(resolve)),
    );
    const { result } = renderHook(() => useP1Photos());
    act(() => result.current.add([new File(["x"], "a.jpg")]));
    act(() => result.current.add([new File(["x"], "b.jpg")]));
    reads.mockResolvedValue(held(1));
    await act(async () => {
      settles[1]({ ok: true, clientUuid: "ph-1" });
      await Promise.resolve();
    });
    await act(async () => {
      settles[0]({ ok: false, reason: "no_room" });
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.adding).toBe(false));
    expect(result.current.photos).toHaveLength(1);
    expect(result.current.refusal).toBeNull();
    expect(result.current.storageLow).toBe(false);
  });

  // CR-7: a read inside addPhoto that rejects kept nothing, and says so as a
  // failed write does.
  it("says the photo was not kept when keeping it rejects", async () => {
    vi.spyOn(queue, "heldPhotosAt").mockResolvedValue([]);
    vi.spyOn(queue, "addPhoto").mockRejectedValue(new Error("estimate refused"));
    const { result } = renderHook(() => useP1Photos());
    try {
      act(() => result.current.add([new File(["x"], "a.jpg")]));
      await waitFor(() =>
        expect(result.current.refusal).toBe("Could not keep that photo. Take it again."),
      );
      expect(result.current.adding).toBe(false);
      expect(readStorageFaults().degraded).toBe(true);
    } finally {
      inspectionEnded();
    }
  });

  // TYRE-448: a photograph the store failed to write is a failed write, as
  // a reading's is.
  it("reports a failed photo write as the store not saving", async () => {
    vi.spyOn(queue, "heldPhotosAt").mockResolvedValue([]);
    vi.spyOn(queue, "addPhoto").mockResolvedValue({ ok: false, reason: "write_failed" });
    const { result } = renderHook(() => useP1Photos());
    try {
      act(() => result.current.add([new File(["x"], "a.jpg")]));
      await waitFor(() =>
        expect(result.current.refusal).toBe("Could not keep that photo. Take it again."),
      );
      expect(readStorageFaults().degraded).toBe(true);
    } finally {
      inspectionEnded();
    }
  });

  it("says why another refusal kept nothing", async () => {
    vi.spyOn(queue, "heldPhotosAt").mockResolvedValue([]);
    const add = vi.spyOn(queue, "addPhoto").mockResolvedValue({ ok: false, reason: "limit" });
    const { result } = renderHook(() => useP1Photos());
    const file = new File(["x"], "a.jpg");
    act(() => result.current.add([file]));
    await waitFor(() =>
      expect(result.current.refusal).toBe("This tyre has all the photos it can take."),
    );
    expect(add).toHaveBeenCalledWith("insp-1", file, "v1", "p1", settings);
  });

  // TYRE-448: a Remove frees a slot, so the notice about the try before it,
  // such as a full tyre, is taken away.
  it("takes a refusal away once a photograph is removed", async () => {
    const reads = vi.spyOn(queue, "heldPhotosAt").mockResolvedValue(held(2));
    vi.spyOn(queue, "removeHeldPhoto").mockResolvedValue();
    vi.spyOn(queue, "addPhoto").mockResolvedValue({ ok: false, reason: "limit" });
    const { result } = renderHook(() => useP1Photos());
    await waitFor(() => expect(result.current.photos).toHaveLength(2));
    act(() => result.current.add([new File(["x"], "a.jpg")]));
    await waitFor(() =>
      expect(result.current.refusal).toBe("This tyre has all the photos it can take."),
    );
    reads.mockResolvedValue(held(2).slice(1));
    act(() => result.current.remove("ph-1"));
    await waitFor(() => expect(result.current.photos).toHaveLength(1));
    expect(result.current.refusal).toBeNull();
  });

  it("reloads after a removal and releases that photograph's address", async () => {
    const reads = vi.spyOn(queue, "heldPhotosAt").mockResolvedValue(held(2));
    vi.spyOn(queue, "removeHeldPhoto").mockResolvedValue();
    const { result } = renderHook(() => useP1Photos());
    await waitFor(() => expect(result.current.photos).toHaveLength(2));
    const gone = result.current.photos[0].src;
    reads.mockResolvedValue(held(2).slice(1));
    act(() => result.current.remove("ph-1"));
    await waitFor(() => expect(result.current.photos).toHaveLength(1));
    expect(urls.revoke).toHaveBeenCalledExactlyOnceWith(gone);
  });

  it("releases every address it made when the sheet closes", async () => {
    vi.spyOn(queue, "heldPhotosAt").mockResolvedValue(held(2));
    const { result, unmount } = renderHook(() => useP1Photos());
    await waitFor(() => expect(result.current.photos).toHaveLength(2));
    const made = result.current.photos.map((p) => p.src);
    unmount();
    expect(urls.revoke.mock.calls.map((c) => c[0]).sort()).toEqual(made.sort());
  });

  it("offers no room without settings", () => {
    vi.spyOn(queue, "heldPhotosAt").mockResolvedValue([]);
    const { result } = renderHook(() => useP1Photos(null));
    expect(result.current.room).toBe(0);
  });
});
