import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { apiGet, apiPost } from "@web/api/client";
import { ActorProvider } from "@web/auth/ActorProvider";
import { captureContextQuery } from "@web/capture/captureContext";
import { useMyTasks, useMyTrip } from "@web/driver/driver.data";
import { usePhotoSources } from "@web/fleet/photos.data";
import { bearerSession } from "@web/test/bearerSession";
import {
  captureContext,
  jpegResponse,
  me,
  respond,
  stubObjectUrls,
} from "@web/test/fixtures";
import { plantSession } from "@web/test/librarySession";
import { ThemeProvider } from "@web/theme/ThemeProvider";
import { Field } from "@web/ui/Field";
import { TextInput } from "@web/ui/TextInput";
import {
  dropped,
  held,
  officeClient,
  ok,
  refuse,
  server,
  signal,
} from "../testServer";
import { Load, Save, type Loadable, type Saveable } from "./index";

const SEND = "POST /api/notes";
const LIST = "GET /api/notes";
const NO_ANSWER =
  "No answer came back, so this may already be saved. Check before you press again.";

interface Draft {
  text: string;
  day: string;
}

const addNote: Saveable<Draft, { text: string }, { number: number }> = {
  what: "add this note",
  check: ({ text }) =>
    text.trim() === ""
      ? { fault: "Write the note first.", at: "text" }
      : { body: { text } },
  send: (body) => apiPost("/api/notes", body),
  told: ({ text }, { number }) => `Note ${number} is saved: ${text}.`,
  putRight: "Open it to change it.",
  refusals: {
    TY012: ({ text }) => ({
      fault: `There is a note that says ${text} already.`,
    }),
    TY014: (_, said) => ({ fault: said, at: "day" }),
    TY028: "server",
  },
};

const closeNote: typeof addNote = {
  ...addNote,
  putRight: ({ text }) => ({
    title: "Close this note?",
    body: `${text} cannot be opened again.`,
    action: "Close the note",
    keep: "Keep it open",
  }),
};

function NotePage({
  job = addNote,
  text = "",
  done,
  clears,
}: {
  job?: typeof addNote;
  text?: string;
  done?: (body: { text: string }, reply: { number: number }) => void;
  clears?: true;
}) {
  const [draft, setDraft] = useState({ text, day: "" });
  return (
    <Save
      of={job}
      draft={draft}
      button="Save the note"
      done={done}
      clear={clears && (() => setDraft({ text: "", day: "" }))}
    >
      {(faultAt) => (
        <>
          <Field label="Note" error={faultAt("text")}>
            <TextInput
              value={draft.text}
              onChange={(e) => setDraft({ ...draft, text: e.target.value })}
            />
          </Field>
          <Field label="Day" error={faultAt("day")}>
            <TextInput
              value={draft.day}
              onChange={(e) => setDraft({ ...draft, day: e.target.value })}
            />
          </Field>
        </>
      )}
    </Save>
  );
}

const openNotes: Loadable<string[]> = {
  what: "the notes",
  queryKey: ["notes"],
  queryFn: () => apiGet("/api/notes"),
};

function show(ui: ReactNode) {
  const client = officeClient();
  render(
    <StrictMode>
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    </StrictMode>,
  );
  return client;
}

const button = (name = "Save the note") => screen.getByRole("button", { name });
const press = (name?: string) => userEvent.click(button(name));
// The answer lines are on the page before the answer, so a find by role
// returns at once: these wait for the words.
const says = (role: "status" | "alert", words: string) =>
  waitFor(() => expect(screen.getByRole(role).textContent).toBe(words));
const holds = (role: "status" | "alert", words: string) =>
  waitFor(() => expect(screen.getByRole(role)).toHaveTextContent(words));
const aWhile = () =>
  act(() => new Promise((resolve) => setTimeout(resolve, 40)));

