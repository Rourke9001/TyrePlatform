import { useQuery } from "@tanstack/react-query";

import { getDevTenantId } from "../../api/devTenant";
import { fetchDrivers } from "../../api/trips";
import { Button } from "../../ui/Button";
import { Field } from "../../ui/Field";
import { Select } from "../../ui/Select";
import { driversKey } from "./queryKeys";

export function DriverPicker({
  id,
  label,
  value,
  onChange,
  placeholder,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (userId: string) => void;
  placeholder: string;
}) {
  const tenantKey = getDevTenantId() ?? "default";
  const drivers = useQuery({ queryKey: driversKey(tenantKey), queryFn: fetchDrivers });

  return (
    <>
      <Field label={label}>
        <Select
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          options={[
            { value: "", label: placeholder },
            ...(drivers.data ?? []).map((d) => ({
              value: d.userId,
              label: `${d.displayName}${d.onTrip ? `, on the trip with ${d.onTrip.fleetNumber}` : ""}`,
            })),
          ]}
        />
      </Field>
      {drivers.isError && (
        <>
          <p role="alert">The driver list could not be loaded.</p>
          <Button onClick={() => void drivers.refetch()}>Retry</Button>
        </>
      )}
    </>
  );
}
