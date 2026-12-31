import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { Link, MemoryRouter, Navigate, Route, Routes, useNavigate } from "react-router";

import { AppShell } from "../ui/AppShell";
import { useTopOfNewPage } from "./useTopOfNewPage";

const html = document.documentElement;

function Pages() {
  useTopOfNewPage();
  const navigate = useNavigate();
  return (
    <AppShell nav={[{ items: [{ label: "Dashboard", to: "/" }] }]}>
      <Link to="/units">Units</Link>
      <Link to="/old-units">Old units</Link>
      <Link to="?band=low">Low only</Link>
      <button type="button" onClick={() => void navigate(-1)}>
        Back
      </button>
      <Routes>
        <Route path="/" element={<h1>Dashboard</h1>} />
        <Route path="/units" element={<h1>Units</h1>} />
        <Route path="/old-units" element={<Navigate to="/units" replace />} />
      </Routes>
    </AppShell>
  );
}

function openDashboard() {
  render(
    <MemoryRouter>
      <Pages />
    </MemoryRouter>,
  );
  html.scrollTop = 300;
  return userEvent.setup();
}

const heading = (name: string) => screen.getByRole("heading", { level: 1, name });

describe("where a page opens", () => {
  afterEach(() => {
    html.scrollTop = 0;
  });

  it.each(["Units", "Old units"])("opens a page from the link %s at its top", async (link) => {
    const user = openDashboard();
    await user.click(screen.getByRole("link", { name: link }));
    expect(heading("Units")).toBeVisible();
    expect(html.scrollTop).toBe(0);
  });

  it("leaves the page alone when a filter changes the address", async () => {
    const user = openDashboard();
    await user.click(screen.getByRole("link", { name: "Low only" }));
    expect(heading("Dashboard")).toBeVisible();
    expect(html.scrollTop).toBe(300);
  });

  it("opens the page again at its top when the menu chooses it, and leaves its next filter alone", async () => {
    const user = openDashboard();
    await user.click(screen.getByRole("link", { name: "Low only" }));
    await user.click(screen.getByRole("link", { name: "Dashboard" }));
    expect(heading("Dashboard")).toBeVisible();
    expect(html.scrollTop, "from its filtered list").toBe(0);
    html.scrollTop = 200;
    await user.click(screen.getByRole("link", { name: "Dashboard" }));
    expect(html.scrollTop, "from the same address").toBe(0);
    html.scrollTop = 200;
    await user.click(screen.getByRole("link", { name: "Low only" }));
    expect(html.scrollTop, "a filter after a choice").toBe(200);
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(html.scrollTop, "Back to the choice").toBe(200);
  });

  it("leaves Back to the browser", async () => {
    const user = openDashboard();
    await user.click(screen.getByRole("link", { name: "Units" }));
    html.scrollTop = 200;
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(heading("Dashboard")).toBeVisible();
    expect(html.scrollTop).toBe(200);
  });
});
