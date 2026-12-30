import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { ConfirmDialog, type ConfirmDialogProps } from "./ConfirmDialog";

function question(props: Partial<ConfirmDialogProps> = {}) {
  const onConfirm = vi.fn();
  const onClose = vi.fn();
  render(
    <ConfirmDialog
      open
      title="End the trip of TRK-01?"
      action="End trip"
      keep="Keep it going"
      cannotBeUndone
      busy={false}
      onConfirm={onConfirm}
      onClose={onClose}
      returnTo={{ current: null }}
      {...props}
    >
      <p>TRL-01 stays coupled to it.</p>
    </ConfirmDialog>,
  );
  return { onConfirm, onClose, dialog: screen.getByRole("dialog") };
}

type User = ReturnType<typeof userEvent.setup>;
const button = (name: string) => screen.getByRole("button", { name });

async function pressBackdrop(user: User) {
  const backdrop = screen.getByRole("dialog").parentElement;
  if (backdrop === null) throw new Error("the dialog has no backdrop");
  await user.click(backdrop);
}

const WAYS_OUT: [string, (user: User) => Promise<void>][] = [
  ["Escape", (user) => user.keyboard("{Escape}")],
  ["Close", (user) => user.click(button("Close"))],
  ["the button that keeps things as they are", (user) => user.click(button("Keep it going"))],
];

