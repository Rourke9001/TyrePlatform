import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ExceptionRecord as Record } from "../api/exceptions";
import {
  exceptionRecord,
  jpegResponse,
  renderWithActor,
  requestedUrl,
  respond,
  sentBody,
  stubObjectUrls,
} from "../test/fixtures";
import ExceptionRecord from "./ExceptionRecord";

const MANAGE = ["ViewFleet", "ManageExceptions"];
const OPEN = exceptionRecord({
  moves: ["acknowledge", "action", "close", "assign"],
  assignees: [
    { userId: "u1", displayName: "T. Mokoena", role: "CONTROLLER" },
    { userId: "u2", displayName: "Sandbox Controller", role: "CONTROLLER" },
  ],
});

// Answers the record's read with each body in turn, and each move with the
// status and body given.
function stub(
  reads: { status: number; body: unknown }[],
  move?: { status: number; body: unknown },
) {
  let n = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestedUrl(input);
      if (init?.method === "POST" && move) return Promise.resolve(respond(move.status, move.body));
      if (url === "/api/exceptions/r1") {
        const r = reads[Math.min(n, reads.length - 1)];
        n += 1;
        return Promise.resolve(respond(r.status, r.body));
      }
      return Promise.resolve(respond(404, { code: "not_found", message: "no" }));
    }),
  );
}

function reads(): string[] {
  return vi
    .mocked(fetch)
    .mock.calls.filter((c) => c[1]?.method !== "POST")
    .map((c) => requestedUrl(c[0]));
}

// The moves the page sent, as [path, body], in order.
function posts(): [string, unknown][] {
  return vi
    .mocked(fetch)
    .mock.calls.flatMap((c, i): [string, unknown][] =>
      c[1]?.method === "POST" ? [[requestedUrl(c[0]), sentBody(i)]] : [],
    );
}

