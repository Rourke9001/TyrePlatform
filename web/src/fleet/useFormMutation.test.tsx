import { QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useState, type FormEvent } from "react";
import { describe, expect, it, vi } from "vitest";

import { useFormMutation } from "./useFormMutation";
import { ApiError, type ErrorCode } from "../api/apiError";
import { refusalMessage, type RefusalWording } from "../api/refusal";
import { deferred } from "../test/deferred";
import { testQueryClient } from "../test/fixtures";
import { readTheFirstPage } from "../test/readTheFirstPage";
import { withoutSignal } from "../test/withoutSignal";

const PROBE_WORDING: RefusalWording = {
  speakable: ["TY012"],
  forbidden: "You do not have permission to do that.",
  fallback: "That could not be saved. Try again, or call support if it keeps happening.",
};

function ProbeForm({ mutate }: { mutate: (vars: { value: string }) => Promise<{ id: string }> }) {
  const [seen, setSeen] = useState<string | null>(null);
  const m = useFormMutation({
    mutate,
    invalidate: [["probe"], ["probe2"]],
    onSuccess: (result) => setSeen(result.id),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    m.submit({ value: "x" });
  }

  return (
    <form onSubmit={submit}>
      <button type="submit" disabled={m.isPending}>
        {m.isPending ? "Saving…" : "Save"}
      </button>
      {m.error !== null && <p role="alert">{refusalMessage(m.error, PROBE_WORDING)}</p>}
      {seen && <p role="status">saved {seen}</p>}
    </form>
  );
}

function InvalidationProbe({ testId, queryKey }: { testId: string; queryKey: string }) {
  const queryClient = useQueryClient();
  const [, forceRender] = useState(0);
  useEffect(
    () => queryClient.getQueryCache().subscribe(() => forceRender((n) => n + 1)),
    [queryClient],
  );
  const state = queryClient.getQueryState([queryKey]);
  return <p data-testid={testId}>{String(state?.isInvalidated ?? false)}</p>;
}

function renderProbe(
  mutate: (vars: { value: string }) => Promise<{ id: string }>,
  client = testQueryClient(),
) {
  client.setQueryData(["probe"], { seeded: true });
  client.setQueryData(["probe2"], { seeded: true });
  return render(
    <QueryClientProvider client={client}>
      <ProbeForm mutate={mutate} />
      <InvalidationProbe testId="invalidated" queryKey="probe" />
      <InvalidationProbe testId="invalidated2" queryKey="probe2" />
    </QueryClientProvider>,
  );
}

function VoidProbeForm({ mutate }: { mutate: (vars: { value: string }) => Promise<void> }) {
  const m = useFormMutation<{ value: string }, void>({
    mutate,
    invalidate: [],
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    m.submit({ value: "x" });
  }

  return (
    <form onSubmit={submit}>
      <button type="submit" disabled={m.isPending}>
        {m.isPending ? "Saving…" : "Save"}
      </button>
      <p data-testid="success">{String(m.isSuccess)}</p>
      <p data-testid="result">{String(m.result)}</p>
      {m.error !== null && <p role="alert">{refusalMessage(m.error, PROBE_WORDING)}</p>}
    </form>
  );
}

function renderVoidProbe(mutate: (vars: { value: string }) => Promise<void>) {
  const client = testQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <VoidProbeForm mutate={mutate} />
    </QueryClientProvider>,
  );
}

describe("useFormMutation", () => {
  it("disables the button while the mutation is pending", async () => {
    const { promise, resolve } = deferred<{ id: string }>();
    renderProbe(() => promise);

    await userEvent.click(screen.getByRole("button", { name: /save/i }));

    expect(screen.getByRole("button", { name: /saving/i })).toBeDisabled();

    resolve({ id: "p1" });
    await screen.findByText(/saved p1/i);
  });

  it("invalidates every given key and calls onSuccess on success", async () => {
    renderProbe(() => Promise.resolve({ id: "p1" }));

    await userEvent.click(screen.getByRole("button", { name: /save/i }));

    await screen.findByText(/saved p1/i);
    await waitFor(() => expect(screen.getByTestId("invalidated")).toHaveTextContent("true"));
    expect(screen.getByTestId("invalidated2")).toHaveTextContent("true");
  });

  it("has the first page and the exceptions counted again after every save, and after no refusal", async () => {
    const client = testQueryClient();
    const { stillFresh } = readTheFirstPage(client);
    const answers = [
      () => Promise.reject(new ApiError(422, "no", "TY012")),
      () => Promise.resolve({ id: "p1" }),
    ];
    renderProbe(() => answers.shift()!(), client);
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    await screen.findByRole("alert");
    expect(stillFresh()).toHaveLength(4);
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    await screen.findByText(/saved p1/i);
    expect(stillFresh()).toEqual([]);
  });

  it("renders a refusal through refusalMessage", async () => {
    renderProbe(() =>
      Promise.reject(new ApiError(422, "value is not one this fleet allows", "TY012")),
    );

    await userEvent.click(screen.getByRole("button", { name: /save/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/value is not one this fleet/i);
  });

  it("falls back to the wording's generic message for an unrecognised refusal code", async () => {
    renderProbe(() => Promise.reject(new ApiError(500, "unrecognised", "boom" as ErrorCode)));

    await userEvent.click(screen.getByRole("button", { name: /save/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).not.toHaveTextContent(/unrecognised/i);
    expect(alert).toHaveTextContent(/could not be saved/i);
  });

  it("fires one request for two submits inside one pending window", async () => {
    const { promise, resolve } = deferred<{ id: string }>();
    const mutate = vi.fn(() => promise);
    const { container } = renderProbe(mutate);

    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    expect(mutate).toHaveBeenCalledTimes(1);

    const form = container.querySelector("form");
    if (!form) throw new Error("form not found");
    fireEvent.submit(form);

    resolve({ id: "p1" });
    await screen.findByText(/saved p1/i);

    expect(mutate).toHaveBeenCalledTimes(1);
  });

  it("fails at once without signal, and sends nothing when the signal returns", async () => {
    const mutate = vi.fn(() => Promise.reject<{ id: string }>(new TypeError("Failed to fetch")));
    renderProbe(mutate);

    await withoutSignal(async () => {
      await userEvent.click(screen.getByRole("button", { name: /save/i }));
      expect(await screen.findByRole("alert")).toHaveTextContent(/could not be saved/i);
    });
    expect(mutate).toHaveBeenCalledTimes(1);

    mutate.mockResolvedValue({ id: "p1" });
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText(/saved p1/i);
    expect(mutate).toHaveBeenCalledTimes(2);
  });

  it("marks isSuccess true and keeps result null for a void mutation", async () => {
    renderVoidProbe(() => Promise.resolve());

    await userEvent.click(screen.getByRole("button", { name: /save/i }));

    await waitFor(() => expect(screen.getByTestId("success")).toHaveTextContent("true"));
    expect(screen.getByTestId("result")).toHaveTextContent("null");
  });

  it("keeps isSuccess false while a fresh submit is pending after an earlier error", async () => {
    const { promise, resolve } = deferred<void>();
    const mutate = vi
      .fn<(vars: { value: string }) => Promise<void>>()
      .mockRejectedValueOnce(new ApiError(500, "boom", "internal"))
      .mockReturnValueOnce(promise);
    renderVoidProbe(mutate);

    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    await screen.findByRole("alert");
    expect(screen.getByTestId("success")).toHaveTextContent("false");

    await userEvent.click(screen.getByRole("button", { name: /save/i }));

    expect(screen.getByRole("button", { name: /saving/i })).toBeDisabled();
    expect(screen.getByTestId("success")).toHaveTextContent("false");

    resolve();
    await waitFor(() => expect(screen.getByTestId("success")).toHaveTextContent("true"));
  });
});