describe("ConfirmDialog", () => {
  it("is named by the thing it would change, and described by what will happen", () => {
    const { dialog } = question();
    expect(dialog).toHaveAccessibleName("End the trip of TRK-01?");
    expect(dialog).toHaveAccessibleDescription(
      "TRL-01 stays coupled to it. This cannot be undone.",
    );
  });

  it("says that it cannot be undone right above its buttons, below a field and a refusal", () => {
    const { dialog } = question({
      field: <input aria-label="Reason" />,
      refusal: <p role="alert">This trip has ended.</p>,
    });
    const final = within(dialog).getByText("This cannot be undone.");
    const order = [
      within(dialog).getByText("TRL-01 stays coupled to it."),
      within(dialog).getByLabelText("Reason"),
      within(dialog).getByRole("alert"),
      final,
      button("Keep it going"),
      button("End trip"),
    ];
    for (const [i, part] of order.slice(1).entries()) {
      expect(order[i].compareDocumentPosition(part)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
    expect(final).toHaveProperty("tagName", "STRONG");
    expect(final.closest(".tr-dialog__body")).toBeNull();
  });

  it("does not say so of an act that can be put right", () => {
    const { dialog } = question({ cannotBeUndone: false });
    expect(dialog).not.toHaveTextContent("undone");
    expect(dialog).toHaveAccessibleDescription("TRL-01 stays coupled to it.");
  });

  it("starts with its title and shows red only on the act that destroys something", () => {
    const { dialog } = question({ tone: "danger" });
    expect(dialog.firstElementChild).toBe(screen.getByRole("heading"));
    expect(button("End trip")).toHaveClass("tr-btn--danger");
  });

  it("keeps the words that it opened with, follows what is typed, and opens again with the newest", async () => {
    const user = userEvent.setup();
    function Harness({ truck }: { truck: string }) {
      const [open, setOpen] = useState(true);
      const [reason, setReason] = useState("");
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Ask again
          </button>
          <ConfirmDialog
            open={open}
            title={`End the trip of ${truck}?`}
            action="End trip"
            keep="Keep it going"
            cannotBeUndone
            busy={false}
            onConfirm={() => undefined}
            onClose={() => setOpen(false)}
            returnTo={{ current: null }}
            field={
              <input
                aria-label="Reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            }
          >
            <p>{truck} goes home.</p>
          </ConfirmDialog>
        </>
      );
    }
    const { rerender } = render(<Harness truck="TRK-01" />);
    const dialog = screen.getByRole("dialog");
    rerender(<Harness truck="TRK-02" />);
    await user.type(screen.getByLabelText("Reason"), "Done");
    expect(dialog).toHaveAccessibleName("End the trip of TRK-01?");
    expect(dialog).toHaveTextContent("TRK-01 goes home.");
    expect(screen.getByLabelText("Reason")).toHaveValue("Done");

    await user.click(button("Keep it going"));
    await user.click(button("Ask again"));
    expect(screen.getByRole("dialog")).toHaveAccessibleName("End the trip of TRK-02?");
    expect(screen.getByRole("dialog")).toHaveTextContent("TRK-02 goes home.");
  });

  it.each([...WAYS_OUT, ["the backdrop", pressBackdrop] as const])(
    "does nothing on %s while it is busy",
    async (_, leave) => {
      const { onClose, dialog } = question({ busy: true });
      await leave(userEvent.setup());
      expect(onClose).not.toHaveBeenCalled();
      expect(dialog).toBeInTheDocument();
    },
  );

  it("shows both ways out as dead while it saves, and keeps focus inside", async () => {
    const user = userEvent.setup();
    question({ busy: true });
    expect(button("Keep it going")).toBeDisabled();
    expect(button("Close")).toBeDisabled();
    await user.click(button("End trip"));
    for (let press = 0; press < 3; press++) {
      expect(button("End trip")).toHaveFocus();
      await user.tab();
    }
  });

  it.each(WAYS_OUT)("closes on %s and changes nothing", async (_, leave) => {
    const { onClose, onConfirm } = question();
    await leave(userEvent.setup());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("stays open on a press beside it, which could lose a typed reason", async () => {
    const { onClose } = question();
    await pressBackdrop(userEvent.setup());
    expect(onClose).not.toHaveBeenCalled();
  });

  it("is not answered by a second Enter", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    function Harness() {
      const [open, setOpen] = useState(false);
      const opener = useRef<HTMLButtonElement>(null);
      return (
        <>
          <button type="button" ref={opener} onClick={() => setOpen(true)}>
            End trip
          </button>
          <ConfirmDialog
            open={open}
            title="End the trip of TRK-01?"
            action="End it"
            keep="Keep it going"
            cannotBeUndone
            busy={false}
            onConfirm={onConfirm}
            onClose={() => setOpen(false)}
            returnTo={opener}
          >
            <p>TRL-01 stays coupled to it.</p>
          </ConfirmDialog>
        </>
      );
    }
    render(<Harness />);
    button("End trip").focus();
    await user.keyboard("{Enter}");
    await user.keyboard("{Enter}");
    expect(screen.getByRole("dialog")).toHaveFocus();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("is not answered by the second half of the double click that opened it", () => {
    const { onConfirm } = question();
    fireEvent.click(button("End trip"), { detail: 2 });
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(button("End trip"), { detail: 1 });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("sends once on a double press, and says a refusal inside itself while it stays open", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    function Harness() {
      const [phase, setPhase] = useState<"asking" | "busy" | "refused">("asking");
      return (
        <>
          <ConfirmDialog
            open
            title="End the trip of TRK-01?"
            action="End trip"
            keep="Keep it going"
            cannotBeUndone
            busy={phase === "busy"}
            refusal={phase === "refused" ? <p role="alert">This trip has ended.</p> : null}
            onConfirm={() => {
              onConfirm();
              setPhase("busy");
            }}
            onClose={() => undefined}
            returnTo={{ current: null }}
          >
            <p>TRL-01 stays coupled to it.</p>
          </ConfirmDialog>
          <button type="button" onClick={() => setPhase("refused")}>
            The server refuses
          </button>
        </>
      );
    }
    render(<Harness />);
    await user.dblClick(button("End trip"));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(button("End trip")).toHaveAttribute("aria-busy", "true");
    expect(button("End trip")).toHaveFocus();

    await user.click(button("The server refuses"));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("alert")).toHaveTextContent("This trip has ended.");
    await user.click(button("End trip"));
    expect(onConfirm).toHaveBeenCalledTimes(2);

    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(within(dialog).getByText("This trip has ended.")).not.toBeVisible();
  });

  it("brings a refusal and the buttons under it into sight, and moves nothing when it opens or while a reason is typed", async () => {
    const shown = vi.spyOn(Element.prototype, "scrollIntoView");
    const user = userEvent.setup();
    function Harness({ busy, refused }: { busy: boolean; refused: boolean }) {
      const [reason, setReason] = useState("");
      return (
        <ConfirmDialog
          open
          title="End the trip of TRK-01?"
          action="End trip"
          keep="Keep it going"
          cannotBeUndone
          busy={busy}
          refusal={refused ? <p role="alert">This trip has ended.</p> : null}
          onConfirm={() => undefined}
          onClose={() => undefined}
          returnTo={{ current: null }}
          field={
            <input
              aria-label="Reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          }
        >
          <p>TRL-01 stays coupled to it.</p>
        </ConfirmDialog>
      );
    }
    const { rerender } = render(<Harness busy={false} refused={false} />);
    rerender(<Harness busy refused={false} />);
    expect(shown).not.toHaveBeenCalled();

    rerender(<Harness busy={false} refused />);
    expect(shown.mock.contexts).toEqual([button("End trip").parentElement]);
    expect(button("End trip").parentElement).toContainElement(screen.getByRole("alert"));
    await user.type(screen.getByLabelText("Reason"), "Done");
    expect(shown).toHaveBeenCalledTimes(1);
    shown.mockRestore();
  });

  it("goes by Tab as the eye does: keep, then the act, then Close, with the refusal before them", async () => {
    const user = userEvent.setup();
    const { dialog } = question({ refusal: <p role="alert">This trip has ended.</p> });
    const said = within(dialog).getByRole("alert");
    for (const name of ["Keep it going", "End trip", "Close"]) {
      await user.tab();
      expect(button(name)).toHaveFocus();
      expect(said.compareDocumentPosition(button(name))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
  });

  it("gives focus back to the control it is told of, where the browser focused none", async () => {
    const user = userEvent.setup();
    function Harness() {
      const [open, setOpen] = useState(true);
      const opener = useRef<HTMLButtonElement>(null);
      return (
        <>
          <button type="button" ref={opener}>
            End trip
          </button>
          <ConfirmDialog
            open={open}
            title="End the trip of TRK-01?"
            action="End it"
            keep="Keep it going"
            cannotBeUndone
            busy={false}
            onConfirm={() => undefined}
            onClose={() => setOpen(false)}
            returnTo={opener}
          >
            <p>TRL-01 stays coupled to it.</p>
          </ConfirmDialog>
        </>
      );
    }
    render(<Harness />);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(button("End trip")).toHaveFocus();
  });
});
