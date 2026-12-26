import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";

import { renderWithActor } from "../test/fixtures";
import { expectNothingForbiddenSpoken } from "../test/spoken";
import { CaptureDone } from "./CaptureDone";
import { NOT_ON_TASK_COPY, STAMP_HOLD_COPY } from "./outbox";

const render = (ui: ReactElement) => renderWithActor(ui, { withRouter: true });

describe("CaptureDone", () => {
  it("goes back to My inspections inside the app, with no page load", async () => {
    render(
      <Routes>
        <Route path="/" element={<CaptureDone state="sent" lastCode={null} lastStatus={null} />} />
        <Route path="/my" element={<p>the driver's list</p>} />
      </Routes>,
    );
    await userEvent.setup().click(screen.getByRole("link", { name: "My inspections" }));
    expect(screen.getByText("the driver's list")).toBeInTheDocument();
  });

  it.each([
    ["status", "sent", "Inspection sent"],
    ["status", "queued", "Inspection saved"],
    ["alert", "failed", "This one needs the office"],
  ] as const)(
    "a %s of a %s inspection is named by its heading, and leaves the way back outside it",
    (role, state, name) => {
      render(<CaptureDone state={state} lastCode={null} lastStatus={null} />);
      const message = screen.getByRole(role, { name });
      expect(message).not.toContainElement(screen.getByRole("link", { name: "My inspections" }));
    },
  );

  it("says the inspection is saved and asks for a sign-in when a 401 is holding it", () => {
    render(<CaptureDone state="queued" lastCode={null} lastStatus={401} />);
    expect(screen.getByRole("heading", { name: "Inspection saved" })).toBeInTheDocument();
    expect(screen.getByText("Sign in to send it.")).toBeInTheDocument();
  });

  it.each([
    [503, "auth_unavailable", "Sign-in is unavailable right now. Try again shortly."],
    [403, "tenant_inactive", "This company's account is not active. Contact your fleet office."],
    [403, "not_provisioned", "Ask your fleet office to set up your account."],
  ] as const)(
    "says what a %i %s hold needs instead of promising a send",
    (status, code, sentence) => {
      render(<CaptureDone state="queued" lastCode={code} lastStatus={status} />);
      expect(screen.getByRole("heading", { name: "Inspection saved" })).toBeInTheDocument();
      expect(screen.getByText(sentence)).toBeInTheDocument();
      expect(screen.queryByText(/open with signal/)).not.toBeInTheDocument();
    },
  );

  it("says the phone clock is ahead when that is what holds it", () => {
    render(<CaptureDone state="queued" lastCode="TY021" lastStatus={422} />);
    expect(screen.getByRole("heading", { name: "Inspection saved" })).toBeInTheDocument();
    expect(
      screen.getByText(
        "This phone's clock is ahead, so the office could not accept it yet. It will send later. Check the time.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/open with signal/)).not.toBeInTheDocument();
  });

  it.each([
    [500, null],
    [429, null],
    [503, "concurrent_change"],
  ] as const)("says the server holds a %i %s, not signal", (status, code) => {
    render(<CaptureDone state="queued" lastCode={code} lastStatus={status} />);
    expect(
      screen.getByText(
        "The server could not take it yet. It sends by itself while the app is open. You can close the app.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/open with signal/)).not.toBeInTheDocument();
  });

  it("keeps the signal wording for any other hold", () => {
    render(<CaptureDone state="queued" lastCode={null} lastStatus={null} />);
    expect(
      screen.getByText(
        "It sends by itself while the app is open with signal. You can close the app.",
      ),
    ).toBeInTheDocument();
  });

  it.each([
    [null, null],
    [500, null],
  ])("says a %s %s hold sends while the app is open", (status, code) => {
    render(<CaptureDone state="queued" lastCode={code} lastStatus={status} />);
    expect(screen.getByText(/You can close the app\.$/)).toHaveTextContent(/while the app is open/);
  });

  it("reads as a status, never an alert, while the inspection is queued", () => {
    render(<CaptureDone state="queued" lastCode={null} lastStatus={null} />);
    expect(within(screen.getByRole("status")).getByRole("heading")).toHaveTextContent(
      "Inspection saved",
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("names the capturing driver's sign-in when the stamp holds it", () => {
    render(<CaptureDone state="queued" lastCode={null} lastStatus={null} stampHeld />);
    expect(screen.getByRole("heading", { name: "Inspection saved" })).toBeInTheDocument();
    expect(
      screen.getByText("The driver who captured it needs to sign in here to send it."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/open with signal/)).not.toBeInTheDocument();
  });

  it("names the capturing driver's sign-in over a recorded 401 when the stamp holds it", () => {
    render(<CaptureDone state="queued" lastCode="signed_out" lastStatus={401} stampHeld />);
    expect(screen.getByText(STAMP_HOLD_COPY)).toBeInTheDocument();
    expect(screen.queryByText("Sign in to send it.")).not.toBeInTheDocument();
  });

  it.each([
    ["sent", null, null, /inspection sent/],
    ["queued", null, null, /open with signal/],
    ["queued", "TY021", 422, /clock is ahead/],
    ["failed", "TY003", 409, /already inspected/],
    ["failed", null, 422, /could not accept this inspection/],
  ] as const)(
    "says nothing forbidden when %s with code %s",
    (state, lastCode, lastStatus, present) => {
      const { container } = render(
        <CaptureDone state={state} lastCode={lastCode} lastStatus={lastStatus} />,
      );
      expectNothingForbiddenSpoken(container, present);
    },
  );
});

describe("CaptureDone for a TY029 refusal", () => {
  it("a TY029 refusal says the inspection is not filed against a task", () => {
    render(<CaptureDone state="failed" lastCode="TY029" lastStatus={422} />);
    expect(screen.getByText(NOT_ON_TASK_COPY)).toBeInTheDocument();
  });
});
