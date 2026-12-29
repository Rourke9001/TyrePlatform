import type { TyreCatalogue } from "../api/catalogue";
import { currencyName, moneyText } from "../api/money";
import type { ConsentCurrent, FleetSettingsBody } from "../api/settings";
import { Load } from "../office/Load";
import { theFleetSettings } from "../office/reads";
import { useTenantDate } from "../time/tenantTime";
import { Card } from "../ui/Card";
import { EmptyState } from "../ui/EmptyState";
import { CoinsIcon } from "../ui/icons/Coins";
import { GaugeIcon } from "../ui/icons/Gauge";
import { TyreIcon } from "../ui/icons/Tyre";
import { KeyValue } from "../ui/KeyValue";
import { PageHeader } from "../ui/PageHeader";
import { TableScroll } from "../ui/DataTable";
import { unitLabels } from "../units/units";
import {
  CONSENT_PURPOSES,
  consentPurposeLabel,
  consentStateLabel,
  lineageLabel,
  photoRequirementLabel,
  thresholdScopeLabel,
} from "../domain/vocabulary";
import { formatCount, formatMm } from "../format/numbers";
import "../fleet/fleet.css";

function consentRows(
  recorded: ConsentCurrent[],
): { purpose: string; row: ConsentCurrent | null }[] {
  const byPurpose = new Map(recorded.map((c) => [c.purpose, c]));
  const unknown = recorded.map((c) => c.purpose).filter((p) => !CONSENT_PURPOSES.includes(p));
  return [...CONSENT_PURPOSES, ...unknown].map((purpose) => ({
    purpose,
    row: byPurpose.get(purpose) ?? null,
  }));
}

function Fleet({ body }: { body: FleetSettingsBody }) {
  const asDate = useTenantDate();
  const units = unitLabels(body.fleet.pressureUnit, body.fleet.distanceUnit);
  return (
    <Card title="Fleet">
      <KeyValue
        maxColumns={3}
        items={[
          { label: "Timezone", value: body.fleet.timezone },
          { label: "Currency", value: currencyName(body.fleet.currency) },
          { label: "Pressure", value: units.pressure },
          { label: "Distance", value: units.distance },
          {
            label: "History",
            value:
              body.fleet.historyHorizon === null
                ? "No imported history"
                : `Live capture from ${asDate(body.fleet.historyHorizon)}`,
          },
        ]}
      />
    </Card>
  );
}

