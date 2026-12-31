import type { ReactNode } from "react";
import { Navigate, Route, Routes, useLocation, useParams, useSearchParams } from "react-router";

import { lastKnownToStartOnMy, stampSubject } from "./api/token";
import { useActor } from "./auth/actorContext";
import { startsOnMy } from "./auth/me";
import { CaptureFlow } from "./capture/CaptureFlow";
import { CaptureWithoutAccount } from "./capture/CaptureWithoutAccount";
import { DriverHome } from "./driver/DriverHome";
import { NotFound } from "./shell/NotFound";
import { AccountFirst, Page } from "./shell/Page";
import { pageCode } from "./shell/pageCode";
import { useTopOfNewPage } from "./shell/useTopOfNewPage";
import { Button } from "./ui/Button";

const AddDriver = pageCode(() => import("./admin/AddDriver").then((m) => m.AddDriver));
const AddUnit = pageCode(() => import("./admin/AddUnit").then((m) => m.AddUnit));
const VehicleList = pageCode(() => import("./dashboard/VehicleList").then((m) => m.VehicleList));
const FitmentList = pageCode(() => import("./fleet/FitmentList").then((m) => m.FitmentList));
const RetreadQueue = pageCode(() => import("./fleet/RetreadQueue").then((m) => m.RetreadQueue));
const ReceiveTyre = pageCode(() => import("./fleet/ReceiveTyre").then((m) => m.ReceiveTyre));
const RigsScreen = pageCode(() => import("./fleet/rigs/RigsScreen").then((m) => m.RigsScreen));
const ReceiptList = pageCode(() =>
  import("./fleet/receipts/ReceiptList").then((m) => m.ReceiptList),
);
const TyreList = pageCode(() => import("./fleet/tyres/TyreList").then((m) => m.TyreList));
const TyreHistoryPage = pageCode(() =>
  import("./fleet/tyres/TyreHistoryPage").then((m) => m.TyreHistoryPage),
);
const UnitDetail = pageCode(() => import("./fleet/unit/UnitDetail").then((m) => m.UnitDetail));
const InspectionPage = pageCode(() =>
  import("./fleet/unit/InspectionPage").then((m) => m.InspectionPage),
);
const FleetSettings = pageCode(() =>
  import("./settings/FleetSettings").then((m) => m.FleetSettings),
);
const Dashboard = pageCode(() => import("./dashboard/Dashboard").then((m) => m.default));
const Exceptions = pageCode(() => import("./dashboard/Exceptions").then((m) => m.default));
const ExceptionRecord = pageCode(() =>
  import("./dashboard/ExceptionRecord").then((m) => m.default),
);
const AtRisk = pageCode(() => import("./dashboard/AtRisk").then((m) => m.default));

const FIRST_PAGE = "First page";

function Landing() {
  const me = useActor();
  if (me === null ? lastKnownToStartOnMy() : startsOnMy(me)) return <Navigate to="/my" replace />;
  if (me === null) {
    return (
      <Page name={FIRST_PAGE} linesAtTop>
        <AccountFirst name={FIRST_PAGE}>
          {stampSubject() !== null && (
            <div>
              <Button to="/my" size="glove">
                My inspections
              </Button>
            </div>
          )}
        </AccountFirst>
      </Page>
    );
  }
  return (
    <Page name="Dashboard">
      <Dashboard />
    </Page>
  );
}

export function CaptureRoute() {
  const { vehicleId } = useParams();
  const [params] = useSearchParams();
  if (!vehicleId) return <NotFound />;
  return <CaptureFlow vehicleId={vehicleId} taskId={params.get("taskId")} />;
}

function UnitRoute() {
  const { unitId } = useParams();
  if (!unitId) return <NotFound />;
  return <UnitDetail unitId={unitId} />;
}

function InspectionRoute() {
  const { unitId, inspectionId } = useParams();
  if (!unitId || !inspectionId) return <NotFound />;
  return <InspectionPage unitId={unitId} inspectionId={inspectionId} />;
}

function ExceptionRoute() {
  const { exceptionId } = useParams();
  if (!exceptionId) return <NotFound />;
  return <ExceptionRecord exceptionId={exceptionId} />;
}

