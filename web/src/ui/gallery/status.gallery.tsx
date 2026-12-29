import { severityLabel } from "../../domain/vocabulary";
import { Badge } from "../Badge";
import { Banner } from "../Banner";
import { Button } from "../Button";
import { EmptyState } from "../EmptyState";
import { TruckIcon } from "../icons/Truck";
import { TyreIcon } from "../icons/Tyre";
import { SeverityBadge } from "../SeverityBadge";
import { Skeleton } from "../Skeleton";
import { StatusBadge } from "../StatusBadge";
import type { GallerySection } from "./types";

export const section: GallerySection = {
  id: "status",
  title: "Status: badges, banners, empty and loading",
  render: () => (
    <div className="tr-stack">
      <div className="tr-cluster">
        <StatusBadge status="ok" label="OK" />
        <StatusBadge status="near" label="Check" />
        <StatusBadge status="limit" label="Report" />
        <StatusBadge status="unread" label="Not done" />
        <StatusBadge status="nospare" label="No spare" />
      </div>
      <div className="tr-cluster">
        <StatusBadge status="ok" label="OK" size="md" />
        <StatusBadge status="near" label="Check" size="md" />
        <StatusBadge status="limit" label="Report" size="md" />
      </div>
      <div className="tr-cluster">
        <SeverityBadge severity="critical" label={severityLabel("CRITICAL")} count={4} />
        <SeverityBadge severity="warning" label={severityLabel("WARNING")} count={12} />
        <SeverityBadge severity="info" label={severityLabel("INFO")} />
        <SeverityBadge severity="critical" label={severityLabel("CRITICAL")} size="md" />
      </div>
      <div className="tr-cluster">
        <Badge>Fitted</Badge>
        <Badge>In store</Badge>
        <Badge icon={TyreIcon}>Spare</Badge>
      </div>
      <Banner tone="critical" title="1 inspection needs the office">
        The server refused it. Open it to see why.
      </Banner>
      <Banner
        tone="warning"
        title="Held on this phone for 2 days"
        action={<Button size="md">Sync now</Button>}
      >
        It sends when the signal returns.
      </Banner>
      <Banner tone="info" title="Sandbox data">
        Every figure here is an example.
      </Banner>
      <Banner tone="success" title="Inspection sent" />
      <Banner
        title="Install this app"
        actionBelow
        action={
          <>
            <Button variant="secondary">Install</Button> <Button variant="ghost">No thanks</Button>
          </>
        }
      >
        It opens from your Home screen like any other app.
      </Banner>
      <EmptyState kind="nothing to do" title="No open exceptions" headingLevel={4}>
        Nothing in the fleet is outside its own policy.
      </EmptyState>
      <EmptyState
        kind="nothing yet"
        icon={TruckIcon}
        title="No units yet"
        headingLevel={4}
        action={<Button>Add a unit</Button>}
      />
      <EmptyState
        kind="nothing matches"
        hiding={["Critical", "Assigned to me"]}
        onClear={() => undefined}
        headingLevel={4}
      />
      <Skeleton />
    </div>
  ),
};
