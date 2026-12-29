import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState, type ReactNode } from "react";
import { expect, it } from "vitest";

import { useFocusTrap } from "./focusTrap";
import { LeavingButton } from "./LeavingButton";

function Panel({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref, true, () => undefined);
  return (
    <div ref={ref} role="dialog" aria-label="Panel" tabIndex={-1}>
      {children}
    </div>
  );
}

function Filters({ onClear }: { onClear?: () => void }) {
  const [on, setOn] = useState(true);
  if (!on) return <p>All rows</p>;
  return (
    <LeavingButton
      onClick={() => {
        setOn(false);
        onClear?.();
      }}
    >
      Clear it
    </LeavingButton>
  );
}

it("gives the focus to the page's heading when it goes", async () => {
  render(
    <main>
      <h1>Units</h1>
      <Filters />
    </main>,
  );
  await userEvent.tab();
  await userEvent.keyboard("{Enter}");
  expect(screen.getByText("All rows")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Units" })).toHaveFocus();
});

it("gives it to the page when there is no heading", async () => {
  render(
    <main>
      <Filters />
    </main>,
  );
  await userEvent.click(screen.getByRole("button"));
  expect(screen.getByRole("main")).toHaveFocus();
});

it("gives it to the open question when it stood in one", async () => {
  render(
    <main>
      <h1>Units</h1>
      <Panel>
        <Filters />
      </Panel>
    </main>,
  );
  await userEvent.click(screen.getByRole("button"));
  expect(screen.getByRole("dialog")).toHaveFocus();
});

it("leaves the focus with whoever took it", async () => {
  render(
    <main>
      <h1>Units</h1>
      <input aria-label="Search" />
      <Filters onClear={() => screen.getByLabelText("Search").focus()} />
    </main>,
  );
  await userEvent.click(screen.getByRole("button"));
  expect(screen.getByLabelText("Search")).toHaveFocus();
});

it("takes no focus when it goes without a press and without the focus", () => {
  const { rerender } = render(
    <main>
      <h1>Units</h1>
      <LeavingButton>Check again</LeavingButton>
    </main>,
  );
  rerender(
    <main>
      <h1>Units</h1>
    </main>,
  );
  expect(document.body).toHaveFocus();
});

it("counts a press that gave it no focus, as in Safari", async () => {
  render(
    <main>
      <h1>Units</h1>
      <Filters />
    </main>,
  );
  fireEvent.click(screen.getByRole("button"));
  await waitFor(() => expect(screen.getByRole("heading", { name: "Units" })).toHaveFocus());
});

it("hands on the focus that it holds when it goes by itself", async () => {
  const { rerender } = render(
    <main>
      <h1>Units</h1>
      <LeavingButton>Check again</LeavingButton>
    </main>,
  );
  screen.getByRole("button").focus();
  rerender(
    <main>
      <h1>Units</h1>
    </main>,
  );
  await waitFor(() => expect(screen.getByRole("heading", { name: "Units" })).toHaveFocus());
});