function Thresholds({ body }: { body: FleetSettingsBody }) {
  const asDate = useTenantDate();
  return (
    <Card title="Tread thresholds" padding="none">
      {body.thresholds.length === 0 ? (
        <EmptyState kind="nothing yet" icon={GaugeIcon} title="No tread thresholds are in force." />
      ) : (
        <TableScroll label="Tread thresholds table">
          <table className="fleet-table">
            <thead>
              <tr>
                <th scope="col">Scope</th>
                <th scope="col" data-align="right">
                  Removal threshold
                </th>
                <th scope="col" data-align="right">
                  Warning threshold
                </th>
                <th scope="col">Retreads</th>
                <th scope="col">In force since</th>
              </tr>
            </thead>
            <tbody>
              {body.thresholds.map((t) => {
                const scope = thresholdScopeLabel(t.operatingGroupName, t.axleClass);
                return (
                  <tr key={scope}>
                    <th scope="row">{scope}</th>
                    <td data-align="right" data-mono="true">
                      {formatMm(t.removalThresholdMm)}
                    </td>
                    <td data-align="right" data-mono="true">
                      {t.warningThresholdMm === null ? "Not set" : formatMm(t.warningThresholdMm)}
                    </td>
                    <td>
                      {t.retreadsPermitted ? `${String(t.maxRetreads)} allowed` : "Not permitted"}
                    </td>
                    <td data-nowrap="true">
                      {t.effectiveFrom === null ? "From the start" : asDate(t.effectiveFrom)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableScroll>
      )}
    </Card>
  );
}

function Photos({ body }: { body: FleetSettingsBody }) {
  const { requirement, maxPerPosition } = body.photos;
  return (
    <Card title="Photographs">
      <KeyValue
        maxColumns={2}
        items={[
          {
            label: "Requirement",
            value: requirement === null ? "Not set" : photoRequirementLabel(requirement),
          },
          {
            label: "Most per tyre",
            value: maxPerPosition === null ? "Not set" : `${formatCount(maxPerPosition)} per tyre`,
          },
        ]}
      />
    </Card>
  );
}

function Consent({ body }: { body: FleetSettingsBody }) {
  const asDate = useTenantDate();
  return (
    <Card title="Consent" padding="none">
      <TableScroll label="Consent table">
        <table className="fleet-table">
          <thead>
            <tr>
              <th scope="col">Purpose</th>
              <th scope="col">State</th>
              <th scope="col">Notice version</th>
              <th scope="col">Given</th>
            </tr>
          </thead>
          <tbody>
            {consentRows(body.consent).map(({ purpose, row }) => (
              <tr key={purpose}>
                <th scope="row">{consentPurposeLabel(purpose)}</th>
                <td>{consentStateLabel(row === null ? null : row.granted)}</td>
                <td data-mono="true">{row === null ? "None" : row.noticeVersion}</td>
                <td data-nowrap="true">{row === null ? "None" : asDate(row.givenAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    </Card>
  );
}

function PriceList({ body }: { body: FleetSettingsBody }) {
  const asDate = useTenantDate();
  return (
    <Card title="Price list" padding="none">
      {body.priceList.length === 0 ? (
        <EmptyState
          kind="nothing yet"
          icon={CoinsIcon}
          title="No price list entries are in force."
        />
      ) : (
        <TableScroll label="Price list table">
          <table className="fleet-table">
            <thead>
              <tr>
                <th scope="col">Size</th>
                <th scope="col">Brand</th>
                <th scope="col" data-align="right">
                  Typical price
                </th>
                <th scope="col">Effective from</th>
              </tr>
            </thead>
            <tbody>
              {body.priceList.map((p) => (
                <tr key={`${p.sizeName}:${p.brandName ?? ""}`}>
                  <th scope="row" data-mono="true">
                    {p.sizeName}
                  </th>
                  <td>{p.brandName ?? "Any brand"}</td>
                  <td data-align="right" data-mono="true">
                    {moneyText(p.typicalPrice, body.moneyVisible, body.fleet.currency)}
                  </td>
                  <td data-nowrap="true">{asDate(p.effectiveFrom)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
    </Card>
  );
}

function CatalogueList({
  title,
  rows,
}: {
  title: string;
  rows: { id: string; name: string; platformCatalogueId: string | null }[];
}) {
  if (rows.length === 0) return null;
  return (
    <TableScroll label={`${title} table`}>
      <table className="fleet-table">
        <caption>{title}</caption>
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Lineage</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <th scope="row">{r.name}</th>
              <td>{lineageLabel(r.platformCatalogueId)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}

function Catalogue({ catalogue }: { catalogue: TyreCatalogue }) {
  const empty = catalogue.sizes.length + catalogue.brands.length + catalogue.patterns.length === 0;
  return (
    <Card title="Catalogue" padding="none">
      {empty ? (
        <EmptyState kind="nothing yet" icon={TyreIcon} title="This fleet has no catalogue yet." />
      ) : (
        <>
          <CatalogueList title="Sizes" rows={catalogue.sizes} />
          <CatalogueList title="Brands" rows={catalogue.brands} />
          <CatalogueList title="Patterns" rows={catalogue.patterns} />
        </>
      )}
    </Card>
  );
}

export function FleetSettings() {
  return (
    <section aria-labelledby="fleet-settings-heading" className="fleet-page tr-stack">
      <PageHeader title="Fleet settings" headingId="fleet-settings-heading" />
      <Load of={theFleetSettings()}>
        {(body) => (
          <>
            <Fleet body={body} />
            <Thresholds body={body} />
            <Photos body={body} />
            <Consent body={body} />
            <PriceList body={body} />
            <Catalogue catalogue={body.catalogue} />
          </>
        )}
      </Load>
    </section>
  );
}
