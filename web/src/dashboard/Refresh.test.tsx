import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Loadable } from "../office/Load";
import { fakeServer, held, ok, refuse } from "../test/fakeServer";
import { renderWithActor } from "../test/fixtures";
import { Refresh } from "./Refresh";

const load = (path: string) => async (): Promise<string> => {
  const response = await fetch(path);
  if (!response.ok) throw new Error(path);
  return response.json() as Promise<string>;
};
const figures: Loadable<string> = {
  what: "the figures",
  queryKey: ["figures"],
  queryFn: load("/figures"),
};

const at = (time: string) => vi.setSystemTime(new Date(`2026-12-28T${time}:00+02:00`));
const button = () => screen.getByRole("button", { name: "Refresh" });

describe("Refresh", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    at("13:52");
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("says when the figures were read, through a refresh that fails, until one works", async () => {
    const server = fakeServer({ "GET /figures": ok("one") });
    renderWithActor(<Refresh of={figures} />);
    expect(await screen.findByText("Read at 13:52")).toBeVisible();

    at("13:58");
    server.now("GET /figures", refuse(500, "internal", "no"));
    await userEvent.click(button());
    await waitFor(() => expect(server.sent("GET /figures")).toHaveLength(2));
    await waitFor(() => expect(button()).toBeEnabled());
    expect(screen.getByText("Read at 13:52")).toBeVisible();

    server.now("GET /figures", ok("two"));
    await userEvent.click(button());
    expect(await screen.findByText("Read at 13:58")).toBeVisible();
  });

  it("names the day once the page is looked at on another one", async () => {
    fakeServer({ "GET /figures": ok("one") });
    renderWithActor(<Refresh of={figures} />);
    await screen.findByText("Read at 13:52");
    vi.setSystemTime(new Date("2026-12-29T07:10:00+02:00"));
    act(() => {
      fireEvent.focus(window);
    });
    expect(await screen.findByText("Read at 13:52 on 28 Dec 2026")).toBeVisible();
  });

  it("names the day by itself when the tenant's day ends while the page is in view", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    at("23:50");
    fakeServer({ "GET /figures": ok("one") });
    renderWithActor(<Refresh of={figures} />);
    await screen.findByText("Read at 23:50");
    act(() => {
      vi.advanceTimersByTime(9 * 60_000);
    });
    expect(screen.getByText("Read at 23:50")).toBeVisible();
    act(() => {
      vi.advanceTimersByTime(2 * 60_000);
    });
    expect(screen.getByText("Read at 23:50 on 28 Dec 2026")).toBeVisible();
  });

  it("is busy while any of its reads is asked, and asks them all", async () => {
    const slow = held();
    const others = ["others"];
    const server = fakeServer({ "GET /figures": ok("one") });
    renderWithActor(<Refresh of={figures} keys={[["figures"], others]} />);
    await screen.findByText("Read at 13:52");
    server.now("GET /figures", slow.answer);
    await userEvent.click(button());
    expect(await screen.findByRole("button", { name: "Refreshing" })).toBeVisible();
    slow.settle(ok("two"));
    expect(await screen.findByRole("button", { name: "Refresh" })).toBeVisible();
  });
});
