import type { Driver } from "../../api/trips";
import { Load } from "../../office/Load";
import { theDrivers } from "../../office/reads";
import { boxSays } from "../../office/words";
import { Field } from "../../ui/Field";
import { Select } from "../../ui/Select";

interface DriverSelectProps {
  id: string;
  label: string;
  value: string;
  onChange: (userId: string) => void;
  placeholder: string;
}

export function DriverPicker(props: DriverSelectProps) {
  return (
    <Load of={theDrivers()} beside quietWhileLoading>
      {(drivers, { loading }) => (
        <DriverSelect
          {...props}
          placeholder={boxSays(loading, props.placeholder)}
          drivers={drivers ?? []}
        />
      )}
    </Load>
  );
}

export function DriverSelect({
  id,
  label,
  value,
  onChange,
  placeholder,
  drivers,
}: DriverSelectProps & { drivers: Driver[] }) {
  return (
    <Field label={label}>
      <Select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        options={[
          { value: "", label: placeholder },
          ...drivers.map((d) => ({
            value: d.userId,
            label: `${d.displayName}${d.onTrip ? `, on the trip with ${d.onTrip.fleetNumber}` : ""}`,
          })),
        ]}
      />
    </Field>
  );
}
