import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";

import { forceMatchMedia, TestMediaQueryList } from "../test/media";
import { stubResize } from "../test/resize";
import { AppShell, type NavGroup } from "./AppShell";
import shellCss from "./AppShell.css?raw";

// Nested paths, so a link that matched by prefix would claim the deepest
// page for its ancestors too.
const nav: NavGroup[] = [
  {
    label: "Overview",
    items: [
      { label: "Dashboard", to: "/" },
      { label: "Exceptions", to: "/exceptions" },
    ],
  },
  {
    label: "Fleet",
    items: [
      { label: "Units", to: "/fleet" },
      { label: "Tyres", to: "/fleet/tyres" },
      { label: "Retreads", to: "/fleet/tyres/retreads" },
    ],
  },
];

function renderShell(
  path = "/fleet/tyres/retreads",
  groups: NavGroup[] = nav,
  page: ReactNode = null,
) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppShell
        nav={groups}
        brand={<span>Sandbox Fleet</span>}
        actor="Production Check · CONTROLLER"
        signOut={<button type="button">Sign out</button>}
        status={<p role="status">Nothing waiting to send</p>}
        signIn={<p>Signed in</p>}
        devBar={
          <details>
            <summary>Dev: tenant and actor</summary>
            <select aria-label="Tenant" />
          </details>
        }
        data-shell="manager"
      >
        <h1>Retreads</h1>
        {page}
      </AppShell>
    </MemoryRouter>,
  );
}

