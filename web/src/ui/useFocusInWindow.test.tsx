import { act, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useFocusTrap } from "./focusTrap";
import { useFocusInWindow } from "./useFocusInWindow";
import { useScrollPadding } from "./useScrollPadding";

const WINDOW = 800;
let resized: () => void;
let inDocument: Record<string, { top: number; height: number }>;
let scrolled: string[];

beforeEach(() => {
  inDocument = {
    Price: { top: 700, height: 44 },
    Date: { top: 740, height: 44 },
    Note: { top: 100, height: 900 },
    Foot: { top: 0, height: 0 },
  };
  scrolled = [];
  vi.stubGlobal("innerHeight", WINDOW);
  vi.stubGlobal("scrollY", 0);
  const watched: (() => void)[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        watched.push(callback);
      }
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
  resized = () => act(() => watched.forEach((fire) => fire()));
  const nameOf = (el: Element) => el.getAttribute("aria-label") ?? "";
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const { top, height } = inDocument[nameOf(this)] ?? { top: 0, height: 0 };
    return { top: top - window.scrollY, bottom: top - window.scrollY + height, height } as DOMRect;
  });
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(nameOf(this));
  };
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
    const covered = parseFloat(
      document.documentElement.style.getPropertyValue("--covered-bottom").replace("calc(", ""),
    );
    return el === document.documentElement
      ? ({ scrollPaddingTop: "64px", scrollPaddingBottom: `${covered}px` } as CSSStyleDeclaration)
      : real(el, pseudo);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
});

function Foot() {
  const foot = useRef<HTMLDivElement>(null);
  useScrollPadding(foot, "bottom");
  return <div ref={foot} aria-label="Foot" />;
}

function Page({ question = false, notice = false }: { question?: boolean; notice?: boolean }) {
  const page = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  useFocusInWindow(page);
  useFocusTrap(dialog, question, () => undefined);
  return (
    <div ref={page}>
      <input aria-label="Price" />
      <input aria-label="Date" />
      <textarea aria-label="Note" />
      {notice && <Foot />}
      <div ref={dialog} tabIndex={-1}>
        <input aria-label="Reason" />
      </div>
    </div>
  );
}

const field = (name: string) => screen.getByRole("textbox", { name });
const pushed = (name: string, by: number) => {
  inDocument[name].top += by;
  resized();
};

it("brings the field back when something new above pushes it out of the window", () => {
  render(<Page />);
  field("Date").focus();
  pushed("Date", 20);
  expect(scrolled).toEqual(["Date"]);
});

it("brings the field back when a notice comes at the foot and covers it, and when it grows", () => {
  const { rerender } = render(<Page />);
  field("Date").focus();
  inDocument.Foot.height = 10;
  rerender(<Page notice />);
  resized();
  expect(scrolled).toEqual([]);
  inDocument.Foot.height = 60;
  resized();
  expect(scrolled).toEqual(["Date"]);
});

it("brings the field back when it goes under the bar at the top", () => {
  render(<Page />);
  inDocument.Price.top = 70;
  field("Price").focus();
  pushed("Price", -50);
  expect(scrolled).toEqual(["Price"]);
});

it("leaves the page where it is while the field stays in sight", () => {
  render(<Page />);
  field("Price").focus();
  pushed("Price", 50);
  expect(scrolled).toEqual([]);
});

it.each([
  ["down", 1700],
  ["up", 100],
])("does not pull a person back to a field that they have scrolled %s from", (_, to) => {
  render(<Page />);
  inDocument.Date.top = 1500;
  vi.stubGlobal("scrollY", 900);
  field("Date").focus();
  vi.stubGlobal("scrollY", to);
  pushed("Date", 20);
  pushed("Date", -40);
  expect(scrolled).toEqual([]);
});

it("follows the focus from one field to the next", () => {
  render(<Page />);
  field("Date").focus();
  field("Price").focus();
  pushed("Date", 200);
  expect(scrolled).toEqual([]);
  pushed("Price", 200);
  expect(scrolled).toEqual(["Price"]);
});

it("leaves alone a field that is higher than the window", () => {
  render(<Page />);
  field("Note").focus();
  pushed("Note", 100);
  expect(scrolled).toEqual([]);
});

it("does nothing under an open question, or when nothing has the focus", () => {
  const { rerender } = render(<Page />);
  pushed("Date", 200);
  rerender(<Page question />);
  inDocument.Reason = { top: 740, height: 44 };
  field("Reason").focus();
  pushed("Reason", 200);
  expect(scrolled).toEqual([]);
});
