import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ruleBody } from "../test/cssRules";
import { PhotoCapture, PhotoInput, type Photo } from "./PhotoCapture";
import css from "./PhotoCapture.css?raw";

const photos: Photo[] = [
  { id: "p1", src: "data:image/png;base64,AA==", state: "saved" },
  { id: "p2", src: "data:image/png;base64,AA==", state: "waiting" },
  { id: "p3", src: "data:image/png;base64,AA==", state: "sending" },
  { id: "p4", src: "data:image/png;base64,AA==", state: "sent" },
  { id: "p5", src: "data:image/png;base64,AA==", state: "failed" },
  { id: "p6", src: "data:image/png;base64,AA==", state: "oldTyre" },
];

const file = (name: string) => new File(["x"], name, { type: "image/jpeg" });

const picker = (container: HTMLElement) => {
  const input = container.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("no file input");
  return input;
};

describe("PhotoCapture", () => {
  it("asks for a photo when one is required and none is taken", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <PhotoCapture
        photos={[]}
        onAdd={vi.fn()}
        required
        reason="Show the cut on the sidewall."
        subject="LINK-A position 3"
      />,
    );
    expect(screen.getByText("Photo needed")).toBeInTheDocument();
    expect(screen.getByText("Show the cut on the sidewall.")).toBeInTheDocument();
    const input = picker(container);
    expect(input).toHaveAttribute("accept", "image/*");
    expect(input).toHaveAttribute("capture", "environment");
    const click = vi.spyOn(input, "click");
    await user.click(screen.getByRole("button", { name: "Take photo" }));
    expect(click).toHaveBeenCalledOnce();
  });

  it("hands on one photo, and none once the tyre has its maximum", async () => {
    const user = userEvent.setup();
    const onAdd = vi.fn<(file: File) => void>();
    const withPhotos = (count: number) => (
      <PhotoCapture
        photos={photos.slice(0, count)}
        onAdd={onAdd}
        subject="LINK-A position 3"
        max={3}
      />
    );
    const { container, rerender } = render(withPhotos(2));
    const taken = file("a.jpg");
    await user.upload(picker(container), taken);
    expect(onAdd).toHaveBeenCalledExactlyOnceWith(taken);

    onAdd.mockClear();
    rerender(withPhotos(3));
    await user.upload(picker(container), file("c.jpg"));
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("still asks for a required photo when max is 0", async () => {
    const user = userEvent.setup();
    const onAdd = vi.fn<(file: File) => void>();
    const { container } = render(
      <PhotoCapture photos={[]} onAdd={onAdd} required subject="LINK-A position 3" max={0} />,
    );
    expect(screen.getByRole("button", { name: "Take photo" })).toBeInTheDocument();
    await user.upload(picker(container), file("d.jpg"));
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("shows each photo's queue state in words and names it for its subject", () => {
    render(<PhotoCapture photos={photos} onAdd={vi.fn()} subject="LINK-A position 3" />);
    for (const word of ["On phone", "Needs Wi-Fi", "Sending", "Sent", "Not sent yet", "Old tyre"]) {
      expect(screen.getByText(word)).toBeInTheDocument();
    }
    expect(screen.getByRole("img", { name: "Photo 1 of LINK-A position 3" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Photo 5 of LINK-A position 3" })).toBeInTheDocument();
  });

  it("removes a photo by its own button", async () => {
    const user = userEvent.setup();
    const onRemove = vi.fn<(id: string) => void>();
    render(
      <PhotoCapture
        photos={photos.slice(0, 2)}
        onAdd={vi.fn()}
        onRemove={onRemove}
        subject="LINK-A position 3"
      />,
    );
    await user.click(screen.getByRole("button", { name: "Remove photo 2" }));
    expect(onRemove).toHaveBeenCalledExactlyOnceWith("p2");
  });

  it("offers another photo until the caller's max is reached", () => {
    const { rerender } = render(
      <PhotoCapture photos={photos} onAdd={vi.fn()} subject="LINK-A position 3" />,
    );
    expect(screen.getByRole("button", { name: "Another" })).toBeInTheDocument();

    rerender(<PhotoCapture photos={[]} onAdd={vi.fn()} subject="LINK-A position 3" />);
    expect(screen.getByRole("button", { name: "Add photo" })).toBeInTheDocument();

    rerender(<PhotoCapture photos={photos} onAdd={vi.fn()} subject="LINK-A position 3" max={6} />);
    expect(screen.queryByRole("button", { name: "Another" })).toBeNull();
  });

  it("defers the photo when the phone is short of space", () => {
    const { container } = render(
      <PhotoCapture photos={[]} onAdd={vi.fn()} required subject="LINK-A position 3" storageLow />,
    );
    expect(screen.getByText("Not enough space for photos")).toBeInTheDocument();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(container.querySelector('input[type="file"]')).toBeNull();
  });

  it("keeps the held photos and their Remove beside the short-of-space notice", () => {
    render(
      <PhotoCapture
        photos={photos}
        onAdd={vi.fn()}
        onRemove={vi.fn()}
        subject="LINK-A position 3"
        storageLow
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Not enough space for photos");
    expect(screen.getByRole("img", { name: "Photo 1 of LINK-A position 3" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove photo 1" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Another" })).toBeNull();
  });

  it("says short of space in a status line that was already there", () => {
    const { container, rerender } = render(
      <PhotoCapture photos={photos} onAdd={vi.fn()} subject="LINK-A position 3" />,
    );
    const line = container.querySelector<HTMLElement>('[role="status"]');
    expect(line).not.toBeNull();
    expect(line).toBeEmptyDOMElement();
    rerender(
      <PhotoCapture photos={photos} onAdd={vi.fn()} subject="LINK-A position 3" storageLow />,
    );
    expect(container.querySelector('[role="status"]')).toBe(line);
    expect(line).toHaveTextContent("Not enough space for photos");
  });

  it("passes unknown props to its root", () => {
    const { container } = render(
      <PhotoCapture photos={[]} onAdd={vi.fn()} subject="LINK-A position 3" data-testid="photos" />,
    );
    expect(container.firstElementChild).toHaveAttribute("data-testid", "photos");
  });

  it("sizes every control for gloves", () => {
    expect(css).not.toContain("--target-min");
    expect(ruleBody(css, ".tr-photos__take")).toContain("min-height: var(--target-glove)");
    expect(ruleBody(css, ".tr-photo__remove")).toContain("width: var(--target-glove)");
    expect(ruleBody(css, ".tr-photo__remove")).toContain("height: var(--target-glove)");
  });
});

describe("PhotoInput", () => {
  it("opens the rear camera for one photo and hands it on", async () => {
    const onAdd = vi.fn<(file: File) => void>();
    const { container } = render(<PhotoInput room={2} onAdd={onAdd} />);
    const input = picker(container);
    expect(input).toHaveAttribute("accept", "image/*");
    expect(input).toHaveAttribute("capture", "environment");
    expect(input).not.toHaveAttribute("multiple");
    const taken = file("a.jpg");
    await userEvent.upload(input, taken);
    expect(onAdd).toHaveBeenCalledExactlyOnceWith(taken);
  });

  it("hands on nothing when the camera is cancelled", () => {
    const onAdd = vi.fn<(file: File) => void>();
    const { container } = render(<PhotoInput room={2} onAdd={onAdd} />);
    fireEvent.change(picker(container), { target: { files: [] } });
    expect(onAdd).not.toHaveBeenCalled();
  });
});
