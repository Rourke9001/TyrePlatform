import { useCan } from "../../auth/actorContext";
import { PageHeader } from "../../ui/PageHeader";
import { ReportedDifferences } from "./ReportedDifferences";
import { RigForm } from "./RigForm";
import { RigList } from "./RigList";
import "../fleet.css";

export function RigsScreen() {
  const canAssign = useCan("ManageAssignments");

  return (
    <section aria-labelledby="rigs-heading" className="fleet-page tr-stack">
      <PageHeader title="Rigs" headingId="rigs-heading" />
      <ReportedDifferences />
      {canAssign && <RigForm />}
      <RigList />
    </section>
  );
}
