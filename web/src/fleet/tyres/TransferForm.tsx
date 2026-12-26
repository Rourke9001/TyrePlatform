import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useRef, useState } from "react";

import { ApiError } from "../../api/apiError";
import { transferTyre, type Tyre } from "../../api/tyres";
import { fetchDepots } from "../../api/units";
import type { RefusalWording } from "../../api/refusal";
import { useTenantToday } from "../../time/tenantTime";
import { Banner } from "../../ui/Banner";
import { Button } from "../../ui/Button";
import { Select } from "../../ui/Select";
import { OccurredOnFields } from "../OccurredOnFields";
import { askWhy, occurredOnBody, WHY_REQUIRED } from "../occurredOn";
import { RefusalAlert } from "../RefusalAlert";
import { depotsKey, tyresKey } from "../unit/queryKeys";
import { useFormMutation } from "../useFormMutation";

const TRANSFER_WORDING: RefusalWording = {
  speakable: ["TY012", "TY014", "TY040"],
  forbidden: "You do not have permission to transfer a tyre.",
  fallback: "The tyre could not be transferred. Try again, or call support if it keeps happening.",
};

function staleRow(err: unknown): err is ApiError {
  return (
    err instanceof ApiError && err.status === 422 && (err.code === "TY012" || err.code === "TY014")
  );
}

interface TransferBody {
  toDepotId: string;
  occurredOn?: string;
  backdateReason?: string;
}

export function TransferForm({
  tyre,
  tenantKey,
  onSuccess,
}: {
  tyre: Tyre;
  tenantKey: string;
  onSuccess?: (depotName: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [depotId, setDepotId] = useState("");
  const [day, setDay] = useState("");
  const [why, setWhy] = useState("");
  const [refused, setRefused] = useState("");
  const [opening, setOpening] = useState(0);
  const [sentIn, setSentIn] = useState(0);
  const toggle = useRef<HTMLButtonElement>(null);
  const here = useRef<HTMLDivElement>(null);
  const today = useTenantToday();
  const queryClient = useQueryClient();

  const depots = useQuery({
    queryKey: depotsKey(tenantKey),
    queryFn: () => fetchDepots(),
    enabled: open,
  });
  const choices = (depots.data ?? []).filter(
    (d) => (d.type === "DEPOT" || d.type === "STORE") && d.id !== tyre.depotId,
  );
  const chosen = choices.find((d) => d.id === depotId);

  const transfer = useFormMutation({
    mutate: async (vars: { body: TransferBody; depotName: string }) => {
      try {
        await transferTyre(tyre.id, vars.body);
      } catch (err) {
        if (staleRow(err) && err.code === "TY014") {
          void queryClient.invalidateQueries({ queryKey: tyresKey(tenantKey) });
          void queryClient.invalidateQueries({ queryKey: depotsKey(tenantKey) });
        }
        throw err;
      }
      return vars.depotName;
    },
    invalidate: [tyresKey(tenantKey)],
    onSuccess: (depotName) => {
      clear();
      setOpen(false);
      const active = document.activeElement;
      if (active === null || active === document.body || here.current?.contains(active)) {
        toggle.current?.focus();
      }
      onSuccess?.(depotName);
    },
  });

  function clear() {
    setDepotId("");
    setDay("");
    setWhy("");
    setRefused("");
  }

  function toggleOpen() {
    if (open) {
      if (staleRow(transfer.error) && transfer.error.code === "TY012") {
        void queryClient.invalidateQueries({ queryKey: tyresKey(tenantKey) });
      }
      clear();
      transfer.reset();
      setOpening(opening + 1);
    }
    setOpen(!open);
  }
  const answer = sentIn === opening ? transfer.error : null;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (chosen === undefined || transfer.isPending) return;
    const occurred = occurredOnBody(day, why, today);
    if (occurred === null) {
      setRefused(WHY_REQUIRED);
      return;
    }
    setRefused("");
    const body: TransferBody = { toDepotId: chosen.id };
    if (occurred.occurredOn !== undefined) body.occurredOn = occurred.occurredOn;
    if (occurred.why !== undefined) body.backdateReason = occurred.why;
    setSentIn(opening);
    transfer.submit({ body, depotName: chosen.name });
  }

  return (
    <div ref={here}>
      <Button ref={toggle} aria-expanded={open} onClick={toggleOpen}>
        Transfer
      </Button>

      {open && depots.isError && (
        <Banner
          tone="critical"
          title={<h2 className="fleet-banner-heading">Depots didn&apos;t load</h2>}
          action={<Button onClick={() => void depots.refetch()}>Retry</Button>}
        >
          The server could not be reached. Check your connection, then retry.
        </Banner>
      )}

      {open && depots.isSuccess && choices.length === 0 && (
        <p role="status" className="fleet-note">
          No other depot or store to transfer to.
        </p>
      )}

      {open && (depots.isPending || choices.length > 0) && !depots.isError && (
        <form onSubmit={submit} className="fleet-row-form">
          <Select
            aria-label={`Destination for ${tyre.displayCode}`}
            value={chosen?.id ?? ""}
            onChange={(e) => setDepotId(e.target.value)}
            options={[
              {
                value: "",
                label: depots.isPending ? "Loading…" : "Choose…",
                disabled: depots.isPending,
              },
              ...choices.map((d) => ({ value: d.id, label: d.name })),
            ]}
          />
          <OccurredOnFields
            idPrefix={`transfer-${tyre.id}`}
            day={day}
            onDay={setDay}
            why={why}
            onWhy={setWhy}
            today={today}
            ask={askWhy(day, today, answer)}
          />
          <Button type="submit" disabled={chosen === undefined || transfer.isPending}>
            {transfer.isPending ? "Transferring…" : "Transfer tyre"}
          </Button>
        </form>
      )}

      {open && (
        <>
          <RefusalAlert message={refused} />
          <RefusalAlert error={answer} wording={TRANSFER_WORDING} />
        </>
      )}
    </div>
  );
}
