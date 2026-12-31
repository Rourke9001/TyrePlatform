import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import { DriverPicker } from "./DriverPicker";
import type { Driver } from "../../api/trips";
import { PageReads } from "../../office/PageReads";
import { requestedUrl, respond, testQueryClient } from "../../test/fixtures";
import { statusLine } from "../../test/statusLines";

function driver(overrides: Partial<Driver> & { userId: string }): Driver {
  return { displayName: "Sandbox Driver", staffNumber: null, onTrip: null, ...overrides };
}

function renderPicker(onChange = vi.fn()) {
  render(
    <QueryClientProvider client={testQueryClient()}>
      <PageReads>
        <DriverPicker
          id="pick"
          label="Driver"
          value=""
          onChange={onChange}
          placeholder="Nobody yet"
        />
      </PageReads>
    </QueryClientProvider>,
  );
  return onChange;
}

describe("the driver picker", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lists each driver after the placeholder, naming the truck of one on a trip", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, [
        driver({ userId: "d1", displayName: "Melusi" }),
        driver({
          userId: "d2",
          displayName: "Sipho",
          onTrip: { vehicleId: "h1", fleetNumber: "HORSE" },
        }),
      ]),
    );
    renderPicker();

    await screen.findByRole("option", { name: "Sipho, on the trip with HORSE" });
    expect(requestedUrl(vi.mocked(fetch).mock.calls[0][0])).toBe("/api/drivers");
    const options = within(screen.getByLabelText("Driver"))
      .getAllByRole("option")
      .map((o) => [o.getAttribute("value"), o.textContent]);
    expect(options).toEqual([
      ["", "Nobody yet"],
      ["d1", "Melusi"],
      ["d2", "Sipho, on the trip with HORSE"],
    ]);
  });

  it("says in the box itself that the drivers are loading", async () => {
    let answer: (response: Response) => void = () => undefined;
    vi.mocked(fetch).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    renderPicker();
    const box = screen.getByLabelText("Driver");
    expect(box).toHaveDisplayValue("Loading…");
    expect(screen.getAllByText(/^Loading/)).toHaveLength(1);

    answer(respond(200, []));
    await waitFor(() => expect(box).toHaveDisplayValue("Nobody yet"));
  });

  it("calls onChange with the chosen driver's id", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(200, [driver({ userId: "d1" })]));
    const onChange = renderPicker();
    await screen.findByRole("option", { name: "Sandbox Driver" });

    await userEvent.selectOptions(screen.getByLabelText("Driver"), "d1");
    expect(onChange).toHaveBeenCalledWith("d1");
  });

  it("speaks a load failure with a button that reads the list again", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(500, { code: "boom", message: "down" }));
    renderPicker();

    expect(await statusLine()).toHaveTextContent("We could not load the drivers.");
    vi.mocked(fetch).mockResolvedValueOnce(respond(200, [driver({ userId: "d1" })]));
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("option", { name: "Sandbox Driver" });
  });
});
