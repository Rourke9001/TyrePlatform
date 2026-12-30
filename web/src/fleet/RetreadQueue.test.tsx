import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { RetreadQueue } from "./RetreadQueue";
import type { TyreCatalogue } from "../api/catalogue";
import type { RetreadJob } from "../api/retreads";
import {
  type Answer,
  type FakeServer,
  fakeServer,
  held,
  noContent,
  ok,
  refuse,
} from "../test/fakeServer";
import { renderWithActor, testQueryClient } from "../test/fixtures";
import { keptWhole } from "../test/keptWhole";
import { said } from "../test/said";
import { statusLine, statusLines } from "../test/statusLines";
import { readFailed } from "../test/readFailed";

function job(overrides: Partial<RetreadJob> & { id: string }): RetreadJob {
  return {
    tyreId: "t1",
    displayCode: "POS1",
    depotName: "Retread Co",
    sentAt: "2026-08-01",
    daysOut: 5,
    patternId: "rp1",
    patternName: "Recap",
    ...overrides,
  };
}

const CATALOGUE: TyreCatalogue = {
  sizes: [],
  brands: [],
  patterns: [
    { id: "rp1", name: "Recap", brandId: null, appliesTo: "RETREAD", platformCatalogueId: null },
    {
      id: "bp1",
      name: "All Position",
      brandId: null,
      appliesTo: "BOTH",
      platformCatalogueId: null,
    },
    { id: "np1", name: "SP431", brandId: null, appliesTo: "NEW", platformCatalogueId: null },
  ],
};

const READ = "GET /api/retread-jobs?open=true";
const READ_CATALOGUE = "GET /api/tyre-catalogue";
const RETURN = "POST /api/retread-jobs/j1/return";

function serve(jobs: RetreadJob[][], more: Record<string, Answer> = {}): FakeServer {
  return fakeServer({
    [READ]: jobs.map((list) => ok(list)),
    [READ_CATALOGUE]: ok(CATALOGUE),
    [RETURN]: noContent,
    ...more,
  });
}

function renderScreen() {
  return renderWithActor(<RetreadQueue />, { capabilities: ["LogRetread"], withRouter: true });
}

