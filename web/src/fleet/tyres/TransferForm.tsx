import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useRef, useState } from "react";

import { ApiError } from "../../api/apiError";
import { getDevTenantId } from "../../api/devTenant";
import { transferTyre, type Tyre } from "../../api/tyres";
import type { Depot } from "../../api/units";
import type { RefusalWording } from "../../api/refusal";
import { Load } from "../../office/Load";
import { theDepots } from "../../office/reads";
import { useTenantToday } from "../../time/tenantTime";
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
  onSuccess,
}: {
  tyre: Tyre;
  onSuccess?: (depotName: string) => void;
}) {
  const tenantKey = getDevTenantId() ?? "default";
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

  function submit(e: FormEvent, chosen: Depot | undefined) {
    e.preventDefault();
    if (chosen === undefined || transfer.isPending) return;
    const occurred = occurredOnBody(day, why, today);
    if ("missingReason" in occurred) {
      setRefused(WHY_REQUIRED);
      return;
    }
    setRefused("");
    const body: TransferBody = { toDepotId: chosen.id, ...occurred.body };
    setSentIn(opening);
    transfer.submit({ body, depotName: chosen.name });
  }

  return (
    <div ref={here}>
      <Button ref={toggle} aria-expanded={open} onClick={toggleOpen}>
        Transfer
      </Button>

      {open && (
        <Load of={theDepots()} beside>
          {(depots) => {
            if (depots === null) return null;
            const choices = depots.filter(
              (d) => (d.type === "DEPOT" || d.type === "STORE") && d.id !== tyre.depotId,
            );
            if (choices.length === 0) {
              return (
                <p role="status" className="fleet-note">
                  No other depot or store to transfer to.
                </p>
              );
            }
            const chosen = choices.find((d) => d.id === depotId);
            return (
              <form onSubmit={(e) => submit(e, chosen)} className="fleet-row-form">
                <Select
                  aria-label={`Destination for ${tyre.displayCode}`}
                  value={chosen?.id ?? ""}
                  onChange={(e) => setDepotId(e.target.value)}
                  options={[
                    { value: "", label: "Choose…" },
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
            );
          }}
        </Load>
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
