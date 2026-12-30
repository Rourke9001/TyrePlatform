import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InspectionPage } from "./InspectionPage";
import { unitInspectionKey } from "./queryKeys";
import type { InspectionDetail } from "../../api/inspections";
import { forceNarrow } from "../../test/media";
import { TEST_TENANT, withTitle } from "../../test/routeTitle";
import {
  inspectionDetail,
  inspectionReading,
  jpegResponse,
  renderWithActor,
  requestedUrl,
  respond,
  respondNoContent,
  stubObjectUrls,
  testQueryClient,
  unitInspection,
} from "../../test/fixtures";
import { readFailed } from "../../test/readFailed";

const PATH = "/api/vehicles/u9/inspections/i1";

const DETAIL: InspectionDetail = inspectionDetail({
  inspection: unitInspection({
    inspectionId: "i1",
    fleetNumber: "LINK-6",
    latest: true,
    submittedAt: "2026-11-20T08:03:00Z",
    driver: { id: "d1", displayName: "Melusi" },
    addressedHere: false,
    addressedUnit: { fleetNumber: "H12", vehicleId: "h12" },
    odometerKm: 412300,
    comment: "rig walked",
    defectReport: "mud flap loose",
  }),
  units: [
    { fleetNumber: "H12", vehicleId: "h12", inScope: true, addressed: true },
    { fleetNumber: "LINK-6", vehicleId: "u9", inScope: true, addressed: false },
    { fleetNumber: "LINK-12", vehicleId: null, inScope: false, addressed: false },
  ],
  readings: [
    inspectionReading({
      positionId: "p1",
      positionCode: "1",
      displayCode: "TY001",
      treadsMm: [5, 4, 4],
      governingTreadMm: 4,
      governingIndex: 1,
      pressureKpa: 780,
      targetKpa: 800,
      pressureBasis: "COLD",
      damageFlag: true,
      damageType: "Sidewall cut",
      note: "check again",
    }),
    inspectionReading({
      positionId: "p2",
      positionCode: "2",
      displayCode: "TY002",
      treadsMm: [],
      treadAnatomy: [],
      governingTreadMm: null,
      governingIndex: null,
      orientationKnown: null,
    }),
  ],
  absentSpares: [{ positionId: "pS", positionCode: "S" }],
  warnings: [
    {
      code: "FR-INS-037",
      source: "CLIENT",
      enteredValue: "640",
      response: "ACKNOWLEDGED",
      raisedAt: "2026-11-20T08:02:00Z",
      positionCode: "1",
    },
    {
      code: "FR-INS-063",
      source: "SERVER",
      enteredValue: null,
      response: null,
      raisedAt: "2026-11-20T08:03:00Z",
      positionCode: null,
    },
    {
      code: "XYZ-1",
      source: "SERVER",
      enteredValue: null,
      response: null,
      raisedAt: "2026-11-20T08:03:01Z",
      positionCode: null,
    },
  ],
});

function serve(answer: () => Promise<Response>) {
  vi.mocked(fetch).mockImplementation((input) => {
    const url = requestedUrl(input);
    if (url === PATH) return answer();
    throw new Error(`unstubbed ${url}`);
  });
}

function renderPage(capabilities: string[] = ["ViewFleet"]) {
  return renderWithActor(<InspectionPage unitId="u9" inspectionId="i1" />, {
    capabilities,
    withRouter: true,
  });
}

function asked(): number {
  return vi.mocked(fetch).mock.calls.filter(([input]) => requestedUrl(input) === PATH).length;
}

