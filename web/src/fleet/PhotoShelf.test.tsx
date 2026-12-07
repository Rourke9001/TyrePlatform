import { act, renderHook, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  jpegResponse,
  renderWithActor,
  requestedUrl,
  respond,
  stubObjectUrls,
  testQueryClient,
} from "../test/fixtures";
import { usePhotoSources } from "./photos.data";
import { PhotoShelf } from "./PhotoShelf";

let urls: ReturnType<typeof stubObjectUrls>;

beforeEach(() => {
  urls = stubObjectUrls();
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => {
  vi.unstubAllGlobals();
});

// Serves each photograph's bytes, and a 500 for an id in failing.
function servePhotos(failing: Set<string>) {
  vi.mocked(fetch).mockImplementation((input) => {
    const id = requestedUrl(input).split("/api/photos/")[1];
    return Promise.resolve(
      failing.has(id) ? respond(500, { code: "internal", message: "x" }) : jpegResponse(),
    );
  });
}

function photoReads(id: string): number {
  return vi
    .mocked(fetch)
    .mock.calls.filter(([input]) => requestedUrl(input) === `/api/photos/${id}`).length;
}

describe("PhotoShelf", () => {
  it("shows the loaded photographs and names the failed one", async () => {
    const failing = new Set(["b"]);
    servePhotos(failing);
    renderWithActor(
      <PhotoShelf
        photos={[
          { id: "a", caption: "Position 1", meta: "20 Nov 2026 10:03" },
          { id: "b", caption: "Position 2" },
          { id: "c", caption: "Position 3" },
        ]}
      />,
    );

    expect(await screen.findByText("1 photo could not be loaded.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open photo: Position 1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open photo: Position 3" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open photo: Position 2" })).toBeNull();
    expect(photoReads("a")).toBe(1);

    failing.clear();
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry" }));

    expect(
      await screen.findByRole("button", { name: "Open photo: Position 2" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/could not be loaded/)).toBeNull();
    expect(photoReads("b")).toBe(2);
    expect(photoReads("a")).toBe(1);
    expect(photoReads("c")).toBe(1);
  });

  it("says how many are loading", async () => {
    vi.mocked(fetch).mockImplementation(() => new Promise<Response>(() => undefined));
    renderWithActor(<PhotoShelf photos={[{ id: "a", caption: "Position 1" }]} />);
    expect(await screen.findByText("Loading 1 photo…")).toBeInTheDocument();
  });
});

describe("usePhotoSources", () => {
  function wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client: testQueryClient() }, children);
  }

  it("makes an object URL per loaded photograph and revokes each on unmount", async () => {
    servePhotos(new Set());
    const ids = ["a", "b"];
    const { result, unmount } = renderHook(() => usePhotoSources(ids, true), { wrapper });

    await waitFor(() => expect(result.current.sources.size).toBe(2));
    const made = [...result.current.sources.values()];
    expect(made.every((u) => u.startsWith("blob:test/"))).toBe(true);
    for (const u of made) expect(urls.revoke).not.toHaveBeenCalledWith(u);

    unmount();
    for (const u of made) expect(urls.revoke).toHaveBeenCalledWith(u);
  });

  it("fetches nothing while not enabled", async () => {
    servePhotos(new Set());
    const { result } = renderHook(() => usePhotoSources(["a"], false), { wrapper });
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(fetch).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({ loading: 0, failed: 0 });
    expect(result.current.sources.size).toBe(0);
    expect(urls.create).not.toHaveBeenCalled();
  });
});
