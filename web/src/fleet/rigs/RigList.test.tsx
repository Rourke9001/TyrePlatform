import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { RigList } from "./RigList";
import type { Rig } from "../../api/combinations";
import { fakeServer, held, ok, refuse } from "../../test/fakeServer";
import {
  LATE_EVENING_UTC_NEXT_DAY_IN_JOHANNESBURG,
  renderWithActor,
  testQueryClient,
} from "../../test/fixtures";
import { keptWhole } from "../../test/keptWhole";
import { said } from "../../test/said";
import { statusLine } from "../../test/statusLines";
import { readFailed } from "../../test/readFailed";

const READ = "GET /api/combinations";
const END = "POST /api/combinations/r1/end";

function rig(overrides: Partial<Rig> & { id: string }): Rig {
  return {
    motiveVehicleId: "u1",
    motiveFleetNumber: "HORSE-1",
    effectiveFrom: "2026-08-01T06:00:00Z",
    effectiveTo: null,
    members: [
      { vehicleId: "u1", fleetNumber: "HORSE-1", sequence: 1, descriptor: null, unitKind: "HORSE" },
      {
        vehicleId: "u2",
        fleetNumber: "LINK-A",
        sequence: 2,
        descriptor: "front",
        unitKind: "TRAILER",
      },
      {
        vehicleId: "u3",
        fleetNumber: "LINK-B",
        sequence: 3,
        descriptor: null,
        unitKind: "TRAILER",
      },
    ],
    ...overrides,
  };
}

function renderList(capabilities: string[] = ["ViewFleet"]) {
  return renderWithActor(<RigList />, { capabilities, withRouter: true });
}

