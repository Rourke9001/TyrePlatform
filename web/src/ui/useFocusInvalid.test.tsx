import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type FormEvent } from "react";
import { describe, expect, it } from "vitest";

import { Field } from "./Field";
import { TextInput } from "./TextInput";
import { useFocusInvalid } from "./useFocusInvalid";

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
