import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState, type ReactNode } from "react";
import { describe, expect, it } from "vitest";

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

describe("a button in a part of the page", () => {
  function Answers({ children }: { children?: ReactNode }) {
    const [here, setHere] = useState(false);
    if (!here) return <LeavingButton onClick={() => setHere(true)}>Try again</LeavingButton>;
    return children;
  }
  const press = async () => {
    screen.getByRole("button", { name: "Try again" }).focus();
    await userEvent.keyboard("{Enter}");
  };

  it("leads on to the field that came in its place, in a form in a row", async () => {
    render(
      <main>
        <h1>Tyres</h1>
        <input aria-label="Search" />
        <table>
          <tbody>
            <tr>
              <td>
                <form>
                  <input aria-label="Sent on" />
                  <Answers>
                    <select aria-label="Depot" />
                  </Answers>
                  <input aria-label="Note" />
                </form>
              </td>
            </tr>
          </tbody>
        </table>
      </main>,
    );
    await press();
    expect(screen.getByLabelText("Depot")).toHaveFocus();
    expect(screen.getByLabelText("Depot")).not.toHaveAttribute("tabindex");
  });

  it("leads to the nearest heading above when nothing there can be filled in", async () => {
    render(
      <main>
        <h1>SBX-H01</h1>
        <section>
          <h2>Trip</h2>
        </section>
        <section>
          <h2>Fitment history</h2>
          <input aria-label="Find" />
          <Answers>
            <p>No fitments</p>
          </Answers>
        </section>
        <section>
          <h2>Costs</h2>
          <input aria-label="Price" />
        </section>
      </main>,
    );
    await press();
    expect(screen.getByRole("heading", { name: "Fitment history" })).toHaveFocus();
  });

  it("leads to the page's heading when the part is the page itself", async () => {
    render(
      <main>
        <section>
          <h1>Tyres</h1>
          <Answers>
            <input aria-label="Search" />
          </Answers>
        </section>
      </main>,
    );
    await press();
    expect(screen.getByRole("heading", { name: "Tyres" })).toHaveFocus();
  });

  it.each([
    ["goes", null],
    ["is put away", "hidden"],
  ])("leads to the page's heading when its part %s with it", async (_, how) => {
    function Card() {
      const [done, setDone] = useState(false);
      if (done && how === null) return null;
      return (
        <section hidden={done}>
          <h2>Reported differences</h2>
          {!done && <LeavingButton onClick={() => setDone(true)}>Try again</LeavingButton>}
          <input aria-label="Note" />
        </section>
      );
    }
    render(
      <main>
        <h1>Rigs</h1>
        <Card />
      </main>,
    );
    await press();
    expect(screen.getByRole("heading", { name: "Rigs" })).toHaveFocus();
  });
});
