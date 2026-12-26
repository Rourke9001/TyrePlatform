import type {
  AtRiskClass,
  DashboardBody,
  EstateRow,
  ForecastSummary,
  InflationBand,
  InflationCompliance,
  SpareRow,
  TreadBand,
} from "../api/dashboard";
import type { Money } from "../api/money";
import type { Band } from "../ui/BandChart";
import type { ProvenanceSegment } from "../ui/ProvenanceBar";
import {
  absenceLabel,
  bandRangeLabel,
  inflationBandLabel,
  judgedAtLabel,
  SEVERITY_CODES,
  severityLabel,
  treadSourceLabel,
  unavailableLabel,
} from "../domain/vocabulary";
import { formatCount, formatMm, formatPct, plural, pluralWord } from "../format/numbers";
import { formatTreadAge } from "../format/treadAge";
import { withDepot } from "./dashboardParams";

export interface MoneyFigure {
  value: Money | null;
  visible: boolean;
  summedOver?: { tyreCount: number; empty: string };
}

export type MoneyLine = { text: string } | { before: string; money: MoneyFigure; after: string };

type Tone = "default" | "critical" | "warning";

interface TileLink {
  to: string;
  label: string;
}

type Formatter = (at: string) => string;

export function dashboardLede(
  body: DashboardBody,
  timezone: string | undefined,
  formatInstant: Formatter,
): string {
  const parts = [`As at ${formatInstant(body.asAt)}`];
  if (timezone !== undefined) parts.push(timezone);
  if (body.scope.level === "DEPOTS") {
    parts.push(`across your ${plural(body.scope.depotCount, "depot", "depots")}`);
  }
  return parts.join(", ");
}

export function provenanceText(
  counts: Pick<
    AtRiskClass,
    "actualCount" | "estimatedOrAuditCount" | "auditCount" | "unvaluedCount"
  >,
): string {
  return `${formatCount(counts.actualCount)} at actual cost, ${formatCount(counts.estimatedOrAuditCount)} estimated or audit, of which ${formatCount(counts.auditCount)} audit; ${formatCount(counts.unvaluedCount)} unvalued`;
}

function atRiskLink(moneyVisible: boolean, depot: string | undefined): TileLink | undefined {
  return moneyVisible
    ? { to: withDepot("/at-risk", depot), label: "See the at-risk list" }
    : undefined;
}

export interface HeroView {
  figure: MoneyFigure;
  tone: "default" | "critical";
  qualifier: string;
  footnote: string;
  segments: ProvenanceSegment[];
  spare: MoneyLine;
  link?: TileLink;
}

export function heroView(
  body: Pick<DashboardBody, "valueAtRisk" | "belowThreshold" | "moneyVisible">,
  depot?: string,
): HeroView {
  const { valueAtRisk, belowThreshold, moneyVisible } = body;
  const { running, spare } = valueAtRisk;
  const spareTail = spare.unvaluedCount > 0 ? `, ${formatCount(spare.unvaluedCount)} unvalued` : "";
  return {
    figure: {
      value: running.casingValueAtRisk,
      visible: moneyVisible,
      summedOver: { tyreCount: running.tyreCount, empty: absenceLabel("noneAtRisk") },
    },
    tone:
      moneyVisible && running.tyreCount > 0 && running.casingValueAtRisk !== null
        ? "critical"
        : "default",
    qualifier: `from ${plural(belowThreshold.running, "running tyre", "running tyres")} at or below the removal threshold ${judgedAtLabel(belowThreshold.judgedAt)}`,
    footnote: provenanceText(running),
    segments: [
      { key: "actual", label: "Actual", count: running.actualCount },
      { key: "estimated", label: "Estimated or audit", count: running.estimatedOrAuditCount },
      { key: "unvalued", label: "Unvalued", count: running.unvaluedCount },
    ],
    spare:
      moneyVisible && spare.tyreCount === 0
        ? { text: absenceLabel("noSparesAtRisk") }
        : {
            before: "Spares: ",
            money: { value: spare.casingValueAtRisk, visible: moneyVisible },
            after: ` from ${plural(spare.tyreCount, "tyre", "tyres")}${spareTail}`,
          },
    link: atRiskLink(moneyVisible, depot),
  };
}

interface EstateTile {
  value: MoneyFigure;
  unvalued: string;
  segments: ProvenanceSegment[];
}

interface EstateView {
  judged: string;
  tread: EstateTile;
  casing: EstateTile;
  total: MoneyLine;
}