function render(capabilities: string[]) {
  return renderWithActor(<ExceptionRecord exceptionId="r1" />, { capabilities, withRouter: true });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ExceptionRecord", () => {
  it("shows the record with no actions to a reader without ManageExceptions", async () => {
    stub([{ status: 200, body: { ...OPEN, moves: [], assignees: null } }]);
    render(["ViewFleet"]);
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Tread below removal threshold (FR-EXC-020)",
      }),
    ).toBeInTheDocument();
    expect(screen.getByText("Raised", { selector: ".tr-badge, .tr-badge *" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Acknowledge" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
    const timeline = screen.getByRole("list", { name: "Timeline" });
    expect(within(timeline).getByText("System")).toBeInTheDocument();
  });

  it("offers the moves the server allows to a holder of ManageExceptions", async () => {
    stub([{ status: 200, body: OPEN }]);
    render(MANAGE);
    expect(await screen.findByRole("button", { name: "Acknowledge" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mark actioned" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Change" })).toBeInTheDocument();
  });

  // FR-EXC-009: a close needs a note, refused in the field before any write.
  it("refuses an empty close note in the field and sends the trimmed note", async () => {
    const user = userEvent.setup();
    const closed = exceptionRecord({
      exception: { state: "CLOSED", open: false, closedAt: "2026-12-06T11:00:00Z" },
      closedBecause: "BY_HAND",
      closedByName: "T. Mokoena",
      resolutionNote: "replaced",
    });
    stub([{ status: 200, body: OPEN }], { status: 200, body: closed });
    render(MANAGE);
    await user.click(await screen.findByRole("button", { name: "Close" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Close exception" }));
    expect(within(dialog).getByText("Say what was done.")).toBeInTheDocument();
    // TYRE-461: the error is read with the field it names.
    expect(within(dialog).getByRole("textbox", { name: "What was done" })).toHaveFocus();
    expect(posts()).toEqual([]);
    await user.type(within(dialog).getByRole("textbox", { name: "What was done" }), "  replaced  ");
    await user.click(within(dialog).getByRole("button", { name: "Close exception" }));
    await waitFor(() => {
      expect(posts()).toEqual([["/api/exceptions/r1/close", { note: "replaced" }]]);
    });
  });

  // U264 item 2: the action note is optional, and an empty one is none.
  it("sends null for an empty action note", async () => {
    const user = userEvent.setup();
    stub([{ status: 200, body: OPEN }], { status: 200, body: OPEN });
    render(MANAGE);
    await user.click(await screen.findByRole("button", { name: "Mark actioned" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Mark actioned" }));
    await waitFor(() => {
      expect(posts()).toEqual([["/api/exceptions/r1/action", { note: null }]]);
    });
  });

  // Review Focus 4: a second tap, or a move from a stale page, shows the
  // server's words and reads the record again (red team M4).
  it("shows a TY030 refusal and reads the record again", async () => {
    const user = userEvent.setup();
    stub([{ status: 200, body: OPEN }], {
      status: 422,
      body: {
        code: "TY030",
        message: "this exception is acknowledged; only a raised exception is acknowledged",
      },
    });
    render(MANAGE);
    await user.click(await screen.findByRole("button", { name: "Acknowledge" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "this exception is acknowledged; only a raised exception is acknowledged",
    );
    await waitFor(() => expect(reads().filter((u) => u === "/api/exceptions/r1")).toHaveLength(2));
  });

  it("assigns through Change, Nobody first", async () => {
    const user = userEvent.setup();
    stub([{ status: 200, body: OPEN }], { status: 200, body: OPEN });
    render(MANAGE);
    await user.click(await screen.findByRole("button", { name: "Change" }));
    const picker = screen.getByRole("combobox", { name: "Assign to" });
    expect(
      within(picker)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Nobody", "T. Mokoena", "Sandbox Controller"]);
    await user.selectOptions(picker, "u2");
    await waitFor(() => {
      expect(posts()).toEqual([["/api/exceptions/r1/assignee", { userId: "u2" }]]);
    });
  });

  // NFR-USE-010 and WCAG 2.4.3: a move that lands is said in a status line,
  // and focus left on the button the move removed goes to the heading.
  it("says an accepted move and keeps focus off the body when its button goes", async () => {
    const user = userEvent.setup();
    const acked = exceptionRecord({
      exception: { state: "ACKNOWLEDGED" },
      moves: ["action", "close", "assign"],
      assignees: OPEN.assignees,
    });
    stub(
      [
        { status: 200, body: OPEN },
        { status: 200, body: acked },
      ],
      { status: 200, body: acked },
    );
    render(MANAGE);
    await user.click(await screen.findByRole("button", { name: "Acknowledge" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Acknowledged.");
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Acknowledge" })).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
    });
  });

  // WCAG 2.4.3 through the note dialog (review 0 CR-2): the dialog hands
  // focus back to its opener, which the reloaded record then removes.
  it.each([
    {
      button: "Mark actioned",
      confirm: "Mark actioned",
      after: exceptionRecord({
        exception: { state: "ACTIONED" },
        moves: ["close", "assign"],
        assignees: OPEN.assignees,
      }),
    },
    {
      button: "Close",
      confirm: "Close exception",
      after: exceptionRecord({
        exception: { state: "CLOSED", open: false, closedAt: "2026-12-06T11:00:00Z" },
        closedBecause: "BY_HAND",
        closedByName: "T. Mokoena",
        resolutionNote: "replaced",
      }),
    },
  ])(
    "moves focus to the heading after $button through the dialog",
    async ({ button, confirm, after }) => {
      const user = userEvent.setup();
      stub(
        [
          { status: 200, body: OPEN },
          { status: 200, body: after },
        ],
        { status: 200, body: after },
      );
      render(MANAGE);
      await user.click(await screen.findByRole("button", { name: button }));
      const dialog = await screen.findByRole("dialog");
      await user.type(within(dialog).getByRole("textbox", { name: /What was done/ }), "done");
      await user.click(within(dialog).getByRole("button", { name: confirm }));
      await waitFor(() => {
        expect(screen.queryByRole("button", { name: button })).toBeNull();
      });
      await waitFor(() => {
        expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
      });
    },
  );

  // Review Focus 5: an assignee the server does not offer (deactivated)
  // still shows as chosen, so choosing Nobody is a change that clears them.
  it("clears an assignee the picker does not offer", async () => {
    const user = userEvent.setup();
    const held = exceptionRecord({
      exception: { state: "ACKNOWLEDGED", assigneeId: "u9", assigneeName: "Gone User" },
      moves: ["action", "close", "assign"],
      assignees: OPEN.assignees,
    });
    stub([{ status: 200, body: held }], { status: 200, body: held });
    render(MANAGE);
    expect(await screen.findByText(/Assigned to Gone User/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Change" }));
    const picker = screen.getByRole("combobox", { name: "Assign to" });
    expect(picker).toHaveDisplayValue("Gone User");
    await user.selectOptions(picker, "");
    await waitFor(() => {
      expect(posts()).toEqual([["/api/exceptions/r1/assignee", { userId: null }]]);
    });
  });

  it("says how a closed record closed and offers nothing", async () => {
    const closed: Record = exceptionRecord({
      exception: { state: "CLOSED", open: false, closedAt: "2026-12-06T11:00:00Z" },
      closedBecause: "BY_HAND",
      closedByName: "T. Mokoena",
      resolutionNote: "replaced",
    });
    stub([{ status: 200, body: closed }]);
    render(MANAGE);
    expect(
      await screen.findByText("Closed by T. Mokoena on 06 Dec 2026 13:00: replaced"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Acknowledge" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
  });

  it("says there is no such exception on a 404, with the way back", async () => {
    stub([
      { status: 404, body: { code: "not_found", message: "no such exception in this fleet" } },
    ]);
    render(MANAGE);
    expect(
      await screen.findByRole("heading", { name: "No such exception in this fleet." }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to exceptions" })).toHaveAttribute(
      "href",
      "/exceptions",
    );
  });
});

// TYRE-152 (spec D8, Lead's call 3): the photographs at the record's
// position, each named by its position and its inspection's time.
describe("ExceptionRecord's photographs", () => {
  function servePhotos(body: unknown) {
    stubObjectUrls();
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = requestedUrl(input);
        if (url === "/api/exceptions/r1") return Promise.resolve(respond(200, body));
        if (url.startsWith("/api/photos/")) return Promise.resolve(jpegResponse());
        return Promise.resolve(respond(404, { code: "not_found", message: "no" }));
      }),
    );
  }

  it("shows a Photographs card, each captioned by position with its inspection's time", async () => {
    servePhotos({
      ...OPEN,
      photos: [
        {
          id: "ph1",
          capturedAt: "2026-07-23T05:40:00Z",
          sizeBytes: 400_000,
          inspectionId: "i1",
          inspectionAt: "2026-07-23T05:46:30Z",
          positionCode: "3",
        },
        {
          id: "ph2",
          capturedAt: "2026-08-02T06:10:00Z",
          sizeBytes: 380_000,
          inspectionId: "i2",
          inspectionAt: "2026-08-02T06:15:00Z",
          positionCode: "3",
        },
      ],
    });
    render(["ViewFleet"]);

    const card = await screen.findByRole("region", { name: "Photographs" });
    expect(
      await within(card).findAllByRole("button", { name: "Open photo: Position 3" }),
    ).toHaveLength(2);
    expect(card).toHaveTextContent("23 Jul 2026 07:46");
    expect(card).toHaveTextContent("2 Aug 2026 08:15");
  });

  it("shows no card for a record with none, or from an older API", async () => {
    servePhotos(OPEN);
    const { unmount } = render(["ViewFleet"]);
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("region", { name: "Photographs" })).toBeNull();
    unmount();

    servePhotos({ ...OPEN, photos: undefined });
    render(["ViewFleet"]);
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("region", { name: "Photographs" })).toBeNull();
  });
});

// TYRE-448 (spec D2, D6): an asked-for photograph that has not arrived.
describe("ExceptionRecord's owed photograph", () => {
  function serve(body: unknown) {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) =>
        Promise.resolve(
          requestedUrl(input) === "/api/exceptions/r1"
            ? respond(200, body)
            : respond(404, { code: "not_found", message: "no" }),
        ),
      ),
    );
  }

  it("says the photograph has not arrived", async () => {
    serve({ ...OPEN, photos: [], photoOwed: ["5"] });
    render(["ViewFleet"]);
    const card = await screen.findByRole("region", { name: "Photographs" });
    expect(card).toHaveTextContent("Photo asked for, not received");
  });

  it("names the position on a record that spans two", async () => {
    serve({
      ...OPEN,
      exception: { ...OPEN.exception, positionCode: "5", positionCode2: "6" },
      photos: [],
      photoOwed: ["5"],
    });
    render(["ViewFleet"]);
    const card = await screen.findByRole("region", { name: "Photographs" });
    expect(card).toHaveTextContent("Position 5: photo asked for, not received");
  });

  it("shows the damage type in place of a measure", async () => {
    serve({
      ...OPEN,
      exception: {
        ...OPEN.exception,
        ruleCode: "FR-EXC-028",
        detail: { damage_type: "Cut", note: "deep" },
      },
    });
    render(["ViewFleet"]);
    expect(await screen.findByText(/^Damage: Cut\. Note: deep\. Last seen/)).toBeInTheDocument();
    expect(screen.queryByText(/Measure against threshold/)).toBeNull();
  });
});
