import { Suspense, lazy, type ReactNode } from "react";
import { Navigate, Route, Routes, useParams, useSearchParams } from "react-router";

import { useActorSettled, useCan, useCanAny } from "./auth/actorContext";
import { RequireCapability } from "./auth/RequireCapability";
import { CaptureFlow } from "./capture/CaptureFlow";
import { DriverHome } from "./driver/DriverHome";
import { NotFound } from "./shell/NotFound";
import { RouteTitle } from "./shell/RouteTitle";

const AddDriver = lazy(() => import("./admin/AddDriver").then((m) => ({ default: m.AddDriver })));
const AddUnit = lazy(() => import("./admin/AddUnit").then((m) => ({ default: m.AddUnit })));
const VehicleList = lazy(() =>
  import("./dashboard/VehicleList").then((m) => ({ default: m.VehicleList })),
);
const FitmentList = lazy(() =>
  import("./fleet/FitmentList").then((m) => ({ default: m.FitmentList })),
);
const RetreadQueue = lazy(() =>
  import("./fleet/RetreadQueue").then((m) => ({ default: m.RetreadQueue })),
);
const ReceiveTyre = lazy(() =>
  import("./fleet/ReceiveTyre").then((m) => ({ default: m.ReceiveTyre })),
);
const RigsScreen = lazy(() =>
  import("./fleet/rigs/RigsScreen").then((m) => ({ default: m.RigsScreen })),
);
const ReceiptList = lazy(() =>
  import("./fleet/receipts/ReceiptList").then((m) => ({ default: m.ReceiptList })),
);
const TyreList = lazy(() =>
  import("./fleet/tyres/TyreList").then((m) => ({ default: m.TyreList })),
);
const TyreHistoryPage = lazy(() =>
  import("./fleet/tyres/TyreHistoryPage").then((m) => ({ default: m.TyreHistoryPage })),
);
const UnitDetail = lazy(() =>
  import("./fleet/unit/UnitDetail").then((m) => ({ default: m.UnitDetail })),
);
const InspectionPage = lazy(() =>
  import("./fleet/unit/InspectionPage").then((m) => ({ default: m.InspectionPage })),
);
const FleetSettings = lazy(() =>
  import("./settings/FleetSettings").then((m) => ({ default: m.FleetSettings })),
);
const Dashboard = lazy(() => import("./dashboard/Dashboard"));
const Exceptions = lazy(() => import("./dashboard/Exceptions"));
const ExceptionRecord = lazy(() => import("./dashboard/ExceptionRecord"));
const AtRisk = lazy(() => import("./dashboard/AtRisk"));

function Landing() {
  const settled = useActorSettled();
  const canViewFleet = useCan("ViewFleet");
  if (!settled) return null;
  return canViewFleet ? (
    <RouteTitle page="Dashboard">
      <Dashboard />
    </RouteTitle>
  ) : (
    <Navigate to="/my" replace />
  );
}

export function CaptureRoute() {
  const { vehicleId } = useParams();
  const [params] = useSearchParams();
  const can = useCan("CaptureInspection");
  const settled = useActorSettled();
  if (!settled) return null;
  if (!can) return <p role="alert">You do not have permission to capture inspections.</p>;
  if (!vehicleId) return <NotFound />;
  return <CaptureFlow key={vehicleId} vehicleId={vehicleId} taskId={params.get("taskId")} />;
}

export function UnitRoute() {
  const { unitId } = useParams();
  if (!unitId) return <NotFound />;
  return <UnitDetail unitId={unitId} />;
}

export function InspectionRoute() {
  const { unitId, inspectionId } = useParams();
  if (!unitId || !inspectionId) return <NotFound />;
  return (
    <InspectionPage key={`${unitId}/${inspectionId}`} unitId={unitId} inspectionId={inspectionId} />
  );
}

export function ExceptionRoute() {
  const { exceptionId } = useParams();
  if (!exceptionId) return <NotFound />;
  return <ExceptionRecord key={exceptionId} exceptionId={exceptionId} />;
}

export function TyreHistoryRoute() {
  const { tyreId } = useParams();
  if (!tyreId) return <NotFound />;
  return <TyreHistoryPage key={tyreId} tyreId={tyreId} />;
}

function AdminRoute({
  capability,
  children,
}: {
  capability: string | readonly string[];
  children: ReactNode;
}) {
  const can = useCanAny(typeof capability === "string" ? [capability] : capability);
  const settled = useActorSettled();
  if (!settled) return null;
  if (!can) return <p role="alert">You do not have permission to use this screen.</p>;
  return <>{children}</>;
}

const galleries = import.meta.env.DEV
  ? {
      Design: lazy(() => import("./ui/gallery/Gallery")),
    }
  : null;

