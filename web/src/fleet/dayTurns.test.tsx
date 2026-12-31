import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  openFitment,
  registerTyre,
  renderWithActor,
  requestedUrl,
  respond,
  unit,
  unitPosition,
} from "../test/fixtures";
import { ReturnToStockButton } from "./tyres/ReturnToStockButton";
import { TransferForm } from "./tyres/TransferForm";
import { PositionPanel } from "./unit/PositionPanel";
import { RotateForm } from "./unit/RotateForm";

const EVENING = Date.UTC(2026, 11, 10, 21, 50);
const NEXT_DAY = 11 * 60_000;

const empty = unitPosition({ id: "p1", code: "POS1" });
const fitted = unitPosition({ id: "p2", code: "POS2", fitment: openFitment() });
const truck = unit({ hasOdometer: true, positions: [empty, fitted] });
const tyre = registerTyre({ id: "t7", displayCode: "TY007", depotId: "d1" });
const depots = [
  { id: "d1", name: "Johannesburg", type: "DEPOT" },
  { id: "d2", name: "Durban", type: "DEPOT" },
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(EVENING);
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const url = requestedUrl(input);
      if (url.startsWith("/api/tyres")) return Promise.resolve(respond(200, { tyres: [tyre] }));
      if (url.startsWith("/api/depots")) return Promise.resolve(respond(200, depots));
      return Promise.resolve(respond(200, []));
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const press = (role: "button" | "checkbox", name: string) => async () =>
  userEvent.click(await screen.findByRole(role, { name }));
const pick = (label: string, option: string) => async () => {
  await screen.findByRole("option", { name: option });
  await userEvent.selectOptions(screen.getByLabelText(label), option);
};
const typed = () =>
  [...document.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input, select")].map(
    (field) => [field.id, field.value, field instanceof HTMLInputElement && field.checked],
  );

const forms: [string, ReactElement, (() => Promise<void>)[]][] = [
  ["Fit", <PositionPanel key="f" unit={truck} position={empty} />, [pick("Tyre", "TY007")]],
  ["Take off", <PositionPanel key="o" unit={truck} position={fitted} />, []],
  ["Rotate", <RotateForm key="r" unit={truck} />, [press("checkbox", "Rotate POS2")]],
  [
    "Transfer",
    <TransferForm key="t" tyre={tyre} />,
    [press("button", "Transfer"), pick("Destination for TY007", "Durban")],
  ],
  ["Return to stock", <ReturnToStockButton key="s" tyre={tyre} tenantKey="tenant-a" />, []],
];

it.each(
  forms.flatMap(([name, form, steps]) => [
    { name, chosen: "2026-12-09", form, steps },
    { name, chosen: "", form, steps },
  ]),
)(
  "$name keeps everything that was typed when the day turns, with the day $chosen",
  async ({ form, steps, chosen }) => {
    renderWithActor(form, { capabilities: ["ManageAssets", "ViewFleet"], withRouter: true });
    for (const step of steps) await step();
    const box = await screen.findByLabelText("Occurred on");
    if (chosen !== "") {
      fireEvent.change(box, { target: { value: chosen } });
      await userEvent.type(screen.getByLabelText("Why it is recorded late"), "slip came late");
    }
    for (const field of screen.queryAllByLabelText(/^(Odometer|Tread)/)) {
      await userEvent.type(field, "12");
    }
    await waitFor(() => expect(box).toHaveAttribute("max", "2026-12-10"));
    const before = typed();
    act(() => {
      vi.advanceTimersByTime(NEXT_DAY);
    });
    expect(screen.getByLabelText("Occurred on")).toHaveAttribute("max", "2026-12-11");
    expect(typed()).toEqual(before);
  },
);
