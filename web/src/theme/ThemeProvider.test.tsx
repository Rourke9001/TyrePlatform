import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";

import { useEffect, useState } from "react";
import { ThemeProvider } from "./ThemeProvider";
import { deriveBrandTheme } from "./derive";
import { useBranding } from "./themeContext";
import { ActorContext } from "../auth/actorContext";
import { SUBJECT_KEY, rememberTenant } from "../api/token";
import { bearerSession } from "../test/bearerSession";
import { plantSession } from "../test/librarySession";
import { LOADING_ACTOR, me, signedInAs, testQueryClient } from "../test/fixtures";

const BRANDING = { displayName: "Acme", primaryColor: "#123456", logoUrl: null };

function Name() {
  return <p>{useBranding().branding.displayName}</p>;
}

function tree(actor: ReturnType<typeof me> | null) {
  return (
    <QueryClientProvider client={client}>
      <ActorContext.Provider value={actor === null ? LOADING_ACTOR : signedInAs(actor)}>
        <ThemeProvider>
          <Name />
        </ThemeProvider>
      </ActorContext.Provider>
    </QueryClientProvider>
  );
}

let client = testQueryClient();

function mount() {
  return render(tree(null));
}

function brandingKeys(): string[] {
  return Object.keys(window.localStorage).filter((k) => k.startsWith("tyre.branding."));
}

function signedIn(tenantId: string | null) {
  bearerSession();
  plantSession({ accessToken: "at", subject: "oid-a" });
  window.localStorage.setItem(SUBJECT_KEY, "oid-a");
  if (tenantId !== null) rememberTenant(tenantId, "oid-a");
}

beforeEach(() => {
  client = testQueryClient();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(new Response(JSON.stringify(BRANDING), { status: 200 }))),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the branding cache key", () => {
  it("is the tenant /api/me last proved, from its own key", async () => {
    signedIn("t-1");
    mount();
    await waitFor(() => expect(window.localStorage.getItem("tyre.branding.t-1")).not.toBeNull());
  });

  it("caches nothing while the tenant is unknown", async () => {
    signedIn(null);
    mount();
    await screen.findByText("Acme");
    expect(brandingKeys()).toEqual([]);
  });

  it("moves to the tenant when /api/me answers, without a reload", async () => {
    signedIn(null);
    let setActor: (actor: ReturnType<typeof me>) => void = () => undefined;
    function Parent() {
      const [actor, set] = useState<ReturnType<typeof me> | null>(null);
      useEffect(() => {
        setActor = set;
      }, [set]);
      return (
        <QueryClientProvider client={client}>
          <ActorContext.Provider value={actor === null ? LOADING_ACTOR : signedInAs(actor)}>
            <ThemeProvider>
              <Name />
            </ThemeProvider>
          </ActorContext.Provider>
        </QueryClientProvider>
      );
    }
    render(<Parent />);
    await screen.findByText("Acme");
    expect(brandingKeys()).toEqual([]);

    act(() => setActor(me({ tenantId: "t-9" })));
    await waitFor(() => expect(window.localStorage.getItem("tyre.branding.t-9")).not.toBeNull());
  });

  it("stays on the dev tenant under the DEV header path", async () => {
    window.localStorage.setItem("tyre.dev.tenant-id", "dev-t");
    mount();
    await waitFor(() => expect(window.localStorage.getItem("tyre.branding.dev-t")).not.toBeNull());
  });
});

describe("the brand tokens", () => {
  it("sets the four brand tokens on the root from the tenant's colour", async () => {
    mount();
    await screen.findByText("Acme");
    const t = deriveBrandTheme(BRANDING.primaryColor);
    const root = document.documentElement.style;
    await waitFor(() => expect(root.getPropertyValue("--brand")).toBe(t.brand));
    expect(root.getPropertyValue("--brand-hover")).toBe(t.brandHover);
    expect(root.getPropertyValue("--brand-pressed")).toBe(t.brandPressed);
    expect(root.getPropertyValue("--on-brand")).toBe(t.onBrand);
  });
});

describe("the default branding", () => {
  it("names the product Tyre Track until the branding answers", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => undefined)),
    );
    mount();
    expect(screen.getByText("Tyre Track")).toBeInTheDocument();
  });
});