describe("the rigs list", () => {
  it("links the motive to its unit and reads the composition in walk order", async () => {
    fakeServer({ [READ]: ok([rig({ id: "r1" })]) });
    renderList();

    const link = await screen.findByRole("link", { name: "HORSE-1" });
    expect(link).toHaveAttribute("href", "/fleet/units/u1");

    const row = link.closest("tr");
    if (!row) throw new Error("row not found");
    expect(row).toHaveTextContent("HORSE-1 › LINK-A (front) › LINK-B");
  });

  it("shows Since as the tenant's day, not the UTC day", async () => {
    const { instant, tenantDay } = LATE_EVENING_UTC_NEXT_DAY_IN_JOHANNESBURG;
    fakeServer({ [READ]: ok([rig({ id: "r1", effectiveFrom: instant })]) });
    renderList();

    const row = (await screen.findByRole("link", { name: "HORSE-1" })).closest("tr");
    if (!row) throw new Error("row not found");
    expect(within(row).getByText(tenantDay)).toBeInTheDocument();
  });

  it("lists an ended rig under Ended rigs, with Since and Until", async () => {
    fakeServer({
      [READ]: ok([
        rig({
          id: "r1",
          motiveFleetNumber: "HORSE-2",
          effectiveFrom: "2026-07-01T06:00:00Z",
          effectiveTo: "2026-07-20T06:00:00Z",
        }),
      ]),
    });
    renderList();

    expect(await screen.findByRole("heading", { name: "Ended rigs" })).toBeInTheDocument();
    const link = await screen.findByRole("link", { name: "HORSE-2" });
    const row = link.closest("tr");
    if (!row) throw new Error("row not found");
    expect(within(row).getByText("01 Jul 2026")).toBeInTheDocument();
    expect(within(row).getByText("20 Jul 2026")).toBeInTheDocument();
  });

  it("hides End rig for ViewFleet alone", async () => {
    fakeServer({ [READ]: ok([rig({ id: "r1" })]) });
    renderList(["ViewFleet"]);
    await screen.findByRole("link", { name: "HORSE-1" });
    expect(screen.queryByRole("button", { name: "End rig" })).not.toBeInTheDocument();
  });

  const ENDED = rig({ id: "r1", effectiveTo: "2026-09-03T06:00:00Z" });

  async function askToEnd(): Promise<HTMLElement> {
    await userEvent.click(await screen.findByRole("button", { name: "End rig" }));
    return screen.getByRole("dialog", { name: "End the rig of HORSE-1?" });
  }

  function answerEnd(question: HTMLElement) {
    return userEvent.click(within(question).getByRole("button", { name: "End rig" }));
  }

  it("IR-UI-009 the first press on End rig sends nothing and asks about the truck by number", async () => {
    const server = fakeServer({ [READ]: [ok([rig({ id: "r1" })]), ok([ENDED])], [END]: ok(ENDED) });
    renderList(["ViewFleet", "ManageAssignments"]);

    const question = await askToEnd();
    expect(server.sent(END)).toEqual([]);

    await answerEnd(question);
    expect(await statusLine()).toHaveTextContent("Rig ended for HORSE-1.");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(server.sent(END)).toEqual([{}]);
    expect(await screen.findByText(/03 Sept 2026/)).toBeInTheDocument();
    expect(
      await screen.findByText(/a unit not in a rig is inspected on its own\./i),
    ).toBeInTheDocument();
  });

  it.each([
    [
      "two trailers, in walk order",
      [0, 2, 1],
      [
        "LINK-A and LINK-B are uncoupled.",
        "If HORSE-1 is on a trip, it goes on without them.",
        "This cannot be undone.",
      ],
      ["LINK-A", "LINK-B", "HORSE-1"],
      "Keep them coupled",
    ],
    [
      "one trailer",
      [0, 1],
      [
        "LINK-A is uncoupled.",
        "If HORSE-1 is on a trip, it goes on without LINK-A.",
        "This cannot be undone.",
      ],
      ["LINK-A", "HORSE-1", "LINK-A"],
      "Keep it coupled",
    ],
  ])("the question says what happens to %s", async (_, order, lines, whole, keep) => {
    const members = order.map((i) => rig({ id: "r1" }).members[i]);
    const server = fakeServer({ [READ]: ok([rig({ id: "r1", members })]), [END]: ok(ENDED) });
    renderList(["ViewFleet", "ManageAssignments"]);

    const question = await askToEnd();
    expect(said(question)).toEqual(lines);
    expect(within(question).getByText("This cannot be undone.")).toHaveProperty(
      "tagName",
      "STRONG",
    );
    expect(keptWhole(question)).toEqual(["HORSE-1", ...whole]);
    await userEvent.click(within(question).getByRole("button", { name: keep }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "End rig" })).toHaveFocus();
    expect(server.sent(END)).toEqual([]);
  });

  it("asks about the rig of the row that was pressed, and ends that one", async () => {
    const other = rig({ id: "r2", motiveVehicleId: "u9", motiveFleetNumber: "HORSE-9" });
    const server = fakeServer({
      [READ]: ok([rig({ id: "r1" }), other]),
      "POST /api/combinations/r2/end": ok({ ...other, effectiveTo: "2026-09-03T06:00:00Z" }),
    });
    renderList(["ViewFleet", "ManageAssignments"]);
    const row = (await screen.findByRole("link", { name: "HORSE-9" })).closest("tr");
    if (!row) throw new Error("row not found");
    await userEvent.click(within(row).getByRole("button", { name: "End rig" }));

    await answerEnd(screen.getByRole("dialog", { name: "End the rig of HORSE-9?" }));
    await waitFor(() => expect(server.sent("POST /api/combinations/r2/end")).toEqual([{}]));
  });

  it("stays open and locked while the rig ends", async () => {
    const server = fakeServer({ [READ]: ok([rig({ id: "r1" })]), [END]: held().answer });
    renderList(["ViewFleet", "ManageAssignments"]);
    const question = await askToEnd();
    await userEvent.dblClick(within(question).getByRole("button", { name: "End rig" }));
    await userEvent.keyboard("{Escape}");
    expect(question).toBeInTheDocument();
    expect(server.sent(END)).toEqual([{}]);
  });

  it("speaks a TY017 refusal inside the question, and then in the row of that rig until it is asked again", async () => {
    const words = "this rig ended on 2026-07-20 14:30";
    const other = rig({ id: "r2", motiveVehicleId: "u9", motiveFleetNumber: "HORSE-9" });
    fakeServer({ [READ]: ok([other, rig({ id: "r1" })]), [END]: refuse(422, "TY017", words) });
    renderList(["ViewFleet", "ManageAssignments"]);
    const row = (await screen.findByRole("link", { name: "HORSE-1" })).closest("tr")!;
    const askToEnd = async () => {
      await userEvent.click(within(row).getByRole("button", { name: "End rig" }));
      return screen.getByRole("dialog", { name: "End the rig of HORSE-1?" });
    };

    const question = await askToEnd();
    await answerEnd(question);
    expect(await within(question).findByRole("alert")).toHaveTextContent(words);
    expect(screen.getAllByRole("alert")).toHaveLength(1);

    const keep = () => screen.getByRole("button", { name: "Keep them coupled" });
    await userEvent.click(keep());
    expect(within(row).getByRole("alert")).toHaveTextContent(words);
    expect(screen.getAllByRole("alert")).toHaveLength(1);

    await askToEnd();
    expect(screen.queryByRole("alert")).toBeNull();
    await userEvent.click(keep());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the empty states when there are no rigs", async () => {
    fakeServer({ [READ]: ok([]) });
    renderList();

    expect(
      await screen.findByText(/a unit not in a rig is inspected on its own\./i),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "No open rigs" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "No ended rigs yet" })).toBeInTheDocument();
  });

  it("says that the rigs did not load, and shows them on Try again", async () => {
    fakeServer({ [READ]: [refuse(500, "internal", "down"), ok([rig({ id: "r1" })])] });
    renderList();
    expect(await screen.findByRole("alert")).toHaveTextContent("We could not load the rigs.");
    expect(screen.queryByRole("heading", { name: "Open rigs" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("link", { name: "HORSE-1" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the question open through a refresh that fails, and says so when it has closed", async () => {
    const server = fakeServer({ [READ]: ok([rig({ id: "r1" })]), [END]: ok(ENDED) });
    const client = testQueryClient();
    renderWithActor(<RigList />, {
      capabilities: ["ViewFleet", "ManageAssignments"],
      withRouter: true,
      client,
    });
    const question = await askToEnd();
    server.now(READ, refuse(500, "internal", "down"));
    await act(() => client.refetchQueries());
    await readFailed(client);
    expect(screen.queryByText("We could not check the rigs.")).toBeNull();
    await userEvent.click(within(question).getByRole("button", { name: "Keep them coupled" }));
    expect(await screen.findByText("We could not check the rigs.")).toBeInTheDocument();
    server.now(READ, ok([ENDED]));
    await answerEnd(await askToEnd());
    expect(await statusLine()).toHaveTextContent("Rig ended for HORSE-1.");
    expect(server.sent(END)).toEqual([{}]);
  });
});
