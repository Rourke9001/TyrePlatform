import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { lazy, Suspense, type ReactNode } from "react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router";
import { describe, expect, it, vi } from "vitest";

import { deferred } from "../test/deferred";
import { forceNarrow, TestMediaQueryList } from "../test/media";
import { stubResize } from "../test/resize";
import { AppShell, type NavGroup } from "./AppShell";
import baseCss from "./base.css?raw";
import shellCss from "./AppShell.css?raw";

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
  path: string | string[] = "/fleet/tyres/retreads",
  groups: NavGroup[] = nav,
  page: ReactNode = null,
) {
  return render(
    <MemoryRouter initialEntries={typeof path === "string" ? [path] : path}>
      <AppShell
        nav={groups}
        brand={<span>Sandbox Fleet</span>}
        actor="Production Check · CONTROLLER"
        signOut={<button type="button">Sign out</button>}
        outbox={<p role="status">Nothing waiting to send</p>}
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

function Back() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => void navigate(-1)}>
      Back
    </button>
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

    const main = screen.getByRole("main");
    expect(within(main).getByRole("heading", { level: 1, name: "Retreads" })).toBeInTheDocument();
    expect(banner.compareDocumentPosition(screen.getByRole("status"))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(banner.parentElement).toHaveAttribute("data-shell", "manager");

    const mainNav = screen.getByRole("navigation", { name: "Main" });
    expect(within(mainNav).getByRole("list", { name: "Fleet" })).toBeInTheDocument();
    expect(within(mainNav).getAllByRole("link")).toHaveLength(5);
  });

  it("keeps the dev bar out of the header and after the content", () => {
    renderShell();
    const devBar = screen.getByText("Dev: tenant and actor");
    expect(screen.getByRole("banner")).not.toContainElement(devBar);
    expect(
      screen.getByRole("main").compareDocumentPosition(devBar) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it.each([
    ["/", "Dashboard"],
    ["/exceptions", "Exceptions"],
  ])("marks only its own link current on %s", (path, name) => {
    renderShell(path);
    expect(
      screen.getAllByRole("link", { current: "page" }).map((link) => link.textContent),
    ).toEqual([name]);
  });

  it("marks exactly one link current on the deepest nested path", () => {
    renderShell();
    const current = screen.getAllByRole("link", { current: "page" });
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveAccessibleName("Retreads");
    expect(screen.getByRole("link", { name: "Tyres" })).toHaveAttribute("href", "/fleet/tyres");
  });

  it("opens and closes the drawer from the menu button, Escape and a nav link", async () => {
    const restore = forceNarrow();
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

  it.each([
    ["another page", "/fleet"],
    ["the same page without its filter", "/"],
  ])("closes the drawer when Back leads to %s", async (_, before) => {
    const restore = forceNarrow();
    try {
      const user = userEvent.setup();
      renderShell([before, "/?band=low"], nav, <Back />);
      const menu = screen.getByRole("button", { name: "Menu" });
      await user.click(menu);
      expect(menu).toHaveAttribute("aria-expanded", "true");
      fireEvent.click(screen.getByRole("button", { name: "Back" }));
      expect(menu).toHaveAttribute("aria-expanded", "false");
      expect(menu).toHaveFocus();
    } finally {
      restore();
    }
  });

  it("closes the drawer at once when the chosen page is slow, and leaves it alone when the page comes", async () => {
    const restore = forceNarrow();
    const code = deferred<{ default: () => ReactNode }>();
    const Units = lazy(() => code.promise);
    try {
      const user = userEvent.setup();
      renderShell(
        "/",
        nav,
        <Suspense fallback={<p>Loading.</p>}>
          <Routes>
            <Route path="/" element={<p>The dashboard</p>} />
            <Route path="/fleet" element={<Units />} />
          </Routes>
        </Suspense>,
      );
      const menu = screen.getByRole("button", { name: "Menu" });
      await user.click(menu);
      await user.click(screen.getByRole("link", { name: "Units" }));
      expect(screen.getByText("The dashboard")).toBeVisible();
      expect(menu).toHaveAttribute("aria-expanded", "false");

      await user.click(menu);
      code.resolve({ default: () => <p>The units</p> });
      expect(await screen.findByText("The units")).toBeVisible();
      expect(menu).toHaveAttribute("aria-expanded", "true");
    } finally {
      restore();
    }
  });

  it("chooses nothing on the second press of a double press", async () => {
    const restore = forceNarrow();
    try {
      const user = userEvent.setup();
      renderShell("/exceptions");
      const menu = screen.getByRole("button", { name: "Menu" });
      await user.click(menu);
      const dashboard = screen.getByRole("link", { name: "Dashboard" });
      fireEvent.click(dashboard, { detail: 2 });
      expect(menu).toHaveAttribute("aria-expanded", "true");
      expect(dashboard).not.toHaveAttribute("aria-current");
      fireEvent.click(dashboard, { detail: 1 });
      expect(menu).toHaveAttribute("aria-expanded", "false");
      expect(dashboard).toHaveAttribute("aria-current", "page");
    } finally {
      restore();
    }
  });

  it("holds focus in the open drawer and hands it back to Menu on Escape", async () => {
    const restore = forceNarrow();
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
      const restore = narrow ? forceNarrow() : () => undefined;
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

  it("keeps the page behind the open drawer from scrolling, and as wide as with its scrollbar", async () => {
    const restore = forceNarrow();
    const html = document.documentElement;
    const width = vi
      .spyOn(html, "clientWidth", "get")
      .mockImplementation(() => (html.style.overflow === "hidden" ? 640 : 625));
    try {
      const user = userEvent.setup();
      renderShell("/");
      await user.click(screen.getByRole("button", { name: "Menu" }));
      expect(html).toHaveStyle({ overflow: "hidden", paddingRight: "15px" });
      await user.keyboard("{Escape}");
      expect(html.style.overflow).toBe("");
      expect(html.style.paddingRight).toBe("");
    } finally {
      width.mockRestore();
      restore();
    }
  });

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
  it("haloes the focus ring on the bar, which carries the brand below 1024px", () => {
    renderShell();
    expect(screen.getByRole("banner")).toHaveClass("tr-focus-halo");
    expect(baseCss).toMatch(
      /\.tr-focus-halo :focus-visible \{[^}]*box-shadow: 0 0 0 2px var\(--surface\);/,
    );
  });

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
