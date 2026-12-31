import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import { AddDriver } from "./AddDriver";
import { renderWithActor, requestedUrl, respond, sentBody } from "../test/fixtures";
import { withoutSignal } from "../test/withoutSignal";

function renderScreen(capabilities: string[] = ["ManageUsers", "ManageAssignments"]) {
  return renderWithActor(<AddDriver />, { capabilities });
}

const CREATED = {
  id: "u1",
  email: "new@example.invalid",
  displayName: "New Driver",
  role: "DRIVER",
  staffNumber: null,
  active: true,
};

const ADDED =
  "New Driver is added. They cannot sign in yet. We link their sign-in by hand first, and tell you when it is done.";

const STOPPED = {
  code: "email_inactive",
  message: "This address belongs to somebody whose access was stopped.",
};

const NAME_TOO_LONG = { code: "invalid_submission", message: "displayName is too long" };

const NUMBER_TAKEN = {
  code: "staff_number_taken",
  message: "another active user already has that staff number; give this one a different number",
};

function heldAnswer(): (value: Response) => void {
  let answer!: (value: Response) => void;
  vi.mocked(fetch).mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      answer = resolve;
    }),
  );
  return answer;
}

async function fillAndSubmit() {
  await userEvent.type(screen.getByLabelText(/email/i), "new@example.invalid");
  await userEvent.type(screen.getByLabelText(/name/i), "New Driver");
  await userEvent.click(screen.getByRole("button", { name: /add user/i }));
}

