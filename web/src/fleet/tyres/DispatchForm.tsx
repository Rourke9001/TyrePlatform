import { type FormEvent, useState } from "react";

import { getDevTenantId } from "../../api/devTenant";
import { DESTINATIONS, dispatchTyre, type Destination, type Tyre } from "../../api/tyres";
import type { RefusalWording } from "../../api/refusal";
import type { Depot } from "../../api/units";
import { Load } from "../../office/Load";
import { theDepotsOf } from "../../office/reads";
import { boxSays } from "../../office/words";
import { Button } from "../../ui/Button";
import { Select } from "../../ui/Select";
import { TextInput } from "../../ui/TextInput";
import { RefusalAlert } from "../RefusalAlert";
import { retreadJobsKey, tyresKey } from "../unit/queryKeys";
import { useFormMutation } from "../useFormMutation";

const DISPATCH_WORDING: RefusalWording = {
  speakable: ["TY012", "TY014", "TY015"],
  forbidden: "You do not have permission to dispatch a tyre.",
  fallback: "The tyre could not be dispatched. Try again, or call support if it keeps happening.",
};

export function DispatchForm({
  tyre,
  onSuccess,
}: {
  tyre: Tyre;
  onSuccess?: (destination: Destination) => void;
}) {
  const tenantKey = getDevTenantId() ?? "default";
  const [destination, setDestination] = useState<Destination | "">("");
  const [depotId, setDepotId] = useState("");
  const [sentOn, setSentOn] = useState("");

  const depotType = DESTINATIONS.find((d) => d.value === destination)?.depotType;

  const dispatch = useFormMutation({
    mutate: async (vars: { destination: Destination; depotId: string; sentOn?: string }) => {
      await dispatchTyre(tyre.id, vars);
      return vars.destination;
    },
    invalidate: [tyresKey(tenantKey), retreadJobsKey(tenantKey)],
    onSuccess: (sentTo) => {
      onSuccess?.(sentTo);
      setDestination("");
      setDepotId("");
      setSentOn("");
    },
  });

  function submit(e: FormEvent, depot: Depot | undefined) {
    e.preventDefault();
    if (destination === "" || depot === undefined) return;
    dispatch.submit({
      destination,
      depotId: depot.id,
      sentOn: sentOn === "" ? undefined : sentOn,
    });
  }

  const form = (depot: Depot | undefined) => (
    <form onSubmit={(e) => submit(e, depot)} className="fleet-row-form">
      <div role="radiogroup" aria-label="Destination" className="fleet-choices">
        {DESTINATIONS.map((d) => (
          <label key={d.value}>
            <input
              type="radio"
              name={`destination-${tyre.id}`}
              value={d.value}
              checked={destination === d.value}
              onChange={() => {
                setDestination(d.value);
                setDepotId("");
              }}
            />
            {d.label}
          </label>
        ))}
      </div>

      {depotType !== undefined && (
        <Load of={theDepotsOf(depotType)} beside quietWhileLoading>
          {(depots, { loading }) => (
            <Select
              aria-label={`Depot for ${tyre.displayCode}`}
              value={depot?.id ?? ""}
              onChange={(e) => setDepotId(e.target.value)}
              options={[
                { value: "", label: boxSays(loading) },
                ...(depots ?? []).map((d) => ({ value: d.id, label: d.name })),
              ]}
            />
          )}
        </Load>
      )}

      <TextInput
        aria-label="Sent on"
        type="date"
        value={sentOn}
        onChange={(e) => setSentOn(e.target.value)}
      />

      <Button type="submit" disabled={depot === undefined || dispatch.isPending}>
        {dispatch.isPending ? "Dispatching…" : "Dispatch"}
      </Button>

      <RefusalAlert error={dispatch.error} wording={DISPATCH_WORDING} />
    </form>
  );

  return (
    <Load of={theDepotsOf(depotType)} beside quietWhileLoading>
      {(depots) => form(depots?.find((d) => d.id === depotId))}
    </Load>
  );
}