describe("AppShell", () => {
  it("AppShell has a banner, a Main nav and the actor line as one text", () => {
    renderShell();
    const banner = screen.getByRole("banner");
    expect(within(banner).getByText("Sandbox Fleet")).toBeInTheDocument();
    const actor = within(banner).getByText("Production Check · CONTROLLER");
    expect(actor.childNodes).toHaveLength(1);
    expect(within(banner).getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    // TYRE-242: the dev switchers never sit in the header.
    expect(banner.querySelector("select")).toBeNull();

    const main = screen.getByRole("main");
    expect(within(main).getByRole("heading", { level: 1, name: "Retreads" })).toBeInTheDocument();
    const devBar = screen.getByText("Dev: tenant and actor");
    expect(main.compareDocumentPosition(devBar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(banner.compareDocumentPosition(screen.getByRole("status"))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(banner.parentElement).toHaveAttribute("data-shell", "manager");

    const mainNav = screen.getByRole("navigation", { name: "Main" });
    expect(within(mainNav).getByRole("list", { name: "Fleet" })).toBeInTheDocument();
    expect(within(mainNav).getAllByRole("link")).toHaveLength(5);
  });

  it("marks exactly one link current on the deepest nested path", () => {
    renderShell();
    const current = screen.getAllByRole("link", { current: "page" });
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveAccessibleName("Retreads");
    expect(screen.getByRole("link", { name: "Tyres" })).toHaveAttribute("href", "/fleet/tyres");
  });

  // The drawer exists below 1024px only, so these run at a narrow width.
  it("opens and closes the drawer from the menu button, Escape and a nav link", async () => {
    const restore = forceMatchMedia(true);
    try {
      const user = userEvent.setup();
      renderShell("/");
      const menu = screen.getByRole("button", { name: "Menu" });
      const drawer = document.getElementById(menu.getAttribute("aria-controls") ?? "");
      expect(drawer).toContainElement(screen.getByRole("navigation", { name: "Main" }));
      expect(menu).toHaveAttribute("aria-expanded", "false");

      await user.click(menu);
      expect(menu).toHaveAttribute("aria-expanded", "true");
      await user.keyboard("{Escape}");
      expect(menu).toHaveAttribute("aria-expanded", "false");
      expect(menu).toHaveFocus();

      await user.click(menu);
      await user.click(screen.getByRole("link", { name: "Units" }));
      expect(menu).toHaveAttribute("aria-expanded", "false");
      expect(screen.getByRole("link", { name: "Units", current: "page" })).toBeInTheDocument();
    } finally {
      restore();
    }
  });

  it("holds focus in the open drawer and hands it back to Menu on Escape", async () => {
    const restore = forceMatchMedia(true);
    try {
      const user = userEvent.setup();
      renderShell("/");
      const menu = screen.getByRole("button", { name: "Menu" });
      await user.click(menu);
      const drawer = document.getElementById(menu.getAttribute("aria-controls") ?? "");
      expect(drawer).toHaveFocus();
      const names = ["Dashboard", "Exceptions", "Units", "Tyres", "Retreads", "Dashboard"];
      for (const name of names) {
        await user.tab();
        expect(screen.getByRole("link", { name })).toHaveFocus();
      }
      await user.tab({ shift: true });
      expect(screen.getByRole("link", { name: "Retreads" })).toHaveFocus();
      await user.keyboard("{Escape}");
      expect(menu).toHaveAttribute("aria-expanded", "false");
      expect(menu).toHaveFocus();
    } finally {
      restore();
    }
  });

  it.each([
    ["desk", false],
    ["drawer", true],
  ])(
    "NFR-USE-008 at %s width, one Tab and Enter lands in the page and leaves the URL alone",
    async (_, narrow) => {
      const restore = forceMatchMedia(narrow);
      try {
        const user = userEvent.setup();
        renderShell("/", nav, <button type="button">Refresh</button>);
        await user.tab();
        expect(screen.getByRole("link", { name: "Skip to the page" })).toHaveFocus();
        await user.keyboard("{Enter}");
        const main = screen.getByRole("main");
        expect(main).toHaveFocus();
        expect(window.location.hash).toBe("");
        await user.tab();
        expect(screen.getByRole("button", { name: "Refresh" })).toHaveFocus();
        expect(main).not.toHaveAttribute("tabindex");
      } finally {
        restore();
      }
    },
  );

  // A tablet turned to landscape and back must not bring the drawer back
  // open over its scrim without a tap.
  it("closes the drawer when the window widens to the desk layout", async () => {
    const list = new TestMediaQueryList("", true);
    const spy = vi.spyOn(window, "matchMedia").mockReturnValue(list);
    try {
      const user = userEvent.setup();
      renderShell("/");
      const menu = screen.getByRole("button", { name: "Menu" });
      await user.click(menu);
      expect(menu).toHaveAttribute("aria-expanded", "true");
      act(() => list.change(false));
      act(() => list.change(true));
      expect(menu).toHaveAttribute("aria-expanded", "false");
    } finally {
      spy.mockRestore();
    }
  });

  // jsdom applies no stylesheet, so the drawer's closed state is read from
  // the source: visibility, not a transform alone, is what takes its links
  // out of the tab order below the drawer width.
  it("hides the closed drawer with visibility below 1024px", () => {
    const narrow = /@media \(max-width: 1023px\) \{([\s\S]*?)\n\}/.exec(shellCss)?.[1] ?? "";
    expect(narrow).toMatch(/\.tr-shell__side \{[^}]*visibility: hidden;/);
    expect(narrow).toMatch(
      /\.tr-shell\[data-open="true"\] \.tr-shell__side \{[^}]*visibility: visible;/,
    );
  });

  it("renders no nav and no menu button when the actor may open no page", () => {
    renderShell("/", [{ items: [] }]);
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByRole("button", { name: "Menu" })).toBeNull();
    expect(screen.getByRole("banner")).toBeInTheDocument();
  });
  // U53 keeps the ring --interactive, which nearly vanishes on a dark brand
  // bar. A surface halo fills the ring's offset, so the ring meets the
  // surface, the pair tokens.test.ts holds at 4.5:1. jsdom applies no CSS.
  it("haloes the focus ring on the bar, which carries the brand below 1024px", () => {
    expect(shellCss.replace(/\/\*[\s\S]*?\*\//g, "")).toMatch(
      /\.tr-shell__top :focus-visible \{[^}]*box-shadow: 0 0 0 2px var\(--surface\);/,
    );
  });

  // WCAG 2.4.11: the bar wraps on a phone past the --appbar figure base.css
  // pads by.
  it("pads the page's scroll by the bar's height", () => {
    const layout = stubResize(117);
    const html = document.documentElement;
    try {
      const { unmount } = renderShell();
      act(() => layout.resize());
      expect(html.style.getPropertyValue("scroll-padding-top")).toBe(
        "calc(117px + var(--space-2))",
      );
      unmount();
      expect(html.style.getPropertyValue("scroll-padding-top")).toBe("");
    } finally {
      layout.restore();
    }
  });
});