describe("the retread queue", () => {
  it("shows a date-only sent on without shifting the day, and days out as the server gives it", async () => {
    serve([[job({ id: "j1", sentAt: "2026-08-01", daysOut: 12 })]]);
    renderScreen();

    const row = (await screen.findByRole("rowheader", { name: "POS1" })).closest("tr");
    if (!row) throw new Error("row for POS1 not found");
    expect(within(row).getByText("01 Aug 2026")).toBeInTheDocument();
    expect(within(row).getByText("12")).toBeInTheDocument();
  });

  it("names every return input by a visible label, never an aria-label", async () => {
    serve([[job({ id: "j1" })]]);
    const user = userEvent.setup();
    renderScreen();
    await screen.findByRole("rowheader", { name: "POS1" });
    await user.click(screen.getByRole("radio", { name: "Accepted" }));
    await screen.findByLabelText("Pattern for POS1");

    for (const name of [
      "Report reference for POS1",
      "Returned on for POS1",
      "Retread cost for POS1",
      "Post-tread for POS1",
      "Casing value for POS1",
      "Pattern for POS1",
    ]) {
      const control = screen.getByLabelText(name);
      expect(control.hasAttribute("aria-label"), name).toBe(false);
      expect(document.querySelector(`label[for="${control.id}"]`)?.textContent).toBe(name);
    }
  });

  it("hides the money inputs when Rejected is chosen", async () => {
    serve([[job({ id: "j1" })]]);
    const user = userEvent.setup();
    renderScreen();
    await screen.findByRole("rowheader", { name: "POS1" });

    await user.click(screen.getByRole("radio", { name: "Rejected" }));

    expect(screen.queryByLabelText(/retread cost for pos1/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/post-tread for pos1/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/casing value for pos1/i)).not.toBeInTheDocument();
  });

  it("shows a local refusal, not a silent no-op, when required fields are missing", async () => {
    const server = serve([[job({ id: "j1" })]]);
    const user = userEvent.setup();
    const { container } = renderScreen();
    await screen.findByRole("rowheader", { name: "POS1" });

    await user.click(screen.getByRole("radio", { name: "Accepted" }));
    const form = container.querySelector("form");
    if (form === null) throw new Error("expected a form element");
    fireEvent.submit(form);

    expect(await screen.findByRole("alert")).toHaveTextContent(/before a return can be logged/i);
    expect(server.sent(RETURN)).toEqual([]);
  });

  it("posts the accepted body with money as strings", async () => {
    const server = serve([[job({ id: "j1" })], []]);
    const user = userEvent.setup();
    renderScreen();
    await screen.findByRole("rowheader", { name: "POS1" });

    await user.click(screen.getByRole("radio", { name: "Accepted" }));
    await user.type(screen.getByLabelText(/report reference for pos1/i), "RPT-1");
    fireEvent.change(screen.getByLabelText(/returned on for pos1/i), {
      target: { value: "2026-08-20" },
    });
    await user.type(screen.getByLabelText(/retread cost for pos1/i), "2500.05");
    await user.type(screen.getByLabelText(/post-tread for pos1/i), "16");
    await user.type(screen.getByLabelText(/casing value for pos1/i), "800");
    await user.click(screen.getByRole("button", { name: /log return/i }));

    await waitFor(() => expect(server.sent(RETURN)).toHaveLength(1));
    expect(server.sent(RETURN)[0]).toStrictEqual({
      returnedOn: "2026-08-20",
      casingAccepted: true,
      reportReference: "RPT-1",
      retreadCost: "2500.05",
      postTreadMm: "16",
      casingValue: "800",
    });
  });

  it.each([
    { field: "Retread cost for POS1", fault: "Enter the cost as digits with a point" },
    { field: "Post-tread for POS1", fault: "Enter the depth in millimetres" },
    { field: "Casing value for POS1", fault: "Enter the casing value as digits with a point" },
  ])("sends nothing while $field is not a figure, and moves focus to it", async (bad) => {
    const server = serve([[job({ id: "j1" })], []]);
    const user = userEvent.setup();
    renderScreen();
    await screen.findByRole("rowheader", { name: "POS1" });
    await user.click(screen.getByRole("radio", { name: "Accepted" }));
    await screen.findByLabelText("Pattern for POS1");
    await user.type(screen.getByLabelText("Report reference for POS1"), "RPT-1");
    fireEvent.change(screen.getByLabelText("Returned on for POS1"), {
      target: { value: "2026-08-20" },
    });
    await user.type(screen.getByLabelText("Retread cost for POS1"), "2500");
    await user.type(screen.getByLabelText("Post-tread for POS1"), "16");
    await user.type(screen.getByLabelText("Casing value for POS1"), "800");
    const control = screen.getByLabelText(bad.field);
    await user.clear(control);
    await user.type(control, "abc");
    await user.click(screen.getByRole("button", { name: "Log return" }));

    await waitFor(() => expect(control).toHaveFocus());
    expect(control).toHaveAttribute("aria-invalid", "true");
    expect(control).toHaveAccessibleDescription(new RegExp(bad.fault));
    expect(document.querySelectorAll('[aria-invalid="true"]')).toHaveLength(1);
    expect(server.sent(RETURN)).toEqual([]);

    await user.clear(control);
    await user.type(control, "12.5");
    await user.click(screen.getByRole("button", { name: "Log return" }));
    expect(await screen.findByText("The return for POS1 was logged.")).toBeInTheDocument();
    expect(server.sent(RETURN)).toHaveLength(1);
    expect(Object.values(server.sent(RETURN)[0] as object)).toContain("12.5");
  });

  it("omits a money field typed as whitespace rather than sending an empty string", async () => {
    const server = serve([[job({ id: "j1" })], []]);
    const user = userEvent.setup();
    renderScreen();
    await screen.findByRole("rowheader", { name: "POS1" });

    await user.click(screen.getByRole("radio", { name: "Accepted" }));
    await user.type(screen.getByLabelText(/report reference for pos1/i), "RPT-3");
    fireEvent.change(screen.getByLabelText(/returned on for pos1/i), {
      target: { value: "2026-08-20" },
    });
    await user.type(screen.getByLabelText(/retread cost for pos1/i), "   ");
    await user.type(screen.getByLabelText(/post-tread for pos1/i), "16");
    await user.type(screen.getByLabelText(/casing value for pos1/i), "800");
    await user.click(screen.getByRole("button", { name: /log return/i }));

    await waitFor(() => expect(server.sent(RETURN)).toHaveLength(1));
    expect(server.sent(RETURN)[0]).not.toHaveProperty("retreadCost");
    expect(server.sent(RETURN)[0]).toStrictEqual({
      returnedOn: "2026-08-20",
      casingAccepted: true,
      reportReference: "RPT-3",
      postTreadMm: "16",
      casingValue: "800",
    });
  });

  async function askToReject(reference = "RPT-2"): Promise<HTMLElement> {
    const row = within((await screen.findByRole("rowheader", { name: "POS1" })).closest("tr")!);
    await userEvent.click(row.getByRole("radio", { name: "Rejected" }));
    await userEvent.type(row.getByLabelText("Report reference for POS1"), reference);
    fireEvent.change(row.getByLabelText("Returned on for POS1"), {
      target: { value: "2026-08-20" },
    });
    await userEvent.click(row.getByRole("button", { name: "Log return" }));
    return screen.getByRole("dialog", { name: "Scrap POS1?" });
  }

  function answerReject(question: HTMLElement) {
    return userEvent.click(within(question).getByRole("button", { name: "Reject and scrap" }));
  }

  it("IR-UI-009 the first press on Log return for a rejected casing sends nothing and asks about the tyre by its code", async () => {
    const server = serve([[job({ id: "j1" })], []]);
    renderScreen();

    const question = await askToReject("  RPT-2 of batch 4 ");
    expect(keptWhole(question)).toEqual(["POS1", "20 Aug 2026", "RPT-2 of batch 4"]);
    expect(said(question)).toEqual([
      "Came back on 20 Aug 2026, report RPT-2 of batch 4.",
      "It leaves the fleet. Its history stays.",
      "This cannot be undone.",
    ]);
    expect(within(question).getByText("This cannot be undone.")).toHaveProperty(
      "tagName",
      "STRONG",
    );
    expect(server.sent(RETURN)).toEqual([]);

    await answerReject(question);
    expect(await statusLine()).toHaveTextContent(/the return for pos1 was logged/i);
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(screen.queryByRole("rowheader", { name: "POS1" })).not.toBeInTheDocument(),
    );
    expect(server.sent(RETURN)).toEqual([
      { returnedOn: "2026-08-20", casingAccepted: false, reportReference: "RPT-2 of batch 4" },
    ]);
  });

  it("keeps the casing and what was typed on Keep it at the retreader", async () => {
    const server = serve([[job({ id: "j1" })]]);
    renderScreen();
    const question = await askToReject();
    await userEvent.click(
      within(question).getByRole("button", { name: "Keep it at the retreader" }),
    );

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("radio", { name: "Rejected" })).toBeChecked();
    expect(screen.getByLabelText("Report reference for POS1")).toHaveValue("RPT-2");
    expect(screen.getByRole("button", { name: "Log return" })).toHaveFocus();
    expect(server.sent(RETURN)).toEqual([]);
  });

  it("sends one rejection for a double press, and stays open while it saves", async () => {
    const server = serve([[job({ id: "j1" })]], { [RETURN]: held().answer });
    renderScreen();
    const question = await askToReject();
    await userEvent.dblClick(within(question).getByRole("button", { name: "Reject and scrap" }));
    await userEvent.keyboard("{Escape}");
    expect(question).toBeInTheDocument();
    expect(server.sent(RETURN)).toHaveLength(1);
  });

  it("speaks a refused rejection inside the question, and then beside the form", async () => {
    const words = "this casing is not at the retreader";
    serve([[job({ id: "j1" })]], { [RETURN]: refuse(422, "TY014", words) });
    renderScreen();
    const question = await askToReject();
    await answerReject(question);
    expect(await within(question).findByRole("alert")).toHaveTextContent(words);
    expect(screen.getAllByRole("alert")).toHaveLength(1);

    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(words);

    const reference = screen.getByLabelText("Report reference for POS1");
    await userEvent.clear(reference);
    await userEvent.type(reference, " ");
    await userEvent.click(screen.getByRole("button", { name: "Log return" }));
    expect(screen.getByRole("alert")).toHaveTextContent("are all required");
  });

  it("renders TY015's message verbatim when the casing is at its retread cap", async () => {
    serve([[job({ id: "j1" })]], {
      [RETURN]: refuse(
        422,
        "TY015",
        "this casing has been retreaded 4 time(s), at a cap of 4; at its cap it is a purchase, not a retread candidate",
      ),
    });
    const user = userEvent.setup();
    renderScreen();
    await screen.findByRole("rowheader", { name: "POS1" });

    await user.click(screen.getByRole("radio", { name: "Accepted" }));
    await user.type(screen.getByLabelText(/report reference for pos1/i), "RPT-4");
    fireEvent.change(screen.getByLabelText(/returned on for pos1/i), {
      target: { value: "2026-08-20" },
    });
    await user.type(screen.getByLabelText(/retread cost for pos1/i), "2500");
    await user.type(screen.getByLabelText(/post-tread for pos1/i), "16");
    await user.type(screen.getByLabelText(/casing value for pos1/i), "800");
    await user.click(screen.getByRole("button", { name: /log return/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /a purchase, not a retread candidate/i,
    );
  });

  it("clears the confirmation once a return is started on a different job", async () => {
    const other = job({ id: "j2", displayCode: "POS2" });
    serve([[job({ id: "j1" }), other], [other]]);
    const user = userEvent.setup();
    renderScreen();
    await answerReject(await askToReject());
    expect(await statusLine()).toHaveTextContent(/the return for pos1 was logged/i);
    await waitFor(() => expect(screen.queryByRole("rowheader", { name: "POS1" })).toBeNull());

    await user.click(screen.getByRole("radio", { name: "Rejected" }));

    expect(statusLines()).toEqual([]);
  });

  describe("the pattern it came back on", () => {
    async function acceptWithFigures(user: ReturnType<typeof userEvent.setup>, code = "pos1") {
      await user.click(screen.getByRole("radio", { name: "Accepted" }));
      await user.type(
        screen.getByLabelText(new RegExp(`report reference for ${code}`, "i")),
        "RPT-9",
      );
      fireEvent.change(screen.getByLabelText(new RegExp(`returned on for ${code}`, "i")), {
        target: { value: "2026-08-20" },
      });
      await user.type(screen.getByLabelText(new RegExp(`retread cost for ${code}`, "i")), "2500");
      await user.type(screen.getByLabelText(new RegExp(`post-tread for ${code}`, "i")), "16");
      await user.type(screen.getByLabelText(new RegExp(`casing value for ${code}`, "i")), "800");
    }

    function optionNames(select: HTMLElement): (string | null)[] {
      return within(select)
        .getAllByRole("option")
        .map((o) => o.textContent);
    }

    it("offers the active retread patterns, never a new-tyre one, with the casing's own pre-selected and unsent", async () => {
      const server = serve([[job({ id: "j1" })], []]);
      const user = userEvent.setup();
      renderScreen();
      await screen.findByRole("rowheader", { name: "POS1" });

      await acceptWithFigures(user);
      const picker = await screen.findByRole("combobox", { name: "Pattern for POS1" });
      expect(optionNames(picker)).toEqual(["Choose the retread pattern", "All Position", "Recap"]);
      await waitFor(() => expect(picker).toHaveValue("rp1"));
      expect(picker).toBeRequired();
      await user.click(screen.getByRole("button", { name: /log return/i }));

      await waitFor(() => expect(server.sent(RETURN)).toHaveLength(1));
      expect(server.sent(RETURN)[0]).not.toHaveProperty("newPatternId");
    });

    it("starts a casing that went out on a new-tyre pattern on the placeholder and refuses until one is chosen", async () => {
      const server = serve([[job({ id: "j1", patternId: "np1", patternName: "SP431" })], []]);
      const user = userEvent.setup();
      const { container } = renderScreen();
      await screen.findByRole("rowheader", { name: "POS1" });

      await acceptWithFigures(user);
      const picker = await screen.findByRole("combobox", { name: "Pattern for POS1" });
      expect(picker).toHaveValue("");
      expect(
        screen.getByText("Went out on SP431. Choose the pattern it came back on."),
      ).toBeInTheDocument();
      const form = container.querySelector("form");
      if (form === null) throw new Error("expected a form element");
      fireEvent.submit(form);
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Choose the retread pattern the casing came back on.",
      );
      expect(server.sent(RETURN)).toEqual([]);

      await user.selectOptions(picker, "bp1");
      await user.click(screen.getByRole("button", { name: /log return/i }));
      await waitFor(() => expect(server.sent(RETURN)).toHaveLength(1));
      expect(server.sent(RETURN)[0]).toMatchObject({ newPatternId: "bp1" });
    });

    it("sends a pattern chosen in place of the casing's own", async () => {
      const server = serve([[job({ id: "j1" })], []]);
      const user = userEvent.setup();
      renderScreen();
      await screen.findByRole("rowheader", { name: "POS1" });

      await acceptWithFigures(user);
      const picker = await screen.findByRole("combobox", { name: "Pattern for POS1" });
      await waitFor(() => expect(picker).toHaveValue("rp1"));
      await user.selectOptions(picker, "bp1");
      await user.click(screen.getByRole("button", { name: /log return/i }));

      await waitFor(() => expect(server.sent(RETURN)).toHaveLength(1));
      expect(server.sent(RETURN)[0]).toMatchObject({ newPatternId: "bp1" });
    });

    it("says the fleet has no retread pattern and sends nothing for an accepted casing, while a rejection still sends", async () => {
      const patterns = CATALOGUE.patterns.filter((p) => p.appliesTo === "NEW");
      const server = serve([[job({ id: "j1", patternId: "np1", patternName: "SP431" })], []], {
        [READ_CATALOGUE]: ok({ ...CATALOGUE, patterns }),
      });
      const user = userEvent.setup();
      const { container } = renderScreen();
      await screen.findByRole("rowheader", { name: "POS1" });

      await acceptWithFigures(user);
      expect(
        await screen.findByText(
          "This fleet has no retread pattern yet. Ask an administrator to add the retreader's patterns, then log the return.",
        ),
      ).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /log return/i })).toBeDisabled();
      const form = container.querySelector("form");
      if (form === null) throw new Error("expected a form element");
      fireEvent.submit(form);
      expect(server.sent(RETURN)).toEqual([]);

      await user.click(screen.getByRole("radio", { name: "Rejected" }));
      await user.click(screen.getByRole("button", { name: /log return/i }));
      await answerReject(screen.getByRole("dialog", { name: "Scrap POS1?" }));
      await waitFor(() => expect(server.sent(RETURN)).toHaveLength(1));
      expect(server.sent(RETURN)[0]).toMatchObject({ casingAccepted: false });
    });

    it("pre-selects the casing's own pattern when the catalogue answers after the jobs", async () => {
      const reply = held();
      serve([[job({ id: "j1" })]], { [READ_CATALOGUE]: reply.answer });
      const user = userEvent.setup();
      renderScreen();
      await screen.findByRole("rowheader", { name: "POS1" });
      await user.click(screen.getByRole("radio", { name: "Accepted" }));

      reply.settle(ok(CATALOGUE));
      const picker = await screen.findByRole("combobox", { name: "Pattern for POS1" });
      await waitFor(() => expect(picker).toHaveValue("rp1"));
    });

    it("says once, above the table, that the catalogue did not load", async () => {
      serve([[job({ id: "j1" }), job({ id: "j2", displayCode: "POS2" })]], {
        [READ_CATALOGUE]: refuse(500, "internal", "internal error"),
      });
      renderScreen();

      expect(await screen.findByText("We could not load the tyre catalogue.")).toBeInTheDocument();
      expect(await screen.findByRole("rowheader", { name: "POS2" })).toBeInTheDocument();
      expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
    });
  });

  it("links back to the register", async () => {
    serve([[]]);
    renderScreen();

    expect(await screen.findByRole("link", { name: /back to register/i })).toHaveAttribute(
      "href",
      "/fleet/tyres",
    );
  });

  it("asks for the retreads and the catalogue at once", async () => {
    const waiting = held();
    const server = serve([], { [READ]: waiting.answer, [READ_CATALOGUE]: waiting.answer });
    renderScreen();
    await waitFor(() => expect(server.sent(READ_CATALOGUE)).toHaveLength(1));
    expect(server.sent(READ)).toHaveLength(1);
  });

  it("keeps the question and the typed return through a refresh that fails", async () => {
    const server = serve([[job({ id: "j1" })]]);
    const client = testQueryClient();
    const user = userEvent.setup();
    renderWithActor(<RetreadQueue />, { capabilities: ["LogRetread"], withRouter: true, client });
    await screen.findByRole("rowheader", { name: "POS1" });
    await user.click(screen.getByRole("radio", { name: "Rejected" }));
    await user.type(screen.getByLabelText("Report reference for POS1"), "RR-7");
    fireEvent.change(screen.getByLabelText("Returned on for POS1"), {
      target: { value: "2026-08-10" },
    });
    await user.click(screen.getByRole("button", { name: "Log return" }));
    const question = screen.getByRole("dialog", { name: "Scrap POS1?" });

    for (const line of [READ, READ_CATALOGUE]) server.now(line, refuse(500, "internal", "down"));
    await act(() => client.refetchQueries());
    const line = "We could not check the tyre catalogue and the retreads.";
    await readFailed(client);
    expect(screen.queryByText(line)).toBeNull();
    await user.click(within(question).getByRole("button", { name: "Keep it at the retreader" }));
    expect(await screen.findByText(line)).toBeInTheDocument();
    expect(screen.getByLabelText("Report reference for POS1")).toHaveValue("RR-7");
    expect(screen.getByRole("radio", { name: "Rejected" })).toBeChecked();
  });

  it("shows a note card when no casings are out for retread", async () => {
    serve([[]]);
    renderScreen();

    expect(await screen.findByText(/no casings are out for retread/i)).toBeInTheDocument();
  });
});