function TyreHistoryRoute() {
  const { tyreId } = useParams();
  if (!tyreId) return <NotFound />;
  return <TyreHistoryPage tyreId={tyreId} />;
}

const galleries = import.meta.env.DEV
  ? {
      Design: pageCode(() => import("./ui/gallery/Gallery").then((m) => m.default)),
    }
  : null;

export function FreshPageRoutes({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return <Routes key={pathname}>{children}</Routes>;
}

export function AppRoutes() {
  useTopOfNewPage();
  return (
    <FreshPageRoutes>
      <Route path="/" element={<Landing />} />
      <Route
        path="/fleet"
        element={
          <Page name="Units" may="ViewFleet">
            <VehicleList />
          </Page>
        }
      />
      <Route
        path="/fleet/rigs"
        element={
          <Page name="Rigs" may="ViewFleet">
            <RigsScreen />
          </Page>
        }
      />
      <Route
        path="/fleet/tyres"
        element={
          <Page name="Tyres" may="ManageAssets">
            <TyreList />
          </Page>
        }
      />
      <Route
        path="/fleet/tyres/new"
        element={
          <Page name="Receive tyres" may="ManageAssets">
            <ReceiveTyre />
          </Page>
        }
      />
      <Route
        path="/fleet/tyres/receipts"
        element={
          <Page name="Receipts" may="ManageAssets">
            <ReceiptList />
          </Page>
        }
      />
      <Route
        path="/fleet/tyres/:tyreId/history"
        element={
          <Page name="Tyre" may="ManageAssets">
            <TyreHistoryRoute />
          </Page>
        }
      />
      <Route
        path="/fleet/tyres/retreads"
        element={
          <Page name="Retreads" may="LogRetread">
            <RetreadQueue />
          </Page>
        }
      />
      <Route
        path="/fleet/units/:unitId"
        element={
          <Page name="Unit" may="ViewFleet">
            <UnitRoute />
          </Page>
        }
      />
      <Route
        path="/fleet/units/:unitId/inspections/:inspectionId"
        element={
          <Page name="Inspection" may="ViewFleet">
            <InspectionRoute />
          </Page>
        }
      />
      <Route
        path="/fleet/fitments"
        element={
          <Page name="Fitments" may="ViewFleet">
            <FitmentList />
          </Page>
        }
      />
      <Route
        path="/exceptions"
        element={
          <Page name="Exceptions" may="ViewFleet">
            <Exceptions />
          </Page>
        }
      />
      <Route
        path="/exceptions/:exceptionId"
        element={
          <Page name="Exception" may="ViewFleet">
            <ExceptionRoute />
          </Page>
        }
      />
      <Route
        path="/at-risk"
        element={
          <Page name="Value at risk" may="ViewValuation">
            <AtRisk />
          </Page>
        }
      />
      <Route
        path="/settings"
        element={
          <Page name="Fleet settings" may="ManageConfig">
            <FleetSettings />
          </Page>
        }
      />
      <Route
        path="/my"
        element={
          <Page name="My inspections" linesAtTop>
            <DriverHome />
          </Page>
        }
      />
      <Route
        path="/capture/:vehicleId"
        element={
          <Page
            name="Inspection"
            may="CaptureInspection"
            linesAtTop
            withoutAccount={<CaptureWithoutAccount />}
          >
            <CaptureRoute />
          </Page>
        }
      />
      <Route
        path="/admin/units/new"
        element={
          <Page name="Add a unit" may="ManageAssets">
            <AddUnit />
          </Page>
        }
      />
      <Route
        path="/admin/users/new"
        element={
          <Page name="Add a user" may={["ManageUsers", "InviteDriver"]}>
            <AddDriver />
          </Page>
        }
      />
      {galleries && (
        <Route
          path="/dev/design"
          element={
            <Page name="Design gallery">
              <galleries.Design />
            </Page>
          }
        />
      )}
      <Route
        path="*"
        element={
          <Page name="Page not found">
            <NotFound />
          </Page>
        }
      />
    </FreshPageRoutes>
  );
}
