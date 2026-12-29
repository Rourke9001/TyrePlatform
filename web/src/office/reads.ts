import { askOnce } from "../api/answerOf";
import {
  fetchAtRisk,
  fetchDashboard,
  fetchExceptions,
  fetchSpares,
  type AtRiskBody,
  type DashboardBody,
  type DashboardParams,
  type ExceptionsBody,
  type ExceptionsParams,
  type SparesBody,
} from "../api/dashboard";
import { getDevTenantId } from "../api/devTenant";
import { fetchException, type ExceptionRecord } from "../api/exceptions";
import { fetchDepots, type Depot } from "../api/units";
import {
  fetchOnboardingProgress,
  fetchVehicles,
  type OnboardingProgress,
  type Vehicle,
} from "../api/vehicles";
import {
  atRiskKey,
  dashboardKey,
  dashboardRefreshKeys,
  depotsKey,
  exceptionRecordKey,
  exceptionsKey,
  onboardingProgressKey,
  sparesKey,
  vehiclesKey,
} from "../fleet/unit/queryKeys";
import type { Loadable } from "./Load";

const ONE_MINUTE = 60_000;
const slow = { staleTime: ONE_MINUTE, retry: askOnce };

const tenant = () => getDevTenantId() ?? "default";

const nothingToAsk = {
  queryFn: () => Promise.resolve(null),
  initialData: null,
  staleTime: Infinity,
};

export const firstPageReads = () => dashboardRefreshKeys(tenant());

export const theDashboard = (params: DashboardParams): Loadable<DashboardBody> => ({
  what: "the dashboard",
  queryKey: dashboardKey(tenant(), params),
  queryFn: () => fetchDashboard(params),
  ...slow,
});

export const theExceptions = (params: ExceptionsParams): Loadable<ExceptionsBody> => ({
  what: "the exceptions",
  queryKey: exceptionsKey(tenant(), params),
  queryFn: () => fetchExceptions(params),
  ...slow,
});

export const exceptionsPlace = { label: "Exceptions", to: "/exceptions" };

export const thisException = (id: string): Loadable<ExceptionRecord> => ({
  what: "this exception",
  list: exceptionsPlace,
  queryKey: exceptionRecordKey(tenant(), id),
  queryFn: () => fetchException(id),
});

export const theTyresAtRisk = (depot: string | undefined): Loadable<AtRiskBody> => ({
  what: "the tyres at risk",
  queryKey: atRiskKey(tenant(), depot),
  queryFn: () => fetchAtRisk(depot),
  ...slow,
});

export const theSpares = (depot: string | undefined): Loadable<SparesBody> => ({
  what: "the spares",
  queryKey: sparesKey(tenant(), depot),
  queryFn: () => fetchSpares(depot),
  ...slow,
});

const depots = () => ({
  what: "the depots",
  queryKey: depotsKey(tenant()),
  queryFn: () => fetchDepots(),
});

export const theDepots = (): Loadable<Depot[]> => depots();

export const theDepotsFor = (depot: string | undefined): Loadable<Depot[] | null> =>
  depot === undefined ? { what: "the depots", queryKey: ["no-depot"], ...nothingToAsk } : depots();

export const theUnits = (): Loadable<Vehicle[]> => ({
  what: "the units",
  queryKey: vehiclesKey(tenant()),
  queryFn: fetchVehicles,
});

export const theProgress = (): Loadable<OnboardingProgress> => ({
  what: "how many tyres are fitted",
  queryKey: onboardingProgressKey(tenant()),
  queryFn: fetchOnboardingProgress,
});
