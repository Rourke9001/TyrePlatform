import { use, useEffect, useEffectEvent, useState } from "react";
import { UNSAFE_NavigationContext, useLocation } from "react-router";

import type { DashboardParams } from "../api/dashboard";
import { useActor } from "../auth/actorContext";
import { absenceLabel } from "../domain/vocabulary";
import { Field } from "../ui/Field";
import { TextInput } from "../ui/TextInput";
import { useDepots } from "./dashboard.data";
import { PERIOD_SETTLE_MS, settlePeriod } from "./dashboardParams";
import { FilterBar } from "./FilterBar";
import { FilterSelect } from "./FilterSelect";

const FILTER_DEPOT_TYPES = new Set(["DEPOT", "STORE"]);

function historyKey(routerHistory: object): string | null {
  if (!("location" in routerHistory)) return null;
  const { location } = routerHistory;
  if (typeof location !== "object" || location === null || !("key" in location)) return null;
  return typeof location.key === "string" ? location.key : null;
}

interface DashboardFiltersProps {
  params: DashboardParams;
  onChange: (params: DashboardParams) => void;
  onRefresh: () => void;
  refreshing: boolean;
}

export function DashboardFilters({
  params,
  onChange,
  onRefresh,
  refreshing,
}: DashboardFiltersProps) {
  const actor = useActor();
  const depots = useDepots();
  const { navigator: routerHistory } = use(UNSAFE_NavigationContext);
  const shown = useLocation().key;
  const [draft, setDraft] = useState({ from: params.from ?? "", to: params.to ?? "" });
  const [urlPeriod, setUrlPeriod] = useState({ from: params.from, to: params.to });
  if (urlPeriod.from !== params.from || urlPeriod.to !== params.to) {
    setUrlPeriod({ from: params.from, to: params.to });
    setDraft({ from: params.from ?? "", to: params.to ?? "" });
  }

  const depotScoped = actor?.scope !== "TENANT";
  const mine = new Set(actor?.depots ?? []);
  const options = [
    { value: "", label: depotScoped ? "All my depots" : "All depots" },
    ...(depots.data ?? [])
      .filter((d) => FILTER_DEPOT_TYPES.has(d.type))
      .filter((d) => !depotScoped || mine.has(d.id))
      .map((d) => ({ value: d.id, label: d.name })),
  ];
  if (params.depot !== undefined && !options.some((o) => o.value === params.depot)) {
    options.push({ value: params.depot, label: absenceLabel("unlistedDepot") });
  }
  const naming = params.depot !== undefined && depots.isPending;

  const settled = settlePeriod(draft.from, draft.to);
  const nextFrom = settled.kind === "set" ? settled.from : "";
  const nextTo = settled.kind === "set" ? settled.to : "";
  const due =
    settled.kind !== "wait" && (nextFrom !== (params.from ?? "") || nextTo !== (params.to ?? ""));

  const sendPeriod = useEffectEvent((from: string, to: string): boolean => {
    const live = historyKey(routerHistory);
    if (live !== null && live !== shown) return false;
    const rest = { ...params };
    delete rest.from;
    delete rest.to;
    onChange(from && to ? { ...rest, from, to } : rest);
    return true;
  });

  useEffect(() => {
    if (!due) return;
    let timer = 0;
    const arm = () => {
      timer = window.setTimeout(() => {
        if (!sendPeriod(nextFrom, nextTo)) arm();
      }, PERIOD_SETTLE_MS);
    };
    arm();
    return () => window.clearTimeout(timer);
  }, [due, nextFrom, nextTo]);

  return (
    <FilterBar onRefresh={onRefresh} refreshing={refreshing}>
      <Field label="Depot" hint={depots.isError ? "Depots did not load" : undefined}>
        <FilterSelect
          id="depot"
          value={naming ? "" : (params.depot ?? "")}
          placeholder={naming ? "Loading depots" : undefined}
          onValueChange={(value) => {
            const rest = { ...params };
            delete rest.depot;
            onChange(value === "" ? rest : { ...rest, depot: value });
          }}
          options={naming ? [] : options}
        />
      </Field>
      <Field label="Inflation period from" hint="Both dates, or neither for the configured window">
        <TextInput
          id="from"
          type="date"
          value={draft.from}
          onChange={(e) => setDraft({ ...draft, from: e.target.value })}
        />
      </Field>
      <Field
        label="to"
        hint="Exclusive"
        error={
          settled.kind === "wait" && settled.misordered ? (
            <span role="alert">Must be after the from date</span>
          ) : undefined
        }
      >
        <TextInput
          id="to"
          type="date"
          aria-label="Inflation period to"
          value={draft.to}
          onChange={(e) => setDraft({ ...draft, to: e.target.value })}
        />
      </Field>
    </FilterBar>
  );
}