export function AppRoutes() {
  return (
    <Suspense
      fallback={
        <p className="route-loading" role="status">
          Loading.
        </p>
      }
    >
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route
          path="/fleet"
          element={
            <RouteTitle page="Units">
              <RequireCapability capability="ViewFleet">
                <VehicleList />
              </RequireCapability>
            </RouteTitle>
          }
        />
        <Route
          path="/fleet/rigs"
          element={
            <RouteTitle page="Rigs">
              <RequireCapability capability="ViewFleet">
                <RigsScreen />
              </RequireCapability>
            </RouteTitle>
          }
        />
        <Route
          path="/fleet/tyres"
          element={
            <RouteTitle page="Tyres">
              <AdminRoute capability="ManageAssets">
                <TyreList />
              </AdminRoute>
            </RouteTitle>
          }
        />
        <Route
          path="/fleet/tyres/new"
          element={
            <RouteTitle page="Receive tyres">
              <AdminRoute capability="ManageAssets">
                <ReceiveTyre />
              </AdminRoute>
            </RouteTitle>
          }
        />
        <Route
          path="/fleet/tyres/receipts"
          element={
            <RouteTitle page="Receipts">
              <AdminRoute capability="ManageAssets">
                <ReceiptList />
              </AdminRoute>
            </RouteTitle>
          }
        />
        <Route
          path="/fleet/tyres/:tyreId/history"
          element={
            <RouteTitle page="Tyre">
              <AdminRoute capability="ManageAssets">
                <TyreHistoryRoute />
              </AdminRoute>
            </RouteTitle>
          }
        />
        <Route
          path="/fleet/tyres/retreads"
          element={
            <RouteTitle page="Retreads">
              <AdminRoute capability="LogRetread">
                <RetreadQueue />
              </AdminRoute>
            </RouteTitle>
          }
        />
        <Route
          path="/fleet/units/:unitId"
          element={
            <RouteTitle page="Unit">
              <AdminRoute capability="ViewFleet">
                <UnitRoute />
              </AdminRoute>
            </RouteTitle>
          }
        />
        <Route
          path="/fleet/units/:unitId/inspections/:inspectionId"
          element={
            <RouteTitle page="Inspection">
              <AdminRoute capability="ViewFleet">
                <InspectionRoute />
              </AdminRoute>
            </RouteTitle>
          }
        />
        <Route
          path="/fleet/fitments"
          element={
            <RouteTitle page="Fitments">
              <RequireCapability capability="ViewFleet">
                <FitmentList />
              </RequireCapability>
            </RouteTitle>
          }
        />
        <Route
          path="/exceptions"
          element={
            <RouteTitle page="Exceptions">
              <AdminRoute capability="ViewFleet">
                <Exceptions />
              </AdminRoute>
            </RouteTitle>
          }
        />
        <Route
          path="/exceptions/:exceptionId"
          element={
            <RouteTitle page="Exception">
              <AdminRoute capability="ViewFleet">
                <ExceptionRoute />
              </AdminRoute>
            </RouteTitle>
          }
        />
        <Route
          path="/at-risk"
          element={
            <RouteTitle page="Value at risk">
              <AdminRoute capability="ViewValuation">
                <AtRisk />
              </AdminRoute>
            </RouteTitle>
          }
        />
        <Route
          path="/settings"
          element={
            <RouteTitle page="Fleet settings">
              <AdminRoute capability="ManageConfig">
                <FleetSettings />
              </AdminRoute>
            </RouteTitle>
          }
        />
        <Route
          path="/my"
          element={
            <RouteTitle page="My inspections">
              <DriverHome />
            </RouteTitle>
          }
        />
        <Route
          path="/capture/:vehicleId"
          element={
            <RouteTitle page="Inspection">
              <CaptureRoute />
            </RouteTitle>
          }
        />
        <Route
          path="/admin/units/new"
          element={
            <RouteTitle page="Add a unit">
              <AdminRoute capability="ManageAssets">
                <AddUnit />
              </AdminRoute>
            </RouteTitle>
          }
        />
        <Route
          path="/admin/users/new"
          element={
            <RouteTitle page="Add a user">
              <AdminRoute capability={["ManageUsers", "InviteDriver"]}>
                <AddDriver />
              </AdminRoute>
            </RouteTitle>
          }
        />
        {galleries ? (
          <>
            <Route
              path="/dev/design"
              element={
                <RouteTitle page="Design gallery">
                  <galleries.Design />
                </RouteTitle>
              }
            />
            <Route
              path="*"
              element={
                <RouteTitle page="Not found">
                  <NotFound />
                </RouteTitle>
              }
            />
          </>
        ) : (
          <Route
            path="*"
            element={
              <RouteTitle page="Not found">
                <NotFound />
              </RouteTitle>
            }
          />
        )}
      </Routes>
    </Suspense>
  );
}