describe("adding a driver", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("creates the user and stops there, with no assign step", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(201, CREATED));

    renderScreen();
    await fillAndSubmit();

    expect(await screen.findByText(ADDED)).toHaveRole("status");
    expect(screen.queryByRole("heading", { name: "Assign to a unit" })).toBeNull();
    expect(screen.queryByLabelText(/^unit$/i)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    const urls = vi.mocked(fetch).mock.calls.map((c) => requestedUrl(c[0]));
    expect(urls.some((u) => u.endsWith("/drivers"))).toBe(false);
  });

  it("says so at once without signal, and adds nobody when the signal returns", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("Failed to fetch"));

    renderScreen();
    await withoutSignal(async () => {
      await fillAndSubmit();
      expect(await screen.findByRole("alert")).toHaveTextContent(/could not add a user/i);
    });

    await userEvent.type(screen.getByLabelText(/staff number/i), "7");
    expect(screen.getByRole("button", { name: /add user/i })).toBeEnabled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("names an active collision as an address already in use", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(409, {
        code: "email_taken",
        message: "Somebody uses this address already.",
      }),
    );

    renderScreen();
    await fillAndSubmit();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Somebody uses this address already.");
  });

  it("shows the server's message for a staff-number collision, not the generic fallback", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(409, NUMBER_TAKEN));

    renderScreen();
    await fillAndSubmit();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/already has that staff number/i);
    expect(alert).not.toHaveTextContent(/could not add a user/i);
  });

  it("names the add-user action on a create refused as forbidden", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(403, { code: "forbidden", message: "no" }));

    renderScreen();
    await fillAndSubmit();

    expect(await screen.findByRole("alert")).toHaveTextContent(/permission to add a user/i);
  });

  it("holds a create refused as forbidden to the role, not to the address", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(403, { code: "forbidden", message: "no" }));

    renderScreen();
    await userEvent.selectOptions(screen.getByLabelText("Role"), "CONTROLLER");
    await fillAndSubmit();
    const refusal = "You do not have permission to add a user.";
    expect(await screen.findByRole("alert")).toHaveTextContent(refusal);

    await userEvent.type(screen.getByLabelText("Email address"), ".za");
    expect(screen.getByRole("alert")).toHaveTextContent(refusal);

    await userEvent.selectOptions(screen.getByLabelText("Role"), "DRIVER");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("falls back to a generic message for a create refusal with an unrecognised code", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(500, { code: "boom", message: "unrecognised" }));

    renderScreen();
    await fillAndSubmit();

    const alert = await screen.findByRole("alert");
    expect(alert).not.toHaveTextContent(/unrecognised/i);
    expect(alert).toHaveTextContent(/add a user/i);
  });

  it("takes the last success away when the next person is refused", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(201, CREATED))
      .mockResolvedValueOnce(respond(409, STOPPED));

    renderScreen();
    await fillAndSubmit();
    await screen.findByText(ADDED);
    await fillAndSubmit();

    expect(await screen.findByRole("alert")).toHaveTextContent(STOPPED.message);
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("keeps one line for every success, on the page before its words, so that each is read out", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(201, CREATED))
      .mockResolvedValueOnce(respond(409, STOPPED))
      .mockResolvedValueOnce(respond(200, CREATED));

    renderScreen();
    const line = screen.getByRole("status");
    expect(line).toBeEmptyDOMElement();

    await fillAndSubmit();
    expect(await screen.findByText(ADDED)).toBe(line);

    await fillAndSubmit();
    await userEvent.click(await screen.findByRole("button", { name: /^Bring / }));
    expect(await screen.findByText("New Driver was brought back.")).toBe(line);
  });

  it("says that somebody who was added cannot sign in yet, and nothing of the kind about somebody who was brought back", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(201, { ...CREATED, displayName: "Sipho Dube" }))
      .mockResolvedValueOnce(respond(409, STOPPED))
      .mockResolvedValueOnce(respond(200, { ...CREATED, displayName: "Lerato Dube" }));

    renderScreen();
    await fillAndSubmit();
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        /^Sipho Dube is added\. They cannot sign in yet\. We link their sign-in by hand first, and tell you when it is done\.$/,
      ),
    );

    await fillAndSubmit();
    await userEvent.click(await screen.findByRole("button", { name: /^Bring / }));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(/^Lerato Dube was brought back\.$/),
    );
  });

  it("clears the create form once a user has been added", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(201, CREATED));

    renderScreen();
    await fillAndSubmit();

    await screen.findByText(ADDED);
    expect(screen.getByLabelText(/email/i)).toHaveValue("");
    expect(screen.getByLabelText(/name/i)).toHaveValue("");
  });

  it("starts the next person as a driver, whatever the last one became", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(409, STOPPED))
      .mockResolvedValueOnce(respond(200, CREATED))
      .mockResolvedValueOnce(respond(201, CREATED));

    renderScreen();
    await userEvent.selectOptions(screen.getByLabelText("Role"), "ORG_ADMIN");
    await fillAndSubmit();
    await userEvent.click(await screen.findByRole("button", { name: /^Bring / }));
    await screen.findByText("New Driver was brought back.");
    await fillAndSubmit();
    await screen.findByText(ADDED);

    expect(sentBody(1)).toHaveProperty("role", "ORG_ADMIN");
    expect(sentBody(2)).toHaveProperty("role", "DRIVER");
  });

  it("offers only DRIVER to an actor holding InviteDriver alone", () => {
    renderScreen(["ManageAssignments", "InviteDriver"]);

    const roles = screen.getAllByRole("option", { name: /driver|controller|admin|technician/i });
    expect(roles).toHaveLength(1);
    expect(screen.getByRole("option", { name: "Driver" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Organisation admin" })).not.toBeInTheDocument();
  });

  it("offers every tenant role to an actor holding ManageUsers", () => {
    renderScreen(["ManageUsers", "ManageAssignments"]);

    expect(screen.getByRole("option", { name: "Organisation admin" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Driver" })).toBeInTheDocument();
  });

  it("says what bringing somebody back replaces, and sends what it says", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(409, STOPPED))
      .mockResolvedValueOnce(respond(200, CREATED));

    renderScreen();
    await userEvent.selectOptions(screen.getByLabelText("Role"), "TECHNICIAN");
    await fillAndSubmit();

    const back = await screen.findByRole("button", { name: "Bring new@example.invalid back" });
    expect(screen.getByRole("alert")).toHaveTextContent(STOPPED.message);
    expect(back).toHaveAccessibleDescription(
      "Their name and role become New Driver, Technician. Their staff number stays the same.",
    );

    await userEvent.type(screen.getByLabelText("Name"), " Senior");
    expect(back).toHaveAccessibleDescription(
      /^Their name and role become New Driver Senior, Technician\./,
    );
    await userEvent.click(back);

    await screen.findByText("New Driver was brought back.");
    expect(sentBody(1)).toEqual({
      email: "new@example.invalid",
      displayName: "New Driver Senior",
      role: "TECHNICIAN",
      reactivate: true,
    });
  });

  it("offers to bring back only the address that was refused", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(409, STOPPED));

    renderScreen();
    await fillAndSubmit();
    await screen.findByRole("button", { name: "Bring new@example.invalid back" });

    await userEvent.type(screen.getByLabelText("Email address"), ".za");

    expect(screen.queryByRole("button", { name: /^Bring / })).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("takes a failed bring-back away with the address it was about", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(409, STOPPED))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));

    renderScreen();
    await fillAndSubmit();
    await userEvent.click(await screen.findByRole("button", { name: /^Bring / }));
    await screen.findByText(/^Could not bring them back\./);

    await userEvent.type(screen.getByLabelText("Email address"), ".za");

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Bring / })).not.toBeInTheDocument();
  });

  it.each([
    ["reactivate_forbidden", 403, "Ask an organisation admin to bring them back."],
    ["email_taken", 409, "Somebody uses this address already."],
  ])("takes the refusal %s away when another address is typed", async (code, status, message) => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(status, { code, message }));

    renderScreen(["ManageAssignments", "InviteDriver"]);
    await fillAndSubmit();
    expect(await screen.findByRole("alert")).toHaveTextContent(message);

    await userEvent.type(screen.getByLabelText("Email address"), ".za");

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("still says who was added while the next address is typed", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(201, CREATED));

    renderScreen();
    await fillAndSubmit();
    const line = await screen.findByText(ADDED);

    await userEvent.type(screen.getByLabelText("Email address"), "next@example.invalid");

    expect(line).toHaveTextContent(ADDED);
  });

  it("takes no other address while one is on its way, so the refusal is about the one on the page", async () => {
    const answer = heldAnswer();

    renderScreen();
    await fillAndSubmit();
    await userEvent.type(screen.getByLabelText("Email address"), ".za");
    answer(respond(409, STOPPED));

    expect(await screen.findByRole("alert")).toHaveTextContent(STOPPED.message);
    expect(screen.getByLabelText("Email address")).toHaveValue("new@example.invalid");
    expect(
      screen.getByRole("button", { name: "Bring new@example.invalid back" }),
    ).toBeInTheDocument();
  });

  it("takes nothing about the next person during a save, because its success empties the form", async () => {
    const answer = heldAnswer();

    renderScreen();
    await fillAndSubmit();
    await userEvent.type(screen.getByLabelText("Email address"), ".za");
    await userEvent.type(screen.getByLabelText("Name"), " Senior");
    await userEvent.type(screen.getByLabelText("Staff number"), "7");
    await userEvent.selectOptions(screen.getByLabelText("Role"), "CONTROLLER");

    expect(screen.getByLabelText("Email address")).toHaveValue("new@example.invalid");
    expect(screen.getByLabelText("Name")).toHaveValue("New Driver");
    expect(screen.getByLabelText("Staff number")).toHaveValue("");
    expect(screen.getByLabelText("Role")).toHaveValue("DRIVER");

    answer(respond(201, CREATED));
    await screen.findByText(ADDED);
    await userEvent.type(screen.getByLabelText("Name"), "Next Driver");
    expect(screen.getByLabelText("Name")).toHaveValue("Next Driver");
  });

  it("gives the refusal and the offer back when a slip in the address is put right", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(409, STOPPED));

    renderScreen();
    await fillAndSubmit();
    await screen.findByRole("button", { name: /^Bring / });
    await userEvent.type(screen.getByLabelText("Email address"), "x");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Email address"), "{Backspace}");

    expect(screen.getByRole("alert")).toHaveTextContent(STOPPED.message);
    expect(
      screen.getByRole("button", { name: "Bring new@example.invalid back" }),
    ).toBeInTheDocument();
  });

  it("brings the offer into view when the answer comes, and moves nothing for somebody who types", async () => {
    const shown = vi.spyOn(Element.prototype, "scrollIntoView");
    vi.mocked(fetch).mockResolvedValueOnce(respond(409, STOPPED));

    renderScreen();
    await fillAndSubmit();
    const back = await screen.findByRole("button", { name: /^Bring / });
    expect(shown.mock.contexts).toEqual([back.parentElement]);
    expect(shown).toHaveBeenCalledWith({ block: "nearest" });

    await userEvent.type(screen.getByLabelText("Email address"), "x{Backspace}");
    expect(screen.getByRole("button", { name: /^Bring / })).toBeInTheDocument();
    expect(shown).toHaveBeenCalledTimes(1);

    vi.mocked(fetch).mockResolvedValueOnce(respond(409, STOPPED));
    await userEvent.click(screen.getByRole("button", { name: "Add user" }));
    await waitFor(() => expect(shown).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("button", { name: /^Bring / })).toBeInTheDocument();
    shown.mockRestore();
  });

  it("goes on showing that somebody is being brought back when another address is typed", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(409, STOPPED));

    renderScreen();
    await fillAndSubmit();
    const back = await screen.findByRole("button", { name: /^Bring / });
    heldAnswer();
    await userEvent.click(back);
    await userEvent.type(screen.getByLabelText("Email address"), ".za");

    expect(screen.getByRole("button", { name: "Bring new@example.invalid back" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
  });

  it("leaves the button to try again with after a slip typed during a press that is lost", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(409, STOPPED));

    renderScreen();
    await fillAndSubmit();
    const back = await screen.findByRole("button", { name: /^Bring / });
    const answer = heldAnswer();
    await userEvent.click(back);
    await userEvent.type(screen.getByLabelText("Email address"), "x{Backspace}");
    answer(respond(500, { code: "boom", message: "unrecognised" }));

    await screen.findByText(/^Could not bring them back\./);
    expect(screen.getByRole("button", { name: "Bring new@example.invalid back" })).toBeEnabled();
  });

  it("promises no staff number that was refused, and asks for another only while that one is typed", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(409, STOPPED))
      .mockResolvedValueOnce(respond(409, NUMBER_TAKEN));

    renderScreen();
    await userEvent.type(screen.getByLabelText("Staff number"), "SBX-0001");
    await fillAndSubmit();
    const back = await screen.findByRole("button", { name: /^Bring / });
    await userEvent.click(back);
    await screen.findByText(NUMBER_TAKEN.message);
    expect(screen.queryByText(/become/)).not.toBeInTheDocument();

    await userEvent.type(screen.getByLabelText("Staff number"), " ");
    expect(screen.getByRole("alert")).toHaveTextContent(NUMBER_TAKEN.message);
    expect(screen.queryByText(/become/)).not.toBeInTheDocument();

    await userEvent.type(screen.getByLabelText("Staff number"), "{Backspace}2");
    expect(screen.getByRole("alert")).toHaveTextContent(STOPPED.message);
    expect(back).toHaveAccessibleDescription(/Their staff number becomes SBX-00012\.$/);

    await userEvent.type(screen.getByLabelText("Staff number"), "{Backspace}");
    expect(screen.getByRole("alert")).toHaveTextContent(NUMBER_TAKEN.message);
    expect(screen.queryByText(/become/)).not.toBeInTheDocument();
  });

  it("asks for another staff number until another one is typed", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(409, NUMBER_TAKEN));

    renderScreen();
    await userEvent.type(screen.getByLabelText("Staff number"), "SBX-0001");
    await fillAndSubmit();
    expect(await screen.findByRole("alert")).toHaveTextContent(NUMBER_TAKEN.message);

    await userEvent.type(screen.getByLabelText("Staff number"), "2");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await userEvent.type(screen.getByLabelText("Staff number"), "{Backspace}");
    await userEvent.type(screen.getByLabelText("Email address"), ".za");
    expect(screen.getByRole("alert")).toHaveTextContent(NUMBER_TAKEN.message);
  });

  it("asks for another number than the one that somebody kept only beside their address, and until one is typed", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(409, STOPPED))
      .mockResolvedValueOnce(respond(409, NUMBER_TAKEN));

    renderScreen();
    await fillAndSubmit();
    const back = await screen.findByRole("button", { name: /^Bring / });
    await userEvent.click(back);
    await screen.findByText(NUMBER_TAKEN.message);

    await userEvent.type(screen.getByLabelText("Email address"), ".za");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await userEvent.type(screen.getByLabelText("Email address"), "{Backspace>3/}");
    expect(screen.getByRole("alert")).toHaveTextContent(NUMBER_TAKEN.message);

    await userEvent.type(screen.getByLabelText("Staff number"), "8");
    expect(screen.getByRole("alert")).toHaveTextContent(STOPPED.message);
    expect(
      screen.getByRole("button", { name: "Bring new@example.invalid back" }),
    ).toHaveAccessibleDescription(/Their staff number becomes 8\.$/);
  });

  it("takes a refusal about the name away when the name is put right", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(422, NAME_TOO_LONG));

    renderScreen();
    await fillAndSubmit();
    expect(await screen.findByRole("alert")).toHaveTextContent(NAME_TOO_LONG.message);

    await userEvent.type(screen.getByLabelText("Name"), "{Backspace}");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("offers them again when the name that a bring-back was refused for is put right", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(409, STOPPED))
      .mockResolvedValueOnce(respond(422, NAME_TOO_LONG));

    renderScreen();
    await fillAndSubmit();
    await userEvent.click(await screen.findByRole("button", { name: /^Bring / }));
    await screen.findByText(NAME_TOO_LONG.message);

    await userEvent.type(screen.getByLabelText("Name"), "{Backspace}");
    expect(screen.getByRole("alert")).toHaveTextContent(STOPPED.message);
    expect(screen.getByRole("button", { name: "Bring new@example.invalid back" })).toBeEnabled();
  });

  it("never ends two presses at once without a word", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(201, CREATED))
      .mockResolvedValueOnce(respond(409, { code: "email_taken", message: "Somebody uses this." }));

    renderScreen();
    await userEvent.type(screen.getByLabelText("Email address"), "new@example.invalid");
    await userEvent.type(screen.getByLabelText("Name"), "New Driver");
    const add = screen.getByRole("button", { name: "Add user" });
    fireEvent.click(add);
    fireEvent.click(add);

    await waitFor(() => {
      const lines = [screen.getByRole("status"), ...screen.queryAllByRole("alert")];
      expect(lines.map((line) => line.textContent).join("")).not.toBe("");
    });
  });

  it("brings nobody back without a name", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(409, STOPPED));

    renderScreen();
    await fillAndSubmit();
    const back = await screen.findByRole("button", { name: "Bring new@example.invalid back" });
    await userEvent.clear(screen.getByLabelText("Name"));
    await userEvent.click(back);

    expect(back).toBeEnabled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each(["", "  "])("says nothing of who they become while the name is '%s'", async (name) => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(409, STOPPED));

    renderScreen();
    await fillAndSubmit();
    const back = await screen.findByRole("button", { name: "Bring new@example.invalid back" });
    await userEvent.clear(screen.getByLabelText("Name"));
    if (name !== "") await userEvent.type(screen.getByLabelText("Name"), name);

    expect(screen.queryByText(/become/)).not.toBeInTheDocument();
    expect(back).not.toHaveAccessibleDescription();
  });

  it("says that a typed staff number replaces the one they had", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(409, STOPPED));

    renderScreen();
    await userEvent.type(screen.getByLabelText("Staff number"), "SBX-0007");
    await fillAndSubmit();

    expect(
      await screen.findByRole("button", { name: "Bring new@example.invalid back" }),
    ).toHaveAccessibleDescription(/Their staff number becomes SBX-0007\.$/);
  });

  it("sends no staff number when only spaces were typed, which would wipe the one they had", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(409, STOPPED));

    renderScreen();
    await userEvent.type(screen.getByLabelText("Staff number"), "  ");
    await fillAndSubmit();

    expect(
      await screen.findByRole("button", { name: "Bring new@example.invalid back" }),
    ).toHaveAccessibleDescription(/Their staff number stays the same\.$/);
    expect(sentBody(0)).not.toHaveProperty("staffNumber");
  });

  it("FR-AUT-010 tells somebody who may only add drivers who to ask, with no button to press", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(403, {
        code: "reactivate_forbidden",
        message:
          "This address belongs to somebody whose access was stopped. Ask an organisation admin to bring them back.",
      }),
    );

    renderScreen(["ManageAssignments", "InviteDriver"]);
    await fillAndSubmit();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Ask an organisation admin to bring them back.",
    );
    expect(screen.getAllByRole("button")).toEqual([
      screen.getByRole("button", { name: "Add user" }),
    ]);
  });

  it("shows on the pressed button that somebody is being brought back, then completes", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(409, STOPPED));
    const answer = heldAnswer();

    renderScreen();
    await fillAndSubmit();

    const back = await screen.findByRole("button", { name: /^Bring / });
    await userEvent.click(back);
    await userEvent.click(back);
    expect(fetch).toHaveBeenCalledTimes(2);
    await userEvent.type(screen.getByLabelText("Name"), " typed too late");

    expect(back).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "Add user" })).toBeDisabled();
    expect(back).toHaveAccessibleDescription(/^Their name and role become New Driver, Driver\./);
    expect(screen.getByRole("alert")).toHaveTextContent(STOPPED.message);

    answer(respond(200, CREATED));

    await screen.findByText("New Driver was brought back.");
    expect(screen.queryByRole("button", { name: /^Bring / })).not.toBeInTheDocument();
  });

  it("keeps the offer when the press is lost, says what failed, and works on the next press", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(409, STOPPED))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(respond(200, CREATED));

    renderScreen();
    await fillAndSubmit();
    await userEvent.click(await screen.findByRole("button", { name: /^Bring / }));

    await screen.findByText(
      "Could not bring them back. Try again, or call support if it keeps happening.",
    );
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    const back = screen.getByRole("button", { name: "Bring new@example.invalid back" });
    expect(back).toHaveAccessibleDescription(/^Their name and role become New Driver, Driver\./);
    await userEvent.click(back);

    await screen.findByText("New Driver was brought back.");
    expect(sentBody(2)).toEqual(sentBody(1));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([
    ["staff_number_taken", 409, "that staff number is taken", true],
    ["email_taken", 409, "Somebody uses this address already.", false],
    ["nothing_to_reactivate", 409, "nobody to bring back", false],
    ["reactivate_forbidden", 403, "Ask an organisation admin to bring them back.", false],
    ["forbidden", 403, "You do not have permission to bring somebody back.", false],
  ])(
    "after a press refused with %s, offers it again only if it can still work",
    async (code, status, words, offered) => {
      vi.mocked(fetch)
        .mockResolvedValueOnce(respond(409, STOPPED))
        .mockResolvedValueOnce(respond(status, { code, message: words }));

      renderScreen();
      await fillAndSubmit();
      await userEvent.click(await screen.findByRole("button", { name: /^Bring / }));

      expect(await screen.findByText(words)).toBeInTheDocument();
      expect(screen.getAllByRole("alert")).toHaveLength(1);
      expect(screen.queryAllByRole("button", { name: /^Bring / })).toHaveLength(offered ? 1 : 0);
    },
  );

  it("shows on Add user that the same person is sent once more, and offers them again after the same answer", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(409, STOPPED));
    const answer = heldAnswer();

    renderScreen();
    await fillAndSubmit();
    await screen.findByRole("button", { name: /^Bring / });
    await userEvent.click(screen.getByRole("button", { name: "Add user" }));

    const adding = screen.getByRole("button", { name: "Adding…" });
    expect(adding).toHaveAttribute("aria-busy", "true");
    expect(adding).toHaveFocus();
    expect(screen.queryByRole("button", { name: /^Bring / })).not.toBeInTheDocument();
    await userEvent.click(adding);
    await userEvent.type(screen.getByLabelText("Name"), "{Enter}");

    answer(respond(409, STOPPED));
    await screen.findByRole("button", { name: "Bring new@example.invalid back" });
    expect(screen.getByRole("alert")).toHaveTextContent(STOPPED.message);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