function estateView(estate: EstateRow, moneyVisible: boolean): EstateView {
  const money = (value: Money | null): MoneyFigure => ({
    value,
    visible: moneyVisible,
    summedOver: { tyreCount: estate.tyreCount, empty: absenceLabel("noTyres") },
  });
  const of = (count: number) =>
    `${formatCount(count)} of ${formatCount(estate.tyreCount)} unvalued`;
  const partial =
    estate.unvaluedCount > 0 || estate.casingUnvaluedCount > 0
      ? `; tread ${of(estate.unvaluedCount)}, casing ${of(estate.casingUnvaluedCount)}`
      : "";
  return {
    judged: judgedAtLabel(estate.judgedAt),
    tread: {
      value: money(estate.treadValue),
      unvalued: of(estate.unvaluedCount),
      segments: [
        { key: "actual", label: "Actual", count: estate.actualCount },
        { key: "estimated", label: "Estimated", count: estate.estimatedCount },
        { key: "unvalued", label: "Unvalued", count: estate.unvaluedCount },
      ],
    },
    casing: {
      value: money(estate.casingValue),
      unvalued: of(estate.casingUnvaluedCount),
      segments: [
        { key: "actual", label: "Actual", count: estate.casingActualCount },
        { key: "estimated", label: "Estimated", count: estate.casingEstimatedCount },
        { key: "audit", label: "Audit", count: estate.casingAuditCount },
        { key: "unvalued", label: "Unvalued", count: estate.casingUnvaluedCount },
      ],
    },
    total:
      moneyVisible && estate.tyreCount === 0
        ? { text: `${absenceLabel("noTyres")}.` }
        : {
            before: "",
            money: money(estate.totalValue),
            after: ` across ${plural(estate.tyreCount, "tyre", "tyres")} in total${partial}.`,
          },
  };
}

interface SeverityLine {
  code: string;
  text: string;
  to: string;
}

export interface TilesView {
  estate: EstateView;
  exceptions: {
    value: string;
    tone: Tone;
    detail: string;
    severities: SeverityLine[];
    judged: string;
    link: TileLink;
  };
  below: { value: string; tone: Tone; detail: string; judged: string; link?: TileLink };
  units: {
    judged: string;
    coverage: { value: string; detail: string };
    overdue: { value: string; tone: Tone };
    stale: { value: string; detail?: string; tone: Tone };
    rigs: { value: string; tone: Tone; link?: TileLink };
  };
}

export function tilesView(body: DashboardBody, depot?: string): TilesView {
  const { exceptions, belowThreshold, units, moneyVisible } = body;
  const known = SEVERITY_CODES.filter((s) => s in exceptions.bySeverity);
  const unknown = Object.keys(exceptions.bySeverity).filter((s) => !SEVERITY_CODES.includes(s));
  return {
    estate: estateView(body.estate, moneyVisible),
    exceptions: {
      value: formatCount(exceptions.open),
      tone: exceptions.urgent > 0 ? "critical" : "default",
      detail: `${plural(exceptions.urgent, "urgent", "urgent")}; ${plural(exceptions.rulesConfigured, "rule configured", "rules configured")}`,
      severities: known.concat(unknown).map((code) => ({
        code,
        text: `${severityLabel(code)} ${formatCount(exceptions.bySeverity[code])}`,
        to: withDepot(`/exceptions?severity=${encodeURIComponent(code)}`, depot),
      })),
      judged: judgedAtLabel(exceptions.judgedAt),
      link: { to: withDepot("/exceptions", depot), label: "See the list" },
    },
    below: {
      value: formatCount(belowThreshold.running),
      tone: belowThreshold.running > 0 ? "critical" : "default",
      detail: `${pluralWord(belowThreshold.running, "running position", "running positions")}; ${plural(belowThreshold.spare, "spare", "spares")} disclosed separately`,
      judged: judgedAtLabel(belowThreshold.judgedAt),
      link: atRiskLink(moneyVisible, depot),
    },
    units: {
      judged: judgedAtLabel(units.judgedAt),
      coverage: {
        value: `${formatCount(units.covered)} of ${formatCount(units.total)}`,
        detail: `${formatCount(units.scheduled)} scheduled, ${formatCount(units.unscheduled)} unscheduled`,
      },
      overdue: {
        value: formatCount(body.overdueTasks),
        tone: body.overdueTasks > 0 ? "warning" : "default",
      },
      stale: {
        value: formatCount(units.stale),
        detail:
          units.staleUnknown > 0
            ? `${formatCount(units.staleUnknown)} unknown, no staleness limit set`
            : undefined,
        tone: units.stale > 0 ? "warning" : "default",
      },
      rigs: {
        value: formatCount(body.pendingCompositionReports),
        tone: body.pendingCompositionReports > 0 ? "warning" : "default",
        link: depot ? undefined : { to: "/fleet/rigs", label: "See the rigs" },
      },
    },
  };
}