describe("the inspection page", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("says it is loading", () => {
    serve(() => new Promise<Response>(() => undefined));
    renderPage();
    expect(screen.getByText("Loading this inspection…")).toBeInTheDocument();
  });

  it("says it did not load, and retries", async () => {
    let failing = true;
    serve(() => Promise.resolve(failing ? respond(500, {}) : respond(200, DETAIL)));
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We could not load this inspection.",
    );
    failing = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent("LINK-6");
  });

  it("says an inspection not on this unit was not found, after one request", async () => {
    serve(() =>
      Promise.resolve(respond(404, { code: "not_found", message: "no such inspection" })),
    );
    renderPage();

    expect(
      await screen.findByRole("heading", { level: 1, name: "We could not find this inspection." }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to the truck" })).toHaveAttribute(
      "href",
      "/fleet/units/u9",
    );
    expect(asked()).toBe(1);
  });

  it("heads the page with the unit, the instant, the driver, the odometer and the latest mark", async () => {
    serve(() => Promise.resolve(respond(200, DETAIL)));
    renderPage();

    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent("LINK-6");
    expect(screen.getByRole("link", { name: /Back to LINK-6/ }).getAttribute("href")).toBe(
      "/fleet/units/u9",
    );
    expect(screen.getByText("20 Nov 2026 10:03")).toBeInTheDocument();
    expect(screen.getByText("Melusi")).toBeInTheDocument();
    expect(screen.getByText("H12: 412,300 km")).toBeInTheDocument();
    expect(screen.getByText("Latest inspection")).toBeInTheDocument();
  });

  it("counts the positions read in words that agree with the count", async () => {
    const one = { ...DETAIL, inspection: { ...DETAIL.inspection, positionsRead: 1 } };
    serve(() => Promise.resolve(respond(200, one)));
    renderPage();

    expect(await screen.findByText("1 position read on this unit")).toBeInTheDocument();
  });

  it("shows a voided inspection's banner with who, when and why", async () => {
    const voided = {
      ...DETAIL,
      inspection: {
        ...DETAIL.inspection,
        latest: false,
        state: "VOIDED",
        voidReason: "wrong rig",
        voidedBy: "Nomsa",
        voidedAt: "2026-11-21T10:05:00Z",
      },
    };
    serve(() => Promise.resolve(respond(200, voided)));
    renderPage();

    const text = await screen.findByText(
      "Voided by Nomsa on 21 Nov 2026 12:05. Reason: wrong rig.",
    );
    const banner = text.closest("[role='status']");
    expect(banner).not.toBeNull();
    expect(banner).toHaveTextContent("Voided");
    expect(screen.queryByText("Latest inspection")).toBeNull();
  });

  it("shows the driver's comment and defect report", async () => {
    serve(() => Promise.resolve(respond(200, DETAIL)));
    renderPage();

    expect(await screen.findByText("rig walked")).toBeInTheDocument();
    expect(screen.getByText("mud flap loose")).toBeInTheDocument();
  });

  it("links the other units in scope and names the others", async () => {
    serve(() => Promise.resolve(respond(200, DETAIL)));
    renderPage();

    const region = await screen.findByRole("region", { name: "Read with" });
    expect(within(region).getByRole("link", { name: /H12/ }).getAttribute("href")).toBe(
      "/fleet/units/h12/inspections/i1",
    );
    expect(within(region).getByText(/LINK-12/)).toBeInTheDocument();
    expect(within(region).queryByRole("link", { name: /LINK-12/ })).toBeNull();
    expect(within(region).queryByText(/LINK-6/)).toBeNull();
  });

  it("lists the warnings in words, with position, value and response", async () => {
    serve(() => Promise.resolve(respond(200, DETAIL)));
    renderPage();

    const region = await screen.findByRole("region", { name: "Warnings" });
    const rows = within(region).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent("Pressure off target");
    expect(rows[0]).toHaveTextContent("640 kPa");
    expect(rows[0]).toHaveTextContent("Acknowledged");
    expect(rows[1]).toHaveTextContent("Rig differs from the register");
    expect(rows[1]).not.toHaveTextContent("[");
    expect(rows[2]).toHaveTextContent("Other warning (XYZ-1)");
  });

  it("says when no warnings were recorded", async () => {
    serve(() => Promise.resolve(respond(200, { ...DETAIL, warnings: [] })));
    renderPage();

    expect(await screen.findByText("No warnings were recorded.")).toBeInTheDocument();
  });

  it("lists each position's readings, the lowest, the pressure, damage and note, and an absent spare", async () => {
    serve(() => Promise.resolve(respond(200, DETAIL)));
    renderPage();

    const region = await screen.findByRole("region", { name: "Readings" });
    const rows = within(region).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(3);
    const [first, second, spare] = rows;
    expect(first).toHaveTextContent("Outer 5.0, centre 4.0 lowest, inner 4.0 mm lowest");
    expect(first).toHaveTextContent("4.0 mm");
    expect(first).toHaveTextContent("780 of 800 kPa, cold");
    expect(first).toHaveTextContent("Sidewall cut");
    expect(first).toHaveTextContent("check again");
    expect(second).toHaveTextContent("No tread entered");
    expect(spare).toHaveTextContent("Reported absent");
  });

  it("numbers the readings of a position whose side was not recorded", async () => {
    const [first, ...others] = DETAIL.readings;
    const readings = [{ ...first, orientationKnown: false }, ...others];
    serve(() => Promise.resolve(respond(200, { ...DETAIL, readings })));
    renderPage();

    const region = await screen.findByRole("region", { name: "Readings" });
    const [, cell] = within(region).getAllByRole("cell");
    expect(cell).toHaveTextContent(
      /^Reading 1: 5.0, Reading 2: 4.0 lowest, Reading 3: 4.0 mm lowest$/,
    );
  });

  it("draws the readings as cards on a phone", async () => {
    const restore = forceNarrow();
    try {
      serve(() => Promise.resolve(respond(200, DETAIL)));
      renderPage();

      const region = await screen.findByRole("region", { name: "Readings" });
      expect(
        within(region).getByRole("list", { name: "Readings by position" }),
      ).toBeInTheDocument();
      expect(within(region).queryByRole("table")).toBeNull();
    } finally {
      restore();
    }
  });
  it("offers the void to a holder of VoidInspection on an inspection not voided", async () => {
    serve(() => Promise.resolve(respond(200, DETAIL)));
    const holder = renderPage(["ViewFleet", "VoidInspection"]);
    expect(await screen.findByRole("button", { name: "Void inspection" })).toBeInTheDocument();
    holder.unmount();

    renderPage(["ViewFleet"]);
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("button", { name: "Void inspection" })).toBeNull();
  });

  it("keeps its empty status line out of the layout", async () => {
    serve(() => Promise.resolve(respond(200, DETAIL)));
    renderPage(["ViewFleet", "VoidInspection"]);
    await screen.findByRole("heading", { level: 1 });

    const line = screen.getAllByRole("status").find((el) => el.textContent === "");
    expect(line).toBeDefined();
    expect(line).toHaveClass("tr-vh");
  });

  it("offers no void on an inspection already voided", async () => {
    serve(() =>
      Promise.resolve(
        respond(200, {
          ...DETAIL,
          inspection: { ...DETAIL.inspection, latest: false, state: "VOIDED", voidReason: "x" },
        }),
      ),
    );
    renderPage(["ViewFleet", "VoidInspection"]);
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("button", { name: "Void inspection" })).toBeNull();
  });

  it("closes the dialog after a void, says so, and shows the inspection voided", async () => {
    let voided = false;
    vi.mocked(fetch).mockImplementation((input) => {
      const url = requestedUrl(input);
      if (url === "/api/inspections/i1/void") {
        voided = true;
        return Promise.resolve(respondNoContent());
      }
      if (url === PATH) {
        const inspection = voided
          ? {
              ...DETAIL.inspection,
              latest: false,
              state: "VOIDED",
              voidReason: "wrong rig",
              voidedBy: "Nomsa",
              voidedAt: "2026-11-21T10:05:00Z",
            }
          : DETAIL.inspection;
        return Promise.resolve(respond(200, { ...DETAIL, inspection }));
      }
      throw new Error(`unstubbed ${url}`);
    });
    const user = userEvent.setup();
    renderPage(["ViewFleet", "VoidInspection"]);

    await user.click(await screen.findByRole("button", { name: "Void inspection" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "wrong rig");
    await user.click(within(dialog).getByRole("button", { name: "Void inspection" }));

    expect(
      await screen.findByText(
        "Inspection voided. Its readings no longer count toward condition or exceptions.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      await screen.findByText("Voided by Nomsa on 21 Nov 2026 12:05. Reason: wrong rig."),
    ).toBeInTheDocument();
  });

  it("shows the inspection voided as soon as the void lands, before the page reads it back", async () => {
    let voided = false;
    vi.mocked(fetch).mockImplementation((input) => {
      const url = requestedUrl(input);
      if (url === "/api/inspections/i1/void") {
        voided = true;
        return Promise.resolve(respondNoContent());
      }
      if (url === PATH) {
        return voided
          ? new Promise<Response>(() => undefined)
          : Promise.resolve(respond(200, DETAIL));
      }
      throw new Error(`unstubbed ${url}`);
    });
    const user = userEvent.setup();
    renderPage(["ViewFleet", "VoidInspection"]);

    await user.click(await screen.findByRole("button", { name: "Void inspection" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "  wrong rig  ");
    await user.click(within(dialog).getByRole("button", { name: "Void inspection" }));

    expect(await screen.findByText("Voided. Reason: wrong rig.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Void inspection" })).toBeNull();
    expect(screen.queryByText("Latest inspection")).toBeNull();
  });

  it("puts focus on the page heading after a void, and back on the button after Keep it", async () => {
    let voided = false;
    vi.mocked(fetch).mockImplementation((input) => {
      const url = requestedUrl(input);
      if (url === "/api/inspections/i1/void") {
        voided = true;
        return Promise.resolve(respondNoContent());
      }
      if (url === PATH) {
        const inspection = voided
          ? { ...DETAIL.inspection, latest: false, state: "VOIDED", voidReason: "wrong rig" }
          : DETAIL.inspection;
        return Promise.resolve(respond(200, { ...DETAIL, inspection }));
      }
      throw new Error(`unstubbed ${url}`);
    });
    const user = userEvent.setup();
    renderPage(["ViewFleet", "VoidInspection"]);

    const button = await screen.findByRole("button", { name: "Void inspection" });
    await user.click(button);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Keep it" }));
    expect(button).toHaveFocus();

    await user.click(button);
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "wrong rig");
    await user.click(within(dialog).getByRole("button", { name: "Void inspection" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  });

  it("gives focus back to Void inspection where the browser does not focus a pressed button", async () => {
    vi.mocked(fetch).mockImplementation(() => Promise.resolve(respond(200, DETAIL)));
    renderPage(["ViewFleet", "VoidInspection"]);
    const opener = await screen.findByRole("button", { name: "Void inspection" });
    fireEvent.click(opener);
    expect(screen.getByRole("dialog")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opener).toHaveFocus();
  });

  it("puts focus on the page heading when a voided read-back removes the button while it holds focus", async () => {
    let voided = false;
    vi.mocked(fetch).mockImplementation((input) => {
      const url = requestedUrl(input);
      if (url === PATH) {
        const inspection = voided
          ? { ...DETAIL.inspection, latest: false, state: "VOIDED", voidReason: "x" }
          : DETAIL.inspection;
        return Promise.resolve(respond(200, { ...DETAIL, inspection }));
      }
      throw new Error(`unstubbed ${url}`);
    });
    const client = testQueryClient();
    renderWithActor(<InspectionPage unitId="u9" inspectionId="i1" />, {
      capabilities: ["ViewFleet", "VoidInspection"],
      withRouter: true,
      client,
    });

    const button = await screen.findByRole("button", { name: "Void inspection" });
    act(() => {
      button.focus();
    });
    expect(button).toHaveFocus();

    voided = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: unitInspectionKey("u9", "i1") });
    });
    await screen.findByText("Voided. Reason: x.");
    expect(screen.queryByRole("button", { name: "Void inspection" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  });

  it("leaves focus alone when a later void is read back after the dialog was kept and focus moved off", async () => {
    let voided = false;
    vi.mocked(fetch).mockImplementation((input) => {
      const url = requestedUrl(input);
      if (url === PATH) {
        const inspection = voided
          ? { ...DETAIL.inspection, latest: false, state: "VOIDED", voidReason: "x" }
          : DETAIL.inspection;
        return Promise.resolve(respond(200, { ...DETAIL, inspection }));
      }
      throw new Error(`unstubbed ${url}`);
    });
    const client = testQueryClient();
    const user = userEvent.setup();
    renderWithActor(<InspectionPage unitId="u9" inspectionId="i1" />, {
      capabilities: ["ViewFleet", "VoidInspection"],
      withRouter: true,
      client,
    });

    const button = await screen.findByRole("button", { name: "Void inspection" });
    await user.click(button);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Keep it" }));
    expect(button).toHaveFocus();
    act(() => {
      button.blur();
    });
    expect(document.body).toHaveFocus();

    voided = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: unitInspectionKey("u9", "i1") });
    });
    await screen.findByText("Voided. Reason: x.");
    expect(document.body).toHaveFocus();
    expect(screen.getByRole("heading", { level: 1 })).not.toHaveFocus();
  });

  it("says a refused void in the dialog, then on the page, and opens without it and without the reason", async () => {
    vi.mocked(fetch).mockImplementation((input) => {
      const url = requestedUrl(input);
      if (url === "/api/inspections/i1/void") {
        return Promise.resolve(respond(403, { code: "forbidden", message: "forbidden" }));
      }
      if (url === PATH) return Promise.resolve(respond(200, DETAIL));
      throw new Error(`unstubbed ${url}`);
    });
    const user = userEvent.setup();
    renderPage(["ViewFleet", "VoidInspection"]);

    const button = await screen.findByRole("button", { name: "Void inspection" });
    await user.click(button);
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "wrong rig");
    await user.click(within(dialog).getByRole("button", { name: "Void inspection" }));
    await within(dialog).findByRole("alert");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    await user.click(within(dialog).getByRole("button", { name: "Keep it" }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Only a controller, depot manager or org admin can void an inspection.",
    );
    await user.click(button);

    const again = screen.getByRole("dialog");
    expect(within(again).getByRole("textbox", { name: "Reason" })).toHaveValue("");
    expect(within(again).queryByRole("alert")).toBeNull();
  });

  it("keeps focus in the dialog when the void is refused", async () => {
    vi.mocked(fetch).mockImplementation((input) => {
      const url = requestedUrl(input);
      if (url === "/api/inspections/i1/void") {
        return Promise.resolve(
          respond(422, { code: "TY019", message: "this inspection is already voided" }),
        );
      }
      if (url === PATH) return Promise.resolve(respond(200, DETAIL));
      throw new Error(`unstubbed ${url}`);
    });
    const user = userEvent.setup();
    renderPage(["ViewFleet", "VoidInspection"]);

    await user.click(await screen.findByRole("button", { name: "Void inspection" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "wrong rig");
    await user.click(within(dialog).getByRole("button", { name: "Void inspection" }));

    expect(
      await within(dialog).findByText("this inspection is already voided"),
    ).toBeInTheDocument();
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(screen.getByRole("heading", { level: 1 })).not.toHaveFocus();
  });

  it("reads the inspection back when the void is refused as already voided", async () => {
    let refused = false;
    vi.mocked(fetch).mockImplementation((input) => {
      const url = requestedUrl(input);
      if (url === "/api/inspections/i1/void") {
        refused = true;
        return Promise.resolve(
          respond(422, { code: "TY019", message: "this inspection is already voided" }),
        );
      }
      if (url === PATH) {
        const inspection = refused
          ? {
              ...DETAIL.inspection,
              latest: false,
              state: "VOIDED",
              voidReason: "wrong tyre",
              voidedBy: "Nomsa",
              voidedAt: "2026-11-21T10:05:00Z",
            }
          : DETAIL.inspection;
        return Promise.resolve(respond(200, { ...DETAIL, inspection }));
      }
      throw new Error(`unstubbed ${url}`);
    });
    const client = testQueryClient();
    client.setQueryData(["unit-inspections", "u9"], { pages: [], pageParams: [null] });
    const user = userEvent.setup();
    renderWithActor(<InspectionPage unitId="u9" inspectionId="i1" />, {
      capabilities: ["ViewFleet", "VoidInspection"],
      withRouter: true,
      client,
    });

    await user.click(await screen.findByRole("button", { name: "Void inspection" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "wrong rig");
    await user.click(within(dialog).getByRole("button", { name: "Void inspection" }));

    expect(
      await within(dialog).findByText("this inspection is already voided"),
    ).toBeInTheDocument();
    expect(
      await screen.findByText("Voided by Nomsa on 21 Nov 2026 12:05. Reason: wrong tyre."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Latest inspection")).toBeNull();
    expect(client.getQueryState(["unit-inspections", "u9"])?.isInvalidated).toBe(true);
  });

  it("puts focus on the page heading when a refused void's read-back removes the button while the dialog is open", async () => {
    let refused = false;
    let release: () => void = () => undefined;
    vi.mocked(fetch).mockImplementation((input) => {
      const url = requestedUrl(input);
      if (url === "/api/inspections/i1/void") {
        refused = true;
        return Promise.resolve(
          respond(422, { code: "TY019", message: "this inspection is already voided" }),
        );
      }
      if (url === PATH) {
        if (!refused) return Promise.resolve(respond(200, DETAIL));
        const inspection = {
          ...DETAIL.inspection,
          latest: false,
          state: "VOIDED",
          voidReason: "x",
        };
        return new Promise<Response>((resolve) => {
          release = () => {
            resolve(respond(200, { ...DETAIL, inspection }));
          };
        });
      }
      throw new Error(`unstubbed ${url}`);
    });
    const user = userEvent.setup();
    renderPage(["ViewFleet", "VoidInspection"]);

    await user.click(await screen.findByRole("button", { name: "Void inspection" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "wrong rig");
    await user.click(within(dialog).getByRole("button", { name: "Void inspection" }));
    await within(dialog).findByText("this inspection is already voided");
    act(() => {
      release();
    });
    await screen.findByText("Voided. Reason: x.");
    await user.click(within(dialog).getByRole("button", { name: "Keep it" }));
    expect(screen.queryByRole("button", { name: "Void inspection" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
    expect(screen.getByRole("alert")).toHaveTextContent("this inspection is already voided");
  });

  it("puts focus on the page heading when the read-back lands after the dialog has closed", async () => {
    let refused = false;
    let release: () => void = () => undefined;
    vi.mocked(fetch).mockImplementation((input) => {
      const url = requestedUrl(input);
      if (url === "/api/inspections/i1/void") {
        refused = true;
        return Promise.resolve(
          respond(422, { code: "TY019", message: "this inspection is already voided" }),
        );
      }
      if (url === PATH) {
        if (!refused) return Promise.resolve(respond(200, DETAIL));
        const inspection = {
          ...DETAIL.inspection,
          latest: false,
          state: "VOIDED",
          voidReason: "x",
        };
        return new Promise<Response>((resolve) => {
          release = () => {
            resolve(respond(200, { ...DETAIL, inspection }));
          };
        });
      }
      throw new Error(`unstubbed ${url}`);
    });
    const user = userEvent.setup();
    renderPage(["ViewFleet", "VoidInspection"]);

    const button = await screen.findByRole("button", { name: "Void inspection" });
    await user.click(button);
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "wrong rig");
    await user.click(within(dialog).getByRole("button", { name: "Void inspection" }));
    await within(dialog).findByText("this inspection is already voided");
    await user.click(within(dialog).getByRole("button", { name: "Keep it" }));
    expect(button).toHaveFocus();

    act(() => {
      release();
    });
    await screen.findByText("Voided. Reason: x.");
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  });

  it("marks the voided inspection on every unit's page it is cached for, and no other", async () => {
    vi.mocked(fetch).mockImplementation((input) => {
      const url = requestedUrl(input);
      if (url === "/api/inspections/i1/void") {
        return Promise.resolve(respondNoContent());
      }
      if (url === PATH) return Promise.resolve(respond(200, DETAIL));
      throw new Error(`unstubbed ${url}`);
    });
    const client = testQueryClient();
    const other = { ...DETAIL, inspection: { ...DETAIL.inspection, inspectionId: "i2" } };
    client.setQueryData(["unit-inspection", "h12", "i1"], DETAIL);
    client.setQueryData(["unit-inspection", "u9", "i2"], other);
    const user = userEvent.setup();
    renderWithActor(<InspectionPage unitId="u9" inspectionId="i1" />, {
      capabilities: ["ViewFleet", "VoidInspection"],
      withRouter: true,
      client,
    });

    await user.click(await screen.findByRole("button", { name: "Void inspection" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "wrong rig");
    await user.click(within(dialog).getByRole("button", { name: "Void inspection" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    const sibling = client.getQueryData<InspectionDetail>(["unit-inspection", "h12", "i1"]);
    expect(sibling?.inspection.state).toBe("VOIDED");
    expect(sibling?.inspection.voidReason).toBe("wrong rig");
    expect(sibling?.inspection.latest).toBe(false);
    const untouched = client.getQueryData<InspectionDetail>(["unit-inspection", "u9", "i2"]);
    expect(untouched?.inspection.state).toBe("SYNCED");
  });

  it("keeps the inspection and the void's word through a refresh that fails, and retries", async () => {
    let failing = false;
    vi.mocked(fetch).mockImplementation((input) => {
      const url = requestedUrl(input);
      if (url === "/api/inspections/i1/void") {
        failing = true;
        return Promise.resolve(respondNoContent());
      }
      if (url === PATH) return Promise.resolve(failing ? respond(500, {}) : respond(200, DETAIL));
      throw new Error(`unstubbed ${url}`);
    });
    const user = userEvent.setup();
    renderPage(["ViewFleet", "VoidInspection"]);

    await user.click(await screen.findByRole("button", { name: "Void inspection" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "wrong rig");
    await user.click(within(dialog).getByRole("button", { name: "Void inspection" }));

    const notice = await screen.findByRole("alert");
    expect(notice).toHaveTextContent("We could not check this inspection.");
    expect(screen.queryByText("We could not load this inspection.")).toBeNull();
    expect(
      screen.getByText(
        "Inspection voided. Its readings no longer count toward condition or exceptions.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Readings" })).toBeInTheDocument();

    failing = false;
    await user.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => {
      expect(screen.queryByRole("alert")).toBeNull();
    });
    expect(screen.getByRole("region", { name: "Readings" })).toBeInTheDocument();
  });

  it("says an inspection no longer on this unit was not found, over the copy it had loaded", async () => {
    let gone = false;
    serve(() =>
      Promise.resolve(
        gone
          ? respond(404, { code: "not_found", message: "no such inspection" })
          : respond(200, DETAIL),
      ),
    );
    const client = testQueryClient();
    renderWithActor(withTitle("Inspection", <InspectionPage unitId="u9" inspectionId="i1" />), {
      capabilities: ["ViewFleet"],
      withRouter: true,
      client,
    });
    await screen.findByRole("heading", { level: 1 });
    await waitFor(() => expect(document.title).toBe(`Inspection of LINK-6, ${TEST_TENANT}`));

    gone = true;
    await act(() => client.refetchQueries());
    expect(await screen.findByText("We could not find this inspection.")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Readings" })).toBeNull();
    await waitFor(() => expect(document.title).toBe(`Inspection, ${TEST_TENANT}`));
  });

  it("keeps the reason typed for a void through a refresh that fails, and says so when the question closes", async () => {
    let failing = false;
    serve(() => Promise.resolve(failing ? respond(500, {}) : respond(200, DETAIL)));
    const client = testQueryClient();
    const user = userEvent.setup();
    renderWithActor(<InspectionPage unitId="u9" inspectionId="i1" />, {
      capabilities: ["ViewFleet", "VoidInspection"],
      withRouter: true,
      client,
    });
    await user.click(await screen.findByRole("button", { name: "Void inspection" }));
    const dialog = screen.getByRole("dialog");
    const reason = within(dialog).getByRole("textbox", { name: "Reason" });
    await user.type(reason, "wrong rig");

    failing = true;
    await act(() => client.refetchQueries());
    await readFailed(client);
    expect(screen.queryByText("We could not check this inspection.")).toBeNull();
    expect(reason).toHaveValue("wrong rig");
    expect(reason).toHaveFocus();
    await user.click(within(dialog).getByRole("button", { name: "Keep it" }));
    expect(await screen.findByText("We could not check this inspection.")).toBeVisible();
  });

  it("does not call an inspection freshly read because it was voided here", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-22T08:00:00Z") });
    try {
      let failing = false;
      vi.mocked(fetch).mockImplementation((input) => {
        const url = requestedUrl(input);
        if (url === "/api/inspections/i1/void") {
          failing = true;
          return Promise.resolve(respondNoContent());
        }
        if (url === PATH) return Promise.resolve(failing ? respond(500, {}) : respond(200, DETAIL));
        throw new Error(`unstubbed ${url}`);
      });
      const user = userEvent.setup();
      renderPage(["ViewFleet", "VoidInspection"]);
      await user.click(await screen.findByRole("button", { name: "Void inspection" }));
      const dialog = screen.getByRole("dialog");
      await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "wrong rig");

      vi.setSystemTime(new Date("2026-11-22T08:30:00Z"));
      await user.click(within(dialog).getByRole("button", { name: "Void inspection" }));
      expect(await screen.findByText(/What you see was read at 10:00\./)).toBeInTheDocument();
      expect(screen.getByText("Voided. Reason: wrong rig.")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the inspection page's photographs", () => {
  const PHOTOS = [
    { id: "ph1", capturedAt: "2026-11-20T08:01:00Z", sizeBytes: 400_000 },
    { id: "ph2", capturedAt: "2026-11-20T08:02:00Z", sizeBytes: 380_000 },
  ];
  const WITH_PHOTOS: InspectionDetail = {
    ...DETAIL,
    readings: [
      { ...DETAIL.readings[0], photos: PHOTOS },
      { ...DETAIL.readings[1], photos: [] },
    ],
  };

  beforeEach(() => {
    stubObjectUrls();
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = requestedUrl(input);
        if (url === PATH) return Promise.resolve(respond(200, WITH_PHOTOS));
        if (url.startsWith("/api/photos/")) return Promise.resolve(jpegResponse());
        throw new Error(`unstubbed ${url}`);
      }),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const photoReads = () =>
    vi.mocked(fetch).mock.calls.filter(([input]) => requestedUrl(input).startsWith("/api/photos/"))
      .length;

  it("counts a reading's photographs, and fetches none until they are opened", async () => {
    const user = userEvent.setup();
    renderPage();

    const region = await screen.findByRole("region", { name: "Readings" });
    const [first, second] = within(region).getAllByRole("row").slice(1);
    const show = within(first).getByRole("button", { name: "Show 2 photos" });
    expect(show).toHaveAttribute("aria-expanded", "false");
    expect(second).toHaveTextContent("None");
    expect(photoReads()).toBe(0);
    expect(screen.queryByRole("region", { name: "Photographs" })).toBeNull();

    await user.click(show);

    const card = await screen.findByRole("region", { name: "Photographs" });
    const opened = await within(card).findAllByRole("button", { name: "Open photo: Position 1" });
    expect(opened).toHaveLength(2);
    expect(card).toHaveTextContent("20 Nov 2026 10:01");
    expect(card).toHaveTextContent("20 Nov 2026 10:02");
    expect(photoReads()).toBe(2);
    const hide = within(first).getByRole("button", { name: "Hide photos" });
    expect(hide).toHaveAttribute("aria-expanded", "true");

    await user.click(hide);
    expect(screen.queryByRole("region", { name: "Photographs" })).toBeNull();
  });
});

describe("the inspection page's owed photographs", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const at = "2026-11-20T08:02:00Z";
  const body = inspectionDetail({
    readings: [
      inspectionReading({ positionId: "p1", positionCode: "1", photoAsked: true, photos: [] }),
      inspectionReading({
        positionId: "p2",
        positionCode: "2",
        sequence: 2,
        photoAsked: true,
        photos: [{ id: "ph1", capturedAt: at, sizeBytes: 10 }],
      }),
    ],
    warnings: [
      {
        code: "FR-INS-027",
        source: "SERVER",
        enteredValue: "t1",
        response: null,
        raisedAt: at,
        positionCode: "1",
      },
      {
        code: "FR-INS-039",
        source: "CLIENT",
        enteredValue: null,
        response: "ACKNOWLEDGED",
        raisedAt: at,
        positionCode: "1",
      },
    ],
  });

  it("says an asked-for photograph has not arrived, and shows one that has", async () => {
    serve(() => Promise.resolve(respond(200, body)));
    renderPage();
    expect(await screen.findByText("Photo asked for, not received")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show 1 photo" })).toBeInTheDocument();
  });

  it("names the tyre report and the ask in the warnings", async () => {
    serve(() => Promise.resolve(respond(200, body)));
    renderPage();
    expect(await screen.findByText("Not the tyre the driver expected")).toBeInTheDocument();
    expect(screen.getByText("Photo asked for")).toBeInTheDocument();
  });
});
