import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OdometerPanel } from "./OdometerPanel";
import { ActorContext } from "../../auth/actorContext";
import type { Unit } from "../../api/units";
import { me, requestedUrl, respond, sentBody, testQueryClient, unit } from "../../test/fixtures";

const LATEST = { readingDate: "2026-10-21", odometerKm: 412833, source: "INSPECTION" };

function renderPanel(overrides: Partial<Unit> = {}, capabilities = ["ManageAssets"]) {
  return render(
    <ActorContext.Provider value={{ actor: me({ capabilities }), settled: true }}>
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

  // A trailer has no odometer (BR-FIT-004), so the panel has nothing to say.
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

  // A field's error is tied to it only by aria-describedby, which is read
  // when the field takes focus, so focus moves to the first field in error.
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

  // A cleared date and an odometer past what a number holds exactly are
  // refused here in the panel's words, not by the API's field text or the
  // "call support" fallback.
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

  // The confirm step reads the reading before the typed day from SQL, since
  // for a back-dated day it is not the latest one (spec D5).
  it("checks, shows the reading before and the km a day, then records", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(200, { previous: LATEST, kmPerDay: 67 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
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

  // What the manager types while a reading is being recorded is the next
  // reading; the write's success clears only the one it recorded.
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
    recorded(new Response(null, { status: 204 }));
    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toBe("The reading was recorded.");
    });
    expect(odometer.value).toBe("5200");
  });

  // The km is cleared only when it is still the reading recorded, and a
  // reading is its day and its km together.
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
    recorded(new Response(null, { status: 204 }));
    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toBe("The reading was recorded.");
    });
    expect(dateField().value).toBe("2026-01-02");
    expect(odometer.value).toBe("5000");
  });

  // A live region is announced when its content changes, not when it is
  // mounted with it, so the region is there before the check answers.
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

  // The success is announced only if its region is on the page before the
  // write answers (NFR-USE-010).
  it("announces the recorded reading through a status region already on the page", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(200, { previous: null, kmPerDay: null }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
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

  // A reading is written once (DR-018): an answer for a value the manager has
  // since changed must not offer to record the old one.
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

  // TY037 names the reading it clashes with; that sentence is the refusal.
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
