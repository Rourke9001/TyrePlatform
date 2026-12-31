import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OdometerPanel } from "./OdometerPanel";
import { ActorContext } from "../../auth/actorContext";
import type { Unit } from "../../api/units";
import {
  requestedUrl,
  respond,
  respondNoContent,
  sentBody,
  signedInAs,
  testQueryClient,
  unit,
} from "../../test/fixtures";

const LATEST = { readingDate: "2026-10-21", odometerKm: 412833, source: "INSPECTION" };

function renderPanel(overrides: Partial<Unit> = {}, capabilities = ["ManageAssets"]) {
  return render(
    <ActorContext.Provider value={signedInAs({ capabilities })}>
      <QueryClientProvider client={testQueryClient()}>
        <OdometerPanel unit={unit({ id: "u9", ...overrides })} />
      </QueryClientProvider>
    </ActorContext.Provider>,
  );
}

function dateField(): HTMLInputElement {
  return screen.getByLabelText<HTMLInputElement>("Date");
}

describe("the unit's odometer panel", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders nothing for a unit with no odometer", () => {
    const { container } = renderPanel({ hasOdometer: false });
    expect(container.textContent).toBe("");
  });

  it("reads the latest reading with where it came from", () => {
    const cases: [Unit["latestOdometer"], string][] = [
      [LATEST, "412,833 km on 21 Oct 2026, from an inspection"],
      [{ ...LATEST, source: "IMPORT" }, "412,833 km on 21 Oct 2026, imported"],
      [{ ...LATEST, source: "MANUAL" }, "412,833 km on 21 Oct 2026, entered by hand"],
      [null, "No reading yet"],
    ];
    for (const [latestOdometer, text] of cases) {
      const { unmount } = renderPanel({ latestOdometer });
      expect(screen.getByText(text)).toBeTruthy();
      unmount();
    }
  });

  it("offers no form without ManageAssets", () => {
    renderPanel({ latestOdometer: LATEST }, []);
    expect(screen.queryByRole("button", { name: "Check" })).toBeNull();
  });

  it("refuses an odometer that is not whole digits and sends nothing", async () => {
    const user = userEvent.setup();
    renderPanel({ latestOdometer: LATEST });
    await user.type(screen.getByRole("textbox", { name: "Odometer" }), "125 000");
    await user.click(screen.getByRole("button", { name: "Check" }));
    expect(
      screen.getByText(
        "Enter the odometer in whole kilometres, digits only, no spaces, commas, decimal point or units.",
      ),
    ).toBeTruthy();
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("moves focus to the first field in error", async () => {
    const user = userEvent.setup();
    renderPanel({ latestOdometer: LATEST });
    const odometer = screen.getByRole("textbox", { name: "Odometer" });
    await user.type(odometer, "125 000");
    await user.click(screen.getByRole("button", { name: "Check" }));
    expect(document.activeElement).toBe(odometer);
    expect(odometer.getAttribute("aria-describedby")).toBeTruthy();

    await user.clear(dateField());
    await user.click(screen.getByRole("button", { name: "Check" }));
    expect(document.activeElement).toBe(dateField());
  });

  it("refuses a cleared date and sends nothing", async () => {
    const user = userEvent.setup();
    renderPanel({ latestOdometer: LATEST });
    await user.clear(dateField());
    await user.type(screen.getByRole("textbox", { name: "Odometer" }), "412900");
    await user.click(screen.getByRole("button", { name: "Check" }));
    expect(screen.getByText("Enter the date of the reading.")).toBeTruthy();
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("refuses an odometer too long to be a reading, and sends nothing", async () => {
    const user = userEvent.setup();
    renderPanel({ latestOdometer: LATEST });
    await user.type(screen.getByRole("textbox", { name: "Odometer" }), "1234567890123456789");
    await user.click(screen.getByRole("button", { name: "Check" }));
    expect(screen.getByText("That odometer has too many digits to be a reading.")).toBeTruthy();
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("checks, shows the reading before and the km a day, then records", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(200, { previous: LATEST, kmPerDay: 67 }))
      .mockResolvedValueOnce(respondNoContent());
    const user = userEvent.setup();
    renderPanel({ latestOdometer: LATEST });
    const day = dateField().value;
    expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    await user.type(screen.getByRole("textbox", { name: "Odometer" }), "412900");
    await user.click(screen.getByRole("button", { name: "Check" }));

    expect(
      await screen.findByText("Previous reading: 412,833 km on 21 Oct 2026, from an inspection."),
    ).toBeTruthy();
    expect(screen.getByText("That is 67 km a day since then.")).toBeTruthy();
    expect(requestedUrl(vi.mocked(fetch).mock.calls[0][0])).toBe(
      "/api/vehicles/u9/odometer-readings/check",
    );
    expect(sentBody(0)).toEqual({ readingDate: day, odometerKm: 412900 });

    await user.click(screen.getByRole("button", { name: "Record this reading" }));
    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toBe("The reading was recorded.");
    });
    expect(requestedUrl(vi.mocked(fetch).mock.calls[1][0])).toBe(
      "/api/vehicles/u9/odometer-readings",
    );
    expect(sentBody(1)).toEqual({ readingDate: day, odometerKm: 412900 });
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Odometer" }).value).toBe("");
  });

  it("keeps an odometer typed while the reading was being recorded", async () => {
    let recorded: (r: Response) => void = () => undefined;
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(200, { previous: null, kmPerDay: null }))
      .mockReturnValueOnce(
        new Promise<Response>((resolve) => {
          recorded = resolve;
        }),
      );
    const user = userEvent.setup();
    renderPanel({ latestOdometer: null });
    const odometer = screen.getByRole<HTMLInputElement>("textbox", { name: "Odometer" });
    await user.type(odometer, "5000");
    await user.click(screen.getByRole("button", { name: "Check" }));
    await user.click(await screen.findByRole("button", { name: "Record this reading" }));
    await user.clear(odometer);
    await user.type(odometer, "5200");
    recorded(respondNoContent());
    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toBe("The reading was recorded.");
    });
    expect(odometer.value).toBe("5200");
  });

  it("keeps the odometer when only the date changed while the reading was being recorded", async () => {
    let recorded: (r: Response) => void = () => undefined;
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(200, { previous: null, kmPerDay: null }))
      .mockReturnValueOnce(
        new Promise<Response>((resolve) => {
          recorded = resolve;
        }),
      );
    const user = userEvent.setup();
    renderPanel({ latestOdometer: null });
    const odometer = screen.getByRole<HTMLInputElement>("textbox", { name: "Odometer" });
    await user.type(odometer, "5000");
    await user.click(screen.getByRole("button", { name: "Check" }));
    await user.click(await screen.findByRole("button", { name: "Record this reading" }));
    fireEvent.change(dateField(), { target: { value: "2026-01-02" } });
    recorded(respondNoContent());
    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toBe("The reading was recorded.");
    });
    expect(dateField().value).toBe("2026-01-02");
    expect(odometer.value).toBe("5000");
  });

  it("announces the confirmation through a live region already on the page", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(200, { previous: LATEST, kmPerDay: 67 }));
    const user = userEvent.setup();
    const { container } = renderPanel({ latestOdometer: LATEST });
    const region = container.querySelector('[aria-live="polite"]');
    expect(region).not.toBeNull();
    expect(region?.textContent).toBe("");
    await user.type(screen.getByRole("textbox", { name: "Odometer" }), "412900");
    await user.click(screen.getByRole("button", { name: "Check" }));
    await screen.findByText("That is 67 km a day since then.");
    expect(container.querySelector('[aria-live="polite"]')).toBe(region);
    expect(region?.textContent).toContain(
      "Previous reading: 412,833 km on 21 Oct 2026, from an inspection.",
    );
  });

  it("announces the recorded reading through a status region already on the page", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(200, { previous: null, kmPerDay: null }))
      .mockResolvedValueOnce(respondNoContent());
    const user = userEvent.setup();
    renderPanel({ latestOdometer: null });
    const region = screen.getByRole("status");
    expect(region.textContent).toBe("");
    await user.type(screen.getByRole("textbox", { name: "Odometer" }), "5000");
    await user.click(screen.getByRole("button", { name: "Check" }));
    await user.click(await screen.findByRole("button", { name: "Record this reading" }));
    await waitFor(() => {
      expect(region.textContent).toBe("The reading was recorded.");
    });
    expect(screen.getByRole("status")).toBe(region);
  });

  it("drops the confirmation once a field changes", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(200, { previous: null, kmPerDay: null }));
    const user = userEvent.setup();
    renderPanel({ latestOdometer: null });
    await user.type(screen.getByRole("textbox", { name: "Odometer" }), "05000");
    await user.click(screen.getByRole("button", { name: "Check" }));
    expect(await screen.findByText("No earlier reading.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Record this reading" })).toBeTruthy();

    await user.type(screen.getByRole("textbox", { name: "Odometer" }), "1");
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Record this reading" })).toBeNull();
    });
  });

  it("offers no record when the odometer changed while the check was in flight", async () => {
    let answer: (r: Response) => void = () => undefined;
    vi.mocked(fetch).mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        answer = resolve;
      }),
    );
    const user = userEvent.setup();
    renderPanel({ latestOdometer: null });
    await user.type(screen.getByRole("textbox", { name: "Odometer" }), "5000");
    await user.click(screen.getByRole("button", { name: "Check" }));
    await user.type(screen.getByRole("textbox", { name: "Odometer" }), "1");
    answer(respond(200, { previous: null, kmPerDay: null }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Check" })).toBeEnabled();
    });
    expect(screen.queryByRole("button", { name: "Record this reading" })).toBeNull();
  });

  describe("when the tenant's day turns while the page stands open", () => {
    const EVENING = Date.UTC(2026, 11, 10, 21, 50);
    const odometer = () => screen.getByRole("textbox", { name: "Odometer" });
    const nextDay = () =>
      act(() => {
        vi.advanceTimersByTime(11 * 60_000);
      });

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
      vi.setSystemTime(EVENING);
      vi.mocked(fetch).mockImplementation(() =>
        Promise.resolve(respond(200, { previous: null, kmPerDay: null })),
      );
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("reads on the new day, and what was checked for the old one is checked again", async () => {
      renderPanel();
      expect(dateField()).toHaveValue("2026-12-10");
      await userEvent.type(odometer(), "125000");
      await userEvent.click(screen.getByRole("button", { name: "Check" }));
      await screen.findByRole("button", { name: "Record this reading" });
      nextDay();
      expect(dateField()).toHaveValue("2026-12-11");
      expect(dateField()).toHaveAttribute("max", "2026-12-11");
      expect(odometer()).toHaveValue("125000");
      expect(screen.queryByRole("button", { name: "Record this reading" })).toBeNull();

      await userEvent.click(screen.getByRole("button", { name: "Check" }));
      await userEvent.click(await screen.findByRole("button", { name: "Record this reading" }));
      await screen.findByText("The reading was recorded.");
      const last = vi.mocked(fetch).mock.calls.length - 1;
      expect(sentBody(last)).toEqual({ readingDate: "2026-12-11", odometerKm: 125000 });
    });

    it("stays on a day that somebody chose", () => {
      renderPanel();
      fireEvent.change(dateField(), { target: { value: "2026-12-08" } });
      nextDay();
      expect(dateField()).toHaveValue("2026-12-08");
    });

    it("stays empty when somebody emptied it", () => {
      renderPanel();
      fireEvent.change(dateField(), { target: { value: "" } });
      nextDay();
      expect(dateField()).toHaveValue("");
    });
  });

  it("shows a refusal in the server's own words", async () => {
    const message = "This unit already has 412,833 km on 21 Oct 2026, from an inspection.";
    vi.mocked(fetch).mockResolvedValueOnce(respond(422, { code: "TY037", message }));
    const user = userEvent.setup();
    renderPanel({ latestOdometer: LATEST });
    await user.type(screen.getByRole("textbox", { name: "Odometer" }), "412833");
    await user.click(screen.getByRole("button", { name: "Check" }));
    expect((await screen.findByRole("alert")).textContent).toBe(message);
  });
});