afterEach(() => {
  signal(true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  window.localStorage.clear();
});

describe("Save", () => {
  it("two presses in the same tick send one request", async () => {
    const office = server({ [SEND]: ok({ number: 7 }) });
    show(<NotePage text="flat" />);
    act(() => {
      button().click();
      button().click();
    });
    await holds("status", "Note 7 is saved: flat.");
    expect(office.times(SEND)).toBe(1);
  });

  it("a fault at a field shows at that field, takes focus there and sends nothing", async () => {
    const office = server({ [SEND]: ok({ number: 7 }) });
    show(<NotePage />);
    await press();
    const field = screen.getByLabelText("Note");
    expect(field).toHaveAccessibleDescription("Write the note first.");
    expect(field).toBeInvalid();
    expect(field).toHaveFocus();
    expect(screen.getByLabelText("Day")).toBeValid();
    expect(screen.getByRole("alert")).toBeEmptyDOMElement();
    expect(office.times(SEND)).toBe(0);
  });

  it("a fault that no field shows is said at the button", async () => {
    server({ [SEND]: ok({ number: 7 }) });
    show(
      <Save
        of={addNote}
        draft={{ text: "", day: "" }}
        button="Save the note"
      />,
    );
    await press();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Write the note first.",
    );
    expect(button()).toHaveFocus();
  });

  it("a press with no signal sends nothing, and still nothing after the signal returns", async () => {
    const office = server({ [SEND]: ok({ number: 7 }) });
    show(<NotePage text="flat" />);
    act(() => signal(false));
    await press();
    await holds(
      "alert",
      "You have no signal, so nothing was sent. Press again when it is back.",
    );
    act(() => signal(true));
    await aWhile();
    expect(office.times(SEND)).toBe(0);
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("a second press with no signal empties the line before it says so again", async () => {
    server({ [SEND]: ok({ number: 7 }) });
    show(<NotePage text="flat" />);
    act(() => signal(false));
    await press();
    const line = screen.getByRole("alert");
    await waitFor(() => expect(line).not.toBeEmptyDOMElement());
    const seen: string[] = [];
    const watch = new MutationObserver(() => seen.push(line.textContent ?? ""));
    watch.observe(line, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    await press();
    await waitFor(() => expect(seen.at(-1)).toContain("You have no signal"));
    watch.disconnect();
    expect(seen).toContain("");
  });

  it("a dropped connection reads as may be saved, and never as Try again or could not be saved", async () => {
    server({ [SEND]: dropped, [LIST]: ok(["flat"]) });
    show(<Load of={openNotes}>{() => <NotePage text="flat" />}</Load>);
    await screen.findByLabelText("Note");
    await press();
    await says("alert", NO_ANSWER);
    await aWhile();
    expect(document.body).not.toHaveTextContent(
      /try again|could not be saved/i,
    );
  });

  // The server gives up on its own save after two seconds and answers 500.
  it("a 500 from the server may be saved too", async () => {
    server({ [SEND]: refuse(500, "internal", "internal error") });
    show(<NotePage text="flat" />);
    await press();
    await says("alert", NO_ANSWER);
  });

  describe("a refusal uses the words for its code", () => {
    it("made from what was sent", async () => {
      server({ [SEND]: refuse(422, "TY012") });
      show(<NotePage text="flat" />);
      await press();
      await says("alert", "There is a note that says flat already.");
    });

    it("the server's own", async () => {
      server({ [SEND]: refuse(422, "TY028", "this note was closed by Nomsa") });
      show(<NotePage text="flat" />);
      await press();
      await says("alert", "this note was closed by Nomsa");
    });

    it("at the field they are about", async () => {
      server({ [SEND]: refuse(422, "TY014", "that day has not come yet") });
      show(<NotePage text="flat" />);
      await press();
      await waitFor(() =>
        expect(screen.getByLabelText("Day")).toHaveAccessibleDescription(
          "that day has not come yet",
        ),
      );
      expect(screen.getByLabelText("Day")).toHaveFocus();
      expect(screen.getByRole("alert")).toBeEmptyDOMElement();
    });

    it("without taking the focus from a person who has moved on", async () => {
      const answer = held();
      server({ [SEND]: answer.reply });
      show(<NotePage text="flat" />);
      await press();
      await userEvent.click(screen.getByLabelText("Note"));
      answer.settle(
        respond(422, { code: "TY014", message: "that day has not come yet" }),
      );
      await waitFor(() => expect(screen.getByLabelText("Day")).toBeInvalid());
      expect(screen.getByLabelText("Note")).toHaveFocus();
    });
  });

  describe("an unknown code uses the sentence built from what", () => {
    it.each([
      [
        422,
        "TY099",
        "The server could not add this note. Nothing was changed.",
      ],
      [
        503,
        "concurrent_change",
        "The server could not add this note. Nothing was changed.",
      ],
      [403, "forbidden", "You do not have permission to add this note."],
    ])("%i %s", async (status, code, words) => {
      server({ [SEND]: refuse(status, code, "duplicate key (FR-FIT-004)") });
      show(<NotePage text="flat" />);
      await press();
      await says("alert", words);
    });
  });

  it("told and done get what was sent even if the fields were changed while it was under way", async () => {
    const answer = held();
    const office = server({ [SEND]: answer.reply });
    const done = vi.fn();
    show(<NotePage text="flat" done={done} />);
    await press();
    await userEvent.type(screen.getByLabelText("Note"), " and worn");
    answer.settle(respond(200, { number: 7 }));

    await says("status", "Note 7 is saved: flat. Open it to change it.");
    expect(done).toHaveBeenCalledExactlyOnceWith(
      { text: "flat" },
      { number: 7 },
    );
    expect(office.sent(SEND)).toEqual({ text: "flat" });
    expect(screen.getByLabelText("Note")).toHaveValue("flat and worn");
  });

  // A screen reader reads out words put into a region already on the page,
  // and may say nothing for a region that arrives with its words in it.
  describe("the answer line", () => {
    it("is on the page, empty, before the press, and the yes is put into it", async () => {
      server({ [SEND]: ok({ number: 7 }) });
      show(<NotePage text="flat" />);
      const line = screen.getByRole("status");
      expect(line).toBeEmptyDOMElement();
      await press();
      await waitFor(() =>
        expect(line).toHaveTextContent(
          "Note 7 is saved: flat. Open it to change it.",
        ),
      );
      expect(screen.getByRole("status")).toBe(line);
    });

    it("is on the page, empty, before the press, and the no is put into it", async () => {
      server({ [SEND]: refuse(409, "TY028", "The note is closed.") });
      show(<NotePage text="flat" />);
      const line = screen.getByRole("alert");
      expect(line).toBeEmptyDOMElement();
      await press();
      await waitFor(() =>
        expect(line).toHaveTextContent("The note is closed."),
      );
      expect(screen.getByRole("alert")).toBe(line);
    });

    it("beside a question's button is there before the question, and holds the yes after it closes", async () => {
      server({ [SEND]: ok({ number: 7 }) });
      show(<NotePage job={closeNote} text="flat" />);
      const line = screen.getByRole("status");
      await press();
      await press("Close the note");
      await waitFor(() =>
        expect(line).toHaveTextContent("Note 7 is saved: flat."),
      );
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(line.closest("[aria-hidden]")).toBeNull();
    });

    it("beside a question's button is hidden while the question is open", async () => {
      server({ [SEND]: ok({ number: 7 }) });
      show(<NotePage job={closeNote} text="flat" />);
      const line = screen.getByRole("status");
      await press();
      expect(line.closest("[aria-hidden='true']")).not.toBeNull();
      expect(
        within(screen.getByRole("dialog")).getByRole("status"),
      ).toBeEmptyDOMElement();
    });

    it("beside a question's button is still empty when the question goes", async () => {
      server({ [SEND]: ok({ number: 7 }) });
      show(<NotePage job={closeNote} text="flat" />);
      const line = screen.getByRole("status");
      await press();
      // The words must come after the question has gone, not in the same draw.
      let whenGone: string | null = null;
      const watch = new MutationObserver(() => {
        if (whenGone === null && screen.queryByRole("dialog") === null)
          whenGone = line.textContent;
      });
      watch.observe(document.body, { childList: true, subtree: true });
      await press("Close the note");
      await holds("status", "Note 7 is saved: flat.");
      watch.disconnect();
      expect(whenGone).toBe("");
    });
  });

  describe("clear", () => {
    it("empties the draft when it is still what was sent", async () => {
      server({ [SEND]: ok({ number: 7 }) });
      show(<NotePage text="flat" clears />);
      await press();
      await screen.findByText("Note 7 is saved: flat. Open it to change it.");
      expect(screen.getByLabelText("Note")).toHaveValue("");
    });

    it("leaves what was typed while the save was under way", async () => {
      const answer = held();
      server({ [SEND]: answer.reply });
      show(<NotePage text="one" clears />);
      await press();
      const field = screen.getByLabelText("Note");
      await userEvent.clear(field);
      await userEvent.type(field, "two");
      answer.settle(respond(200, { number: 7 }));
      await screen.findByText("Note 7 is saved: one. Open it to change it.");
      expect(field).toHaveValue("two");
    });

    it("empties a draft the page builds anew on every draw", async () => {
      const answer = held();
      server({ [SEND]: answer.reply });
      function Rebuilt() {
        const [text, setText] = useState("flat");
        const [, redraw] = useState(0);
        return (
          <>
            <button type="button" onClick={() => redraw((n) => n + 1)}>
              Redraw
            </button>
            <Save
              of={addNote}
              draft={{ text, day: "" }}
              button="Save the note"
              clear={() => setText("")}
            >
              {() => (
                <Field label="Note">
                  <TextInput
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                  />
                </Field>
              )}
            </Save>
          </>
        );
      }
      show(<Rebuilt />);
      await press();
      await press("Redraw");
      answer.settle(respond(200, { number: 7 }));
      await screen.findByText("Note 7 is saved: flat. Open it to change it.");
      expect(screen.getByLabelText("Note")).toHaveValue("");
    });

    it("that throws does not turn a yes into a failure", async () => {
      server({ [SEND]: ok({ number: 7 }) });
      vi.spyOn(console, "error").mockImplementation(() => {});
      show(
        <Save
          of={addNote}
          draft={{ text: "flat", day: "" }}
          button="Save the note"
          clear={() => {
            throw new Error("a fault in the page");
          }}
        />,
      );
      await press();
      await says("status", "Note 7 is saved: flat. Open it to change it.");
      expect(screen.getByRole("alert")).toBeEmptyDOMElement();
    });

    it("is not called after a no", async () => {
      server({ [SEND]: refuse(409, "TY028", "The note is closed.") });
      show(<NotePage text="flat" clears />);
      await press();
      await screen.findByText("The note is closed.");
      expect(screen.getByLabelText("Note")).toHaveValue("flat");
    });
  });

  describe("after a save", () => {
    // The app's own readers, so a key renamed in web/ fails here.
    function KeptReads() {
      useMyTasks();
      useMyTrip();
      usePhotoSources(["p1"], true);
      useQuery(captureContextQuery("v1"));
      return null;
    }
    const kept = {
      "GET /api/me": ok(me()),
      "GET /api/my/tasks": ok([]),
      "GET /api/my/trip": ok({ trip: null }),
      "GET /api/org/branding": ok({
        displayName: "BAC",
        primaryColor: "#123456",
        logoUrl: null,
      }),
      "GET /api/photos/p1": jpegResponse,
      "GET /api/capture/vehicles/v1": ok(captureContext()),
    };

    it("an office read that no form knows about is out of date, and capture-context, me, my-tasks, my-trip, branding and photo are not", async () => {
      stubObjectUrls();
      const office = server({
        ...kept,
        "GET /api/unheard-of": ok(["old"]),
        [SEND]: ok({ number: 7 }),
      });
      const client = show(
        <ActorProvider>
          <ThemeProvider>
            <KeptReads />
            <Load
              of={{
                what: "the list",
                queryKey: ["a read no form has heard of"],
                queryFn: () => apiGet<string[]>("/api/unheard-of"),
              }}
            >
              {(value) => <p>{value.join()}</p>}
            </Load>
            <NotePage text="flat" />
          </ThemeProvider>
        </ActorProvider>,
      );
      client.setQueryData(["read on another page"], ["old"]);
      await screen.findByText("old");
      await waitFor(() => {
        for (const line of Object.keys(kept))
          expect(office.times(line)).toBe(1);
      });
      const before = client.getQueryCache().getAll().length;
      expect(before).toBe(Object.keys(kept).length + 2);

      office.now("GET /api/unheard-of", ok(["new"]));
      await press();
      expect(await screen.findByText("new")).toBeVisible();
      await aWhile();

      expect(
        client.getQueryState(["read on another page"])?.isInvalidated,
      ).toBe(true);
      for (const line of Object.keys(kept))
        expect([line, office.times(line)]).toEqual([line, 1]);
      const stale = client
        .getQueryCache()
        .getAll()
        .filter((query) => query.state.isInvalidated);
      expect(stale.map((query) => query.queryKey)).toEqual([
        ["read on another page"],
      ]);
    });

    it("a read still on its first load is asked again, because it left before the save", async () => {
      const early = held();
      const office = server({ [LIST]: early.reply, [SEND]: ok({ number: 7 }) });
      show(
        <>
          <Load of={openNotes}>{(notes) => <p>{notes.join()}</p>}</Load>
          <NotePage text="flat" />
        </>,
      );
      await waitFor(() => expect(office.times(LIST)).toBe(1));
      office.now(LIST, ok(["with the new note"]));
      await press();
      await screen.findByText(/Note 7 is saved/);
      early.settle(respond(200, ["without it"]));

      expect(await screen.findByText("with the new note")).toBeVisible();
      await aWhile();
      expect(screen.queryByText("without it")).toBeNull();
      expect(office.times(LIST)).toBe(2);
    });

    it("a refusal and a lost answer make the office reads out of date as well", async () => {
      const office = server({
        [LIST]: ok(["one"]),
        [SEND]: refuse(422, "TY012"),
      });
      show(<Load of={openNotes}>{() => <NotePage text="flat" />}</Load>);
      await screen.findByLabelText("Note");
      await press();
      await waitFor(() => expect(office.times(LIST)).toBe(2));
      office.now(SEND, dropped);
      await press();
      await waitFor(() => expect(office.times(LIST)).toBe(3));
    });
  });

  describe("a sign-in problem says nothing was saved and leaves the reads alone", () => {
    const words = "We could not confirm your sign-in, so nothing was saved.";

    it.each([
      [
        "the server does not know who this is",
        () => new Response(null, { status: 401 }),
      ],
      ["the sign-in service is down", refuse(503, "auth_unavailable")],
    ])("%s", async (_, reply) => {
      const office = server({ [LIST]: ok(["one"]), [SEND]: reply });
      show(<Load of={openNotes}>{() => <NotePage text="flat" />}</Load>);
      await screen.findByLabelText("Note");
      await press();
      await says("alert", words);
      await aWhile();
      expect(office.times(LIST)).toBe(1);
    });

    it("the sign-in could not be renewed, so nothing was sent", async () => {
      const office = server({
        [SEND]: ok({ number: 7 }),
        "GET https://idp.test/.well-known/openid-configuration": dropped,
      });
      bearerSession();
      window.localStorage.setItem("tyre.auth.subject", "oid-1");
      plantSession({
        accessToken: "old",
        subject: "oid-1",
        expiresInSeconds: -60,
      });
      show(<NotePage text="flat" />);
      await press();
      await says("alert", words);
      expect(office.times(SEND)).toBe(0);
    });
  });

  describe("with a question", () => {
    const dialog = () =>
      screen.queryByRole("dialog", { name: "Close this note?" });

    it("the first press sends nothing and shows the fields", async () => {
      const office = server({ [SEND]: ok({ number: 7 }) });
      show(<NotePage job={closeNote} text="flat" />);
      expect(screen.queryByLabelText("Note")).toBeNull();
      await press();
      expect(dialog()).toHaveAccessibleDescription(
        "flat cannot be opened again.",
      );
      expect(within(dialog()!).getByLabelText("Note")).toHaveValue("flat");
      await aWhile();
      expect(office.times(SEND)).toBe(0);
    });

    it.each([
      ["Escape", () => userEvent.keyboard("{Escape}")],
      ["the keep button", () => press("Keep it open")],
    ])("%s closes it and sends nothing", async (_, leave) => {
      const office = server({ [SEND]: ok({ number: 7 }) });
      show(<NotePage job={closeNote} text="flat" />);
      await press();
      await leave();
      expect(dialog()).toBeNull();
      expect(button()).toHaveFocus();
      expect(office.times(SEND)).toBe(0);
    });

    it("it stays open while saving and closes on a yes", async () => {
      const answer = held();
      const office = server({ [SEND]: answer.reply });
      show(<NotePage job={closeNote} text="flat" />);
      await press();
      await press("Close the note");
      await userEvent.keyboard("{Escape}");
      await press("Keep it open");
      expect(dialog()).toBeVisible();

      answer.settle(respond(200, { number: 7 }));
      await waitFor(() => expect(dialog()).toBeNull());
      await says("status", "Note 7 is saved: flat.");
      expect(button()).toHaveFocus();
      expect(office.times(SEND)).toBe(1);
    });

    it.each([
      ["something missing", "", ok({ number: 7 }), "Write the note first."],
      [
        "a refusal",
        "flat",
        refuse(422, "TY012"),
        "There is a note that says flat already.",
      ],
      ["no answer", "flat", dropped, NO_ANSWER],
    ])("it stays open on %s", async (_, text, reply, words) => {
      server({ [SEND]: reply });
      show(<NotePage job={closeNote} text={text} />);
      await press();
      await press("Close the note");
      expect(await within(dialog()!).findByText(words)).toBeVisible();
      await aWhile();
      expect(dialog()).toBeVisible();
    });

    it("closing it keeps the warning that this may already be saved, and drops a refusal", async () => {
      const office = server({ [SEND]: refuse(422, "TY012") });
      show(<NotePage job={closeNote} text="flat" />);
      await press();
      await press("Close the note");
      await screen.findByText("There is a note that says flat already.");
      await press("Keep it open");
      expect(screen.getByRole("alert")).toBeEmptyDOMElement();

      office.now(SEND, dropped);
      await press();
      await press("Close the note");
      await screen.findByText(NO_ANSWER);
      await press("Keep it open");
      expect(dialog()).toBeNull();
      expect(screen.getByRole("alert").textContent).toBe(NO_ANSWER);
    });
  });

  describe("when the button goes away with its form", () => {
    // The form is there only while the note is open, as a take-off form is
    // there only while a tyre is fitted.
    const listPage = (
      <Load of={{ ...openNotes, what: "the page", queryKey: ["page"] }}>
        {() => (
          <section aria-label="Notes">
            <Load of={openNotes}>
              {(notes) =>
                notes.length === 0 ? (
                  <p>No notes are open.</p>
                ) : (
                  <NotePage text={notes[0]} />
                )
              }
            </Load>
          </section>
        )}
      </Load>
    );
    const words = "Note 7 is saved: flat. Open it to change it.";

    it("the nearest Load above says the words, once, and focus is not lost", async () => {
      const office = server({
        [LIST]: ok(["flat"]),
        [SEND]: ok({ number: 7 }),
      });
      show(listPage);
      await screen.findByLabelText("Note");
      office.now(LIST, ok([]));
      await press();

      expect(await screen.findByText("No notes are open.")).toBeVisible();
      const said = screen.getAllByText(words);
      expect(said).toHaveLength(1);
      expect(screen.getByRole("region", { name: "Notes" })).toContainElement(
        said[0],
      );
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement).toContainElement(said[0]);
      // Read out at the button already, so the second place is quiet.
      expect(document.activeElement).toHaveAttribute("aria-live", "off");
    });

    it("an answer that comes after the form has gone is said above, and read out", async () => {
      const answer = held();
      const office = server({ [LIST]: ok(["flat"]), [SEND]: answer.reply });
      const client = show(listPage);
      await screen.findByLabelText("Note");
      await press();
      office.now(LIST, ok([]));
      await act(() => client.invalidateQueries());
      expect(await screen.findByText("No notes are open.")).toBeVisible();
      expect(screen.queryByText(words)).toBeNull();

      answer.settle(respond(200, { number: 7 }));
      expect(await screen.findByText(words)).toBeVisible();
      expect(document.activeElement).toHaveAttribute("aria-live", "polite");
    });

    it("an answer that was lost names the job it was about", async () => {
      const answer = held();
      const office = server({ [LIST]: ok(["flat"]), [SEND]: answer.reply });
      const client = show(listPage);
      await screen.findByLabelText("Note");
      await press();
      office.now(LIST, ok([]));
      await act(() => client.invalidateQueries());
      await screen.findByText("No notes are open.");
      answer.fail(new TypeError("Failed to fetch"));
      expect(
        await screen.findByText(
          "Save the note: no answer came back, so this may already be saved. Check before you press again.",
        ),
      ).toBeVisible();
    });

    // A form the person can close, as the transfer form is today.
    function Closable({ done }: { done?: () => void }) {
      const [open, setOpen] = useState(true);
      return (
        <>
          <button onClick={() => setOpen(!open)}>
            {open ? "Close the form" : "Open the form"}
          </button>
          {open ? <NotePage text="flat" done={done} /> : null}
        </>
      );
    }

    // TransferForm.test.tsx holds today's form to this (rule 3).
    it("a form closed and opened again sends nothing more until the first answer is in", async () => {
      const answer = held();
      const office = server({ [LIST]: ok(["flat"]), [SEND]: answer.reply });
      show(<Load of={openNotes}>{() => <Closable />}</Load>);
      await screen.findByLabelText("Note");
      await press();
      await press("Close the form");
      await press("Open the form");
      await userEvent.click(screen.getByRole("button", { name: /^Sav/ }));
      expect(office.times(SEND)).toBe(1);
      expect(button("Saving…")).toHaveAttribute("aria-disabled", "true");

      answer.settle(respond(200, { number: 7 }));
      expect(await screen.findByText(words)).toBeVisible();
      await waitFor(() => expect(button()).toBeEnabled());
      await press();
      await waitFor(() => expect(office.times(SEND)).toBe(2));
    });

    it("a question that went and came back does not open until the first answer is in", async () => {
      const answer = held();
      const office = server({ [LIST]: ok(["flat"]), [SEND]: answer.reply });
      const client = show(
        <Load of={openNotes}>
          {(notes) =>
            notes.length === 0 ? null : (
              <NotePage job={closeNote} text={notes[0]} />
            )
          }
        </Load>,
      );
      await screen.findByRole("button", { name: "Save the note" });
      await press();
      await press("Close the note");
      for (const notes of [[], ["flat"]]) {
        office.now(LIST, ok(notes));
        await act(() => client.invalidateQueries());
        await aWhile();
      }
      await userEvent.click(screen.getByRole("button", { name: /^Sav/ }));
      expect(screen.queryByRole("dialog")).toBeNull();

      answer.settle(respond(200, { number: 7 }));
      await screen.findByText("Note 7 is saved: flat.");
      await press();
      expect(screen.getByRole("dialog")).toBeVisible();
      expect(office.times(SEND)).toBe(1);
    });

    it("a form the person closes later takes its words with it", async () => {
      server({ [LIST]: ok(["flat"]), [SEND]: ok({ number: 7 }) });
      show(<Load of={openNotes}>{() => <Closable />}</Load>);
      await screen.findByLabelText("Note");
      await press();
      await screen.findByText(words);
      await aWhile();
      await press("Close the form");
      expect(screen.queryByText(words)).toBeNull();
    });

    it("done is not called for a form that has gone", async () => {
      const answer = held();
      server({ [LIST]: ok(["flat"]), [SEND]: answer.reply });
      const done = vi.fn();
      show(<Load of={openNotes}>{() => <Closable done={done} />}</Load>);
      await screen.findByLabelText("Note");
      await press();
      await press("Close the form");
      answer.settle(respond(200, { number: 7 }));
      expect(await screen.findByText(words)).toBeVisible();
      expect(done).not.toHaveBeenCalled();
    });
  });

  it("a done that throws does not turn a yes into a failure", async () => {
    const shout = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const office = server({ [SEND]: ok({ number: 7 }) });
    show(
      <NotePage
        text="flat"
        done={() => {
          throw new Error("a fault in the page");
        }}
      />,
    );
    await press();
    await holds("status", "Note 7 is saved: flat.");
    expect(screen.getByRole("alert")).toBeEmptyDOMElement();
    expect(shout).toHaveBeenCalledWith(new Error("a fault in the page"));
    await press();
    await waitFor(() => expect(office.times(SEND)).toBe(2));
  });

  it("a job that names neither a way back nor a question does not compile", () => {
    const { putRight: _, ...without } = addNote;
    // @ts-expect-error putRight is missing
    const job: typeof addNote = without;
    expect(job).not.toHaveProperty("putRight");
  });
});
