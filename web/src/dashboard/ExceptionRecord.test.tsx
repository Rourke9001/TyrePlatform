import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import type { ExceptionRecord as Record } from "../api/exceptions";
import { fakeServer, held, ok, refuse } from "../test/fakeServer";
import { exceptionRecordKey, unitKey } from "../fleet/unit/queryKeys";
import {
  exceptionRecord,
  jpegResponse,
  renderWithActor,
  stubObjectUrls,
  testQueryClient,
} from "../test/fixtures";
import { keptWhole } from "../test/keptWhole";
import { TEST_TENANT, withTitle } from "../test/routeTitle";
import { said } from "../test/said";
import ExceptionRecord from "./ExceptionRecord";

const MANAGE = ["ViewFleet", "ManageExceptions"];
const OPEN = exceptionRecord({
  moves: ["acknowledge", "action", "close", "assign"],
  assignees: [
    { userId: "u1", displayName: "T. Mokoena", role: "CONTROLLER" },
    { userId: "u2", displayName: "Sandbox Controller", role: "CONTROLLER" },
  ],
});

const READ = "GET /api/exceptions/r1";
const ACKNOWLEDGE = "POST /api/exceptions/r1/acknowledge";
const ACTION = "POST /api/exceptions/r1/action";
const CLOSE = "POST /api/exceptions/r1/close";
const ASSIGN = "POST /api/exceptions/r1/assignee";

function render(capabilities: string[]) {
  return renderWithActor(<ExceptionRecord exceptionId="r1" />, { capabilities, withRouter: true });
}

