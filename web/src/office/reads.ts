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
import { fetchRigs, type Rig } from "../api/combinations";
import { getDevTenantId } from "../api/devTenant";
import { fetchException, type ExceptionRecord } from "../api/exceptions";
import {
  fetchUnitCondition,
  fetchUnitInspection,
  type InspectionDetail,
  type UnitCondition,
} from "../api/inspections";
import { fetchUnitTasks, type UnitTask } from "../api/tasks";
import {
  fetchDrivers,
  fetchTripBlockers,
  fetchUnitTrip,
  type Driver,
  type TripBlocker,
  type UnitTrip,
} from "../api/trips";
import { fetchTyres, type Tyre } from "../api/tyres";
import {
  fetchDepots,
  fetchOperatingGroups,
  fetchUnit,
  fetchUnitFitments,
  type Depot,
  type FitmentHistoryRow,
  type OperatingGroup,
  type Unit,
} from "../api/units";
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
  driversKey,
  exceptionRecordKey,
  exceptionsKey,
  onboardingProgressKey,
  operatingGroupsKey,
  rigsKey,
  sparesKey,
  tripBlockersKey,
  tyresKey,
  unitConditionKey,
  unitFitmentsKey,
  unitInspectionKey,
  unitKey,
  unitTasksKey,
  unitTripKey,
  vehiclesKey,
} from "../fleet/unit/queryKeys";
import { byNaturalCode } from "../format/naturalOrder";
import type { Loadable } from "./Load";

const TEN_SECONDS = 10_000;
const ONE_MINUTE = 60_000;
const slow = { staleTime: ONE_MINUTE, retry: askOnce };

const notJustRead = ({ state }: { state: { isInvalidated: boolean; dataUpdatedAt: number } }) =>
  state.isInvalidated || Date.now() - state.dataUpdatedAt > TEN_SECONDS;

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

export const unitsPlace = { label: "Units", to: "/fleet" };

export const thisTruck = (id: string): Loadable<Unit> => ({
  what: "this truck",
  list: unitsPlace,
  queryKey: unitKey(id),
  queryFn: () => fetchUnit(id),
});

export const theRigs = (): Loadable<Rig[]> => ({
  what: "the rigs",
  queryKey: rigsKey(tenant()),
  queryFn: fetchRigs,
  refetchOnMount: notJustRead,
});

export const itsColours = (id: string): Loadable<UnitCondition> => ({
  what: "its colours",
  oldIsWrong: true,
  queryKey: unitConditionKey(id),
  queryFn: () => fetchUnitCondition(id),
  refetchOnMount: notJustRead,
});

export const itsFitments = (id: string): Loadable<FitmentHistoryRow[]> => ({
  what: "the fitment history",
  queryKey: unitFitmentsKey(id),
  queryFn: () => fetchUnitFitments(id),
  refetchOnMount: notJustRead,
});

export const itsTrip = (id: string): Loadable<UnitTrip> => ({
  what: "its trip",
  queryKey: unitTripKey(id),
  queryFn: () => fetchUnitTrip(id),
});

export const dueInspections = (id: string, addTrailers: string[]): Loadable<TripBlocker[]> => ({
  what: "the due inspections",
  queryKey: tripBlockersKey(id, addTrailers),
  queryFn: () => fetchTripBlockers(id, addTrailers),
});

export const openInspections = (id: string): Loadable<UnitTask[]> => ({
  what: "the open inspections",
  queryKey: unitTasksKey(id),
  queryFn: () => fetchUnitTasks(id),
});

export const theDrivers = (): Loadable<Driver[]> => ({
  what: "the drivers",
  queryKey: driversKey(tenant()),
  queryFn: fetchDrivers,
});

export const theOperatingGroups = (): Loadable<OperatingGroup[]> => ({
  what: "the operating groups",
  queryKey: operatingGroupsKey(tenant()),
  queryFn: () => fetchOperatingGroups(),
});

const inStockInOrder = (tyres: Tyre[]) =>
  tyres
    .filter((tyre) => tyre.state === "IN_STOCK")
    .sort((a, b) => byNaturalCode(a.displayCode, b.displayCode));

export const theTyresInStock = (): Loadable<Tyre[]> => ({
  what: "the tyres in stock",
  queryKey: [...tyresKey(tenant()), "register"],
  queryFn: () => fetchTyres(),
  select: inStockInOrder,
});

export const thisInspection = (unitId: string, id: string): Loadable<InspectionDetail> => ({
  what: "this inspection",
  list: { label: "the truck", to: `/fleet/units/${unitId}` },
  queryKey: unitInspectionKey(unitId, id),
  queryFn: () => fetchUnitInspection(unitId, id),
});
