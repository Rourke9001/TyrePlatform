import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ConfigFailure } from "./ConfigFailure";
import { installThemeStyle } from "../theme/themeStyle";

describe("ConfigFailure", () => {
  it("says what failed and what to do", () => {
    render(<ConfigFailure onRetry={() => undefined} />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("The app could not load its settings.");
    expect(alert).toHaveTextContent("Check your signal, then try again.");
    expect(alert).toHaveTextContent("Inspections already on this phone are kept.");
    expect(alert).not.toContainElement(screen.getByRole("button", { name: "Try again" }));
  });

  it("retries once per press", async () => {
    const onRetry = vi.fn();
    render(<ConfigFailure onRetry={onRetry} />);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("says it is trying while a retry is in flight", () => {
    render(<ConfigFailure onRetry={() => undefined} busy />);
    const button = screen.getByRole("button", { name: "Trying…" });
    expect(button).toHaveAttribute("aria-disabled", "true");
  });

  it("renders on the installed token stylesheet", () => {
    document.documentElement.style.removeProperty("--target-min");
    installThemeStyle();
    render(<ConfigFailure onRetry={() => undefined} />);
    expect(document.getElementById("tread-tokens")).toBeInTheDocument();
    expect(getComputedStyle(document.documentElement).getPropertyValue("--target-min").trim()).toBe(
      "44px",
    );
    expect(document.documentElement.style.getPropertyValue("--target-min")).toBe("");
  });
});
