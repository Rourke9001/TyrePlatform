import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type FormEvent } from "react";
import { describe, expect, it } from "vitest";

import { Field } from "./Field";
import { TextInput } from "./TextInput";
import { useFocusInvalid } from "./useFocusInvalid";

// The second and third fields carry errors after a submit when `bad` is
// set, so the first invalid field is the second one.
function TestForm({ bad = true }: { bad?: boolean }) {
  const [failed, setFailed] = useState(false);
  const focusInvalid = useFocusInvalid();
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!bad) return;
    setFailed(true);
    focusInvalid(e.currentTarget);
  }
  return (
    <form onSubmit={submit}>
      <Field label="First">
        <TextInput />
      </Field>
      <Field label="Second" error={failed ? "its error text" : undefined}>
        <TextInput />
      </Field>
      <Field label="Third" error={failed ? "another error" : undefined}>
        <TextInput />
      </Field>
      <button type="submit">Send</button>
    </form>
  );
}

// WCAG 3.3.1, NFR-USE-007: the person who pressed Send hears which field
// refused, with its error.
describe("useFocusInvalid", () => {
  it("focuses the first invalid field after the failed submit renders its error", async () => {
    render(<TestForm />);
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    const second = screen.getByLabelText("Second");
    expect(second).toHaveFocus();
    expect(second).toHaveAccessibleDescription(/its error text/);
  });

  it("moves focus again on a second failed submit", async () => {
    render(<TestForm />);
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    screen.getByLabelText("First").focus();
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(screen.getByLabelText("Second")).toHaveFocus();
  });

  it("leaves focus alone when nothing is invalid", async () => {
    render(<TestForm bad={false} />);
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(screen.getByRole("button", { name: "Send" })).toHaveFocus();
  });
});