export interface InflationRow {
  key: string;
  band: string;
  readings: string;
  tyres: string;
  share: string;
  cold: string;
  hot: string;
  unknown: string;
}

export interface PanelsView {
  inflation: { judged: string; unavailable?: string; window?: string; rows: InflationRow[] };
  tread: { judged: string; bands: Band[] };
  forecast: { value: string; detail?: string; judged: string };
  wear: { value: string; detail?: string; judged: string; link: TileLink };
}

function windowLine(inflation: InflationCompliance, formatDate: Formatter): string | undefined {
  if (inflation.unavailable !== null) return undefined;
  const span = `${formatDate(inflation.from)} to ${formatDate(inflation.to)}. The end date is excluded.`;
  return inflation.windowDays === null
    ? `Chosen period: ${span}`
    : `Configured window: ${plural(inflation.windowDays, "day", "days")}, ${span}`;
}

function inflationRow(b: InflationBand): InflationRow {
  return {
    key: String(b.bandOrdinal),
    band: inflationBandLabel(b.bandKey),
    readings: formatCount(b.readingCount),
    tyres: formatCount(b.tyreCount),
    share:
      b.pctOfClassified === null ? absenceLabel("unclassifiedShare") : formatPct(b.pctOfClassified),
    cold: formatCount(b.coldCount),
    hot: formatCount(b.hotCount),
    unknown: formatCount(b.unknownCount),
  };
}

function treadBands(distribution: TreadBand[]): Band[] {
  return distribution.map((b) => ({
    label: bandRangeLabel(b.lowerMm, b.upperExclusiveMm),
    count: b.tyreCount,
    pctOfGroup: b.pctOfGroup,
  }));
}

function forecastValue(forecast: ForecastSummary): string {
  return forecast.unavailable === null
    ? formatCount(forecast.dueCount)
    : unavailableLabel(forecast.unavailable, false);
}

export function panelsView(
  body: DashboardBody,
  depot: string | undefined,
  canClearDepotFilter: boolean,
  formatDate: Formatter,
): PanelsView {
  const { inflationCompliance: inflation, removalForecast, irregularWear } = body;
  return {
    inflation: {
      judged: judgedAtLabel(inflation.judgedAt),
      unavailable:
        inflation.unavailable === null
          ? undefined
          : unavailableLabel(inflation.unavailable, canClearDepotFilter),
      window: windowLine(inflation, formatDate),
      rows: inflation.bands.map(inflationRow),
    },
    tread: {
      judged: judgedAtLabel(body.treadJudgedAt),
      bands: treadBands(body.treadDistribution),
    },
    forecast: {
      value: forecastValue(removalForecast),
      detail:
        removalForecast.horizonDays === null
          ? undefined
          : `within ${plural(removalForecast.horizonDays, "day", "days")} of ${formatDate(removalForecast.from)}`,
      judged: judgedAtLabel(removalForecast.judgedAt),
    },
    wear: {
      value:
        irregularWear.spreadWarnMm === null
          ? absenceLabel("noSpreadConfigured")
          : formatCount(irregularWear.running),
      detail:
        irregularWear.spreadWarnMm === null
          ? undefined
          : `${pluralWord(irregularWear.running, "running position", "running positions")} with a spread of ${formatMm(irregularWear.spreadWarnMm)} or more; ${plural(irregularWear.spare, "spare", "spares")} disclosed separately`,
      judged: judgedAtLabel(irregularWear.judgedAt),
      link: {
        to: withDepot(`/exceptions?rule=${encodeURIComponent(irregularWear.ruleCode)}`, depot),
        label: "See the list",
      },
    },
  };
}

export interface SpareRowView {
  key: string;
  code: string;
  vehicleId: string;
  fleetNumber: string;
  position: string;
  tread: string;
  source: string;
  measured: string;
  age: string;
}

export function spareRows(spares: SpareRow[], formatDate: Formatter): SpareRowView[] {
  return spares.map((s) => ({
    key: s.tyreId,
    code: s.displayCode,
    vehicleId: s.vehicleId,
    fleetNumber: s.fleetNumber,
    position: s.positionCode,
    tread: s.currentTreadMm === null ? absenceLabel("unmeasured") : formatMm(s.currentTreadMm),
    source:
      s.measuredSource === null ? absenceLabel("unmeasured") : treadSourceLabel(s.measuredSource),
    measured:
      s.lastMeasuredAt === null
        ? absenceLabel("neverMeasured")
        : `${formatDate(s.lastMeasuredAt)}, ${formatTreadAge(s.daysSinceMeasured)}`,
    age: s.ageDays === null ? absenceLabel("unknown") : formatCount(s.ageDays),
  }));
}
