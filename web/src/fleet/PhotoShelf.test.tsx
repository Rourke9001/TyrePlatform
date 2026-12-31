import { act, renderHook, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { officeQueryClient } from "../api/queryClient";
import {
  jpegResponse,
  renderWithActor,
  requestedUrl,
  respond,
  stubObjectUrls,
  testQueryClient,
} from "../test/fixtures";
import { offTheNetwork } from "../test/withoutSignal";
import { usePhotoSources } from "./photos.data";
import { PhotoShelf } from "./PhotoShelf";
import { statusLines } from "../test/statusLines";

let urls: ReturnType<typeof stubObjectUrls>;

beforeEach(() => {
  urls = stubObjectUrls();
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => {
  vi.unstubAllGlobals();
});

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
    const line = screen.getByRole("status");
    expect(line).toBeEmptyDOMElement();

    await waitFor(() => expect(line).toHaveTextContent("We could not load 1 photo."));
    expect(screen.getByRole("button", { name: "Open photo: Position 1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open photo: Position 3" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open photo: Position 2" })).toBeNull();
    expect(photoReads("a")).toBe(1);

    failing.clear();
    await userEvent.setup().click(screen.getByRole("button", { name: "Try again" }));

    expect(
      await screen.findByRole("button", { name: "Open photo: Position 2" }),
    ).toBeInTheDocument();
    expect(statusLines()).toEqual([]);
    expect(photoReads("b")).toBe(2);
    expect(photoReads("a")).toBe(1);
    expect(photoReads("c")).toBe(1);
  });

  const two = [
    { id: "a", caption: "Position 1" },
    { id: "b", caption: "Position 2" },
  ];

  it("says that there is no signal, and shows them by itself when it is back", async () => {
    servePhotos(new Set());
    const client = officeQueryClient();
    await offTheNetwork(async () => {
      renderWithActor(<PhotoShelf photos={two} />, { client });
      expect(await screen.findByText("You have no signal.")).toBeVisible();
      expect(screen.getByText("We will load 2 photos when it is back.")).toBeVisible();
      expect(screen.queryByRole("button")).toBeNull();
      expect(screen.queryByText(/^Loading/)).toBeNull();
    });
    expect(await screen.findAllByRole("button", { name: /^Open photo: / })).toHaveLength(2);
    expect(statusLines()).toEqual([]);
  });

  it("keeps its sentence and a busy button until all have answered, then says that it still could not", async () => {
    const user = userEvent.setup();
    servePhotos(new Set(["a", "b"]));
    renderWithActor(
      <>
        <h1 tabIndex={-1}>Inspection</h1>
        <PhotoShelf photos={two} />
      </>,
    );
    expect(await screen.findByText("We could not load 2 photos.")).toBeVisible();
    const answers: ((response: Response) => void)[] = [];
    vi.mocked(fetch).mockImplementation(
      () => new Promise<Response>((resolve) => answers.push(resolve)),
    );
    const again = screen.getByRole("button", { name: "Try again" });
    await user.click(again);
    await waitFor(() => expect(answers).toHaveLength(2));
    expect(again).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByText(/^Loading/)).toBeNull();

    act(() => answers[0](jpegResponse()));
    expect(await screen.findByRole("button", { name: "Open photo: Position 1" })).toBeVisible();
    expect(screen.getByText("We could not load 2 photos.")).toBeVisible();

    act(() => answers[1](respond(500, { code: "internal", message: "x" })));
    expect(await screen.findByText("We still could not load 1 photo.")).toBeVisible();
    expect(again).toHaveFocus();

    await user.click(again);
    await waitFor(() => expect(answers).toHaveLength(3));
    expect(again).toHaveAttribute("aria-busy", "true");
    expect(screen.getByText("We still could not load 1 photo.")).toBeVisible();

    act(() => answers[2](jpegResponse()));
    await waitFor(() => expect(statusLines()).toEqual([]));
    expect(document.body).not.toHaveFocus();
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

    await waitFor(() => expect(result.current.urlByPhotoId.size).toBe(2));
    const made = [...result.current.urlByPhotoId.values()];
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
    expect(result.current).toMatchObject({ loading: 0, failed: null });
    expect(result.current.urlByPhotoId.size).toBe(0);
    expect(urls.create).not.toHaveBeenCalled();
  });
});