describe("ExceptionRecord", () => {
  it("gives the browser's tab the rule that was broken", async () => {
    fakeServer({ [READ]: ok(OPEN) });
    renderWithActor(withTitle("Exception", <ExceptionRecord exceptionId="r1" />), {
      capabilities: MANAGE,
      withRouter: true,
    });
    await waitFor(() =>
      expect(document.title).toBe(`Tread below removal threshold (FR-EXC-020), ${TEST_TENANT}`),
    );
  });

  it("shows the record with no actions to a reader without ManageExceptions", async () => {
    fakeServer({ [READ]: ok({ ...OPEN, moves: [], assignees: null }) });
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
    fakeServer({ [READ]: ok(OPEN) });
    render(MANAGE);
    expect(await screen.findByRole("button", { name: "Acknowledge" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mark actioned" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Change" })).toBeInTheDocument();
  });

  it("refuses an empty close note in the field and sends the trimmed note", async () => {
    const user = userEvent.setup();
    const closed = exceptionRecord({
      exception: { state: "CLOSED", open: false, closedAt: "2026-12-06T11:00:00Z" },
      closedBecause: "BY_HAND",
      closedByName: "T. Mokoena",
      resolutionNote: "replaced",
    });
    const server = fakeServer({ [READ]: ok(OPEN), [CLOSE]: ok(closed) });
    render(MANAGE);
    await user.click(await screen.findByRole("button", { name: "Close" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Close exception" }));
    expect(within(dialog).getByText("Say what was done.")).toBeInTheDocument();
    expect(within(dialog).getByRole("textbox", { name: "What was done" })).toHaveFocus();
    expect(server.sent(CLOSE)).toEqual([]);
    await user.type(within(dialog).getByRole("textbox", { name: "What was done" }), "  replaced  ");
    expect(within(dialog).queryByText("Say what was done.")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Close exception" }));
    await waitFor(() => {
      expect(server.sent(CLOSE)).toEqual([{ note: "replaced" }]);
    });
  });

  it("reads the trucks again after a close, because a wheel says what was closed by hand", async () => {
    const user = userEvent.setup();
    const server = fakeServer({ [READ]: ok(OPEN), [CLOSE]: ok(OPEN) });
    const client = testQueryClient();
    client.setQueryData(unitKey("u9"), {});
    renderWithActor(<ExceptionRecord exceptionId="r1" />, {
      capabilities: MANAGE,
      withRouter: true,
      client,
    });
    await user.click(await screen.findByRole("button", { name: "Close" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByRole("textbox", { name: "What was done" }), "replaced");
    await user.click(within(dialog).getByRole("button", { name: "Close exception" }));
    await waitFor(() => expect(server.sent(READ)).toHaveLength(2));
    expect(client.getQueryState(unitKey("u9"))?.isInvalidated).toBe(true);
  });

  it("sends null for an empty action note", async () => {
    const user = userEvent.setup();
    const server = fakeServer({ [READ]: ok(OPEN), [ACTION]: ok(OPEN) });
    render(MANAGE);
    await user.click(await screen.findByRole("button", { name: "Mark actioned" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Mark actioned" }));
    await waitFor(() => {
      expect(server.sent(ACTION)).toEqual([{ note: null }]);
    });
  });

  it("shows a TY030 refusal and reads the record again", async () => {
    const user = userEvent.setup();
    const server = fakeServer({
      [READ]: ok(OPEN),
      [ACKNOWLEDGE]: refuse(
        422,
        "TY030",
        "this exception is acknowledged; only a raised exception is acknowledged",
      ),
    });
    render(MANAGE);
    await user.click(await screen.findByRole("button", { name: "Acknowledge" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "this exception is acknowledged; only a raised exception is acknowledged",
    );
    await waitFor(() => expect(server.sent(READ)).toHaveLength(2));
  });

  it("assigns through Change, Nobody first", async () => {
    const user = userEvent.setup();
    const server = fakeServer({ [READ]: ok(OPEN), [ASSIGN]: ok(OPEN) });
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
      expect(server.sent(ASSIGN)).toEqual([{ userId: "u2" }]);
    });
  });

  it("says an accepted move and keeps focus off the body when its button goes", async () => {
    const user = userEvent.setup();
    const acked = exceptionRecord({
      exception: { state: "ACKNOWLEDGED" },
      moves: ["action", "close", "assign"],
      assignees: OPEN.assignees,
    });
    fakeServer({ [READ]: [ok(OPEN), ok(acked)], [ACKNOWLEDGE]: ok(acked) });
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
      fakeServer({ [READ]: [ok(OPEN), ok(after)], [ACTION]: ok(after), [CLOSE]: ok(after) });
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

  it.each([
    {
      names: "the tyre",
      exception: { displayCode: "2102BAC7" },
      thing: "tyre 2102BAC7",
      problem: "HORSE position 7: Tread below removal threshold.",
      whole: ["2102BAC7", "HORSE"],
    },
    {
      names: "the truck with no tyre",
      exception: { displayCode: null },
      thing: "HORSE",
      problem: "HORSE position 7: Tread below removal threshold.",
      whole: ["HORSE", "HORSE"],
    },
    {
      names: "a pair by its positions",
      exception: {
        subjectType: "POSITION_PAIR",
        positionCode: "8",
        positionCode2: "7",
        ruleName: "Dual-mate mismatch",
      },
      thing: "positions 8 and 7 of HORSE",
      problem: "Dual-mate mismatch.",
      whole: ["HORSE"],
    },
    {
      names: "a whole truck",
      exception: {
        subjectType: "VEHICLE",
        positionCode: null,
        displayCode: null,
        ruleName: "Pressure spread across the unit",
      },
      thing: "HORSE",
      problem: "Pressure spread across the unit.",
      whole: ["HORSE"],
    },
  ])(
    "IR-UI-009 names $names in both questions, says what is wrong and that it is final",
    async ({ exception, thing, problem, whole }) => {
      const user = userEvent.setup();
      fakeServer({ [READ]: ok({ ...OPEN, exception: { ...OPEN.exception, ...exception } }) });
      render(MANAGE);

      for (const { opens, title, keep } of [
        {
          opens: "Mark actioned",
          title: `Mark the exception on ${thing} as actioned?`,
          keep: "Go back",
        },
        {
          opens: "Close",
          title: `Close the exception on ${thing}?`,
          keep: "Keep it open",
        },
      ]) {
        await user.click(await screen.findByRole("button", { name: opens }));
        const question = screen.getByRole("dialog", { name: title });
        expect(said(question)).toEqual([problem, "This cannot be undone."]);
        expect(within(question).getByText("This cannot be undone.")).toHaveProperty(
          "tagName",
          "STRONG",
        );
        expect(keptWhole(question)).toEqual(whole);
        await user.click(within(question).getByRole("button", { name: keep }));
      }
    },
  );

  it.each(["Mark actioned", "Close"])(
    "gives focus back to %s where the browser does not focus a pressed button",
    async (name) => {
      fakeServer({ [READ]: ok(OPEN) });
      render(MANAGE);
      const opener = await screen.findByRole("button", { name });
      fireEvent.click(opener);
      expect(screen.getByRole("dialog")).toHaveFocus();
      await userEvent.keyboard("{Escape}");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(opener).toHaveFocus();
    },
  );

  it.each([
    { opens: "Mark actioned", action: "Mark actioned", line: ACTION },
    { opens: "Close", action: "Close exception", line: CLOSE },
  ])(
    "$action takes no more words while it saves, and takes them again after a refusal",
    async ({ opens, action, line }) => {
      const user = userEvent.setup();
      const reply = held();
      const server = fakeServer({ [READ]: ok(OPEN), [line]: reply.answer });
      render(MANAGE);
      await user.click(await screen.findByRole("button", { name: opens }));
      const question = screen.getByRole("dialog");
      const note = within(question).getByRole("textbox", { name: /What was done/ });
      await user.type(note, "replaced");
      await user.click(within(question).getByRole("button", { name: action }));
      await waitFor(() => expect(server.sent(line)).toHaveLength(1));
      await user.type(note, " with T-200");
      expect(note).toHaveValue("replaced");

      reply.settle(refuse(422, "TY030", "try once more"));
      await within(question).findByRole("alert");
      await user.type(note, " with T-200");
      expect(note).toHaveValue("replaced with T-200");
      expect(server.sent(line)).toEqual([{ note: "replaced" }]);
    },
  );

  it("says a refusal in the question, then on the page, and opens without it and without the note", async () => {
    const user = userEvent.setup();
    fakeServer({
      [READ]: ok(OPEN),
      [CLOSE]: refuse(422, "TY030", "this exception is closed"),
    });
    render(MANAGE);
    await user.click(await screen.findByRole("button", { name: "Close" }));
    await user.type(screen.getByRole("textbox", { name: "What was done" }), "replaced");
    await user.click(screen.getByRole("button", { name: "Close exception" }));
    expect(await within(screen.getByRole("dialog")).findByRole("alert")).toHaveTextContent(
      "this exception is closed",
    );
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Keep it open" }));
    expect(screen.getByRole("alert")).toHaveTextContent("this exception is closed");

    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByRole("textbox", { name: "What was done" })).toHaveValue("");
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Keep it open" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the refusal of Mark actioned on the page when the record that is read again has no such button", async () => {
    const user = userEvent.setup();
    const closed = exceptionRecord({ exception: { state: "CLOSED", open: false }, moves: [] });
    const server = fakeServer({
      [READ]: [ok(OPEN), ok(closed)],
      [ACTION]: refuse(422, "TY030", "this exception is closed"),
    });
    render(MANAGE);
    await user.click(await screen.findByRole("button", { name: "Mark actioned" }));
    const question = screen.getByRole("dialog");
    await user.click(within(question).getByRole("button", { name: "Mark actioned" }));
    await waitFor(() => expect(server.sent(READ)).toHaveLength(2));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Acknowledge" })).toBeNull());
    expect(question).toBeInTheDocument();
    await user.click(within(question).getByRole("button", { name: "Go back" }));
    expect(screen.getByRole("alert")).toHaveTextContent("this exception is closed");
  });

  it("lets go of a refusal when the next move is sent", async () => {
    const user = userEvent.setup();
    fakeServer({
      [READ]: ok(OPEN),
      [ACTION]: refuse(422, "TY030", "it was acknowledged by somebody else"),
      [ACKNOWLEDGE]: ok(OPEN),
    });
    render(MANAGE);
    await user.click(await screen.findByRole("button", { name: "Mark actioned" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Mark actioned" }),
    );
    await within(screen.getByRole("dialog")).findByRole("alert");
    await user.click(screen.getByRole("button", { name: "Go back" }));
    expect(screen.getByRole("alert")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Acknowledge" }));
    expect(await screen.findByText("Acknowledged.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("clears an assignee the picker does not offer", async () => {
    const user = userEvent.setup();
    const assigned = exceptionRecord({
      exception: { state: "ACKNOWLEDGED", assigneeId: "u9", assigneeName: "Gone User" },
      moves: ["action", "close", "assign"],
      assignees: OPEN.assignees,
    });
    const server = fakeServer({ [READ]: ok(assigned), [ASSIGN]: ok(assigned) });
    render(MANAGE);
    expect(await screen.findByText(/Assigned to Gone User/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Change" }));
    const picker = screen.getByRole("combobox", { name: "Assign to" });
    expect(picker).toHaveDisplayValue("Gone User");
    await user.selectOptions(picker, "");
    await waitFor(() => {
      expect(server.sent(ASSIGN)).toEqual([{ userId: null }]);
    });
  });

  it("keeps the typed note through a failed refresh, and says it when the question closes", async () => {
    const user = userEvent.setup();
    const client = testQueryClient();
    const server = fakeServer({ [READ]: ok(OPEN) });
    renderWithActor(<ExceptionRecord exceptionId="r1" />, {
      capabilities: MANAGE,
      withRouter: true,
      client,
    });
    await user.click(await screen.findByRole("button", { name: "Close" }));
    const note = screen.getByRole("textbox", { name: "What was done" });
    await user.type(note, "turned on the rim");
    server.now(READ, refuse(500, "internal", "no"));
    void client.invalidateQueries({ queryKey: exceptionRecordKey("default", "r1") });

    await waitFor(() =>
      expect(client.getQueryState(exceptionRecordKey("default", "r1"))?.status).toBe("error"),
    );
    expect(note).toHaveValue("turned on the rim");
    expect(note).toHaveFocus();
    expect(screen.queryByText(/could not check/)).toBeNull();
    await user.keyboard("{Escape}");
    expect(await screen.findByText("We could not check this exception.")).toBeVisible();
    server.now(READ, ok(OPEN));
    await user.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(screen.queryByText(/could not check/)).toBeNull());
  });

  it("says how a closed record closed and offers nothing", async () => {
    const closed: Record = exceptionRecord({
      exception: { state: "CLOSED", open: false, closedAt: "2026-12-06T11:00:00Z" },
      closedBecause: "BY_HAND",
      closedByName: "T. Mokoena",
      resolutionNote: "replaced",
    });
    fakeServer({ [READ]: ok(closed) });
    render(MANAGE);
    expect(
      await screen.findByText("Closed by T. Mokoena on 06 Dec 2026 13:00: replaced"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Acknowledge" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
  });

  it("says that an exception was not found, after one request, with the way back", async () => {
    const server = fakeServer({
      [READ]: refuse(404, "not_found", "no such exception in this fleet"),
    });
    render(MANAGE);
    expect(
      await screen.findByRole("heading", { level: 1, name: "We could not find this exception." }),
    ).toBeInTheDocument();
    expect(server.sent(READ)).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Back to Exceptions" })).toHaveAttribute(
      "href",
      "/exceptions",
    );
  });
});

describe("ExceptionRecord's photographs", () => {
  it("shows a Photographs card, each captioned by position with its inspection's time", async () => {
    stubObjectUrls();
    fakeServer({
      [READ]: ok({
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
      }),
      "GET /api/photos/ph1": jpegResponse,
      "GET /api/photos/ph2": jpegResponse,
    });
    render(["ViewFleet"]);

    const card = await screen.findByRole("region", { name: "Photographs" });
    expect(
      await within(card).findAllByRole("button", { name: "Open photo: Position 3" }),
    ).toHaveLength(2);
    expect(card).toHaveTextContent("23 Jul 2026 07:46");
    expect(card).toHaveTextContent("2 Aug 2026 08:15");
  });

  it("shows no card for a record with none", async () => {
    fakeServer({ [READ]: ok(OPEN) });
    render(["ViewFleet"]);
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("region", { name: "Photographs" })).toBeNull();
  });
});

describe("ExceptionRecord's owed photograph", () => {
  it("says the photograph has not arrived", async () => {
    fakeServer({ [READ]: ok({ ...OPEN, photos: [], photoOwed: ["5"] }) });
    render(["ViewFleet"]);
    const card = await screen.findByRole("region", { name: "Photographs" });
    expect(card).toHaveTextContent("Photo asked for, not received");
  });

  it("names the position on a record that spans two", async () => {
    fakeServer({
      [READ]: ok({
        ...OPEN,
        exception: { ...OPEN.exception, positionCode: "5", positionCode2: "6" },
        photos: [],
        photoOwed: ["5"],
      }),
    });
    render(["ViewFleet"]);
    const card = await screen.findByRole("region", { name: "Photographs" });
    expect(card).toHaveTextContent("Position 5: photo asked for, not received");
  });

  it("shows the damage type in place of a measure", async () => {
    fakeServer({
      [READ]: ok({
        ...OPEN,
        exception: {
          ...OPEN.exception,
          ruleCode: "FR-EXC-028",
          detail: { damage_type: "Cut", note: "deep" },
        },
      }),
    });
    render(["ViewFleet"]);
    expect(await screen.findByText(/^Damage: Cut\. Note: deep\. Last seen/)).toBeInTheDocument();
    expect(screen.queryByText(/Measure against threshold/)).toBeNull();
  });
});
