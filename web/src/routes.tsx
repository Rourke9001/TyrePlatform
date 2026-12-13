import { Suspense, lazy, type ReactNode } from "react";
import { Navigate, Route, Routes, useParams, useSearchParams } from "react-router";

import { useActorSettled, useCan, useCanAny } from "./auth/actorContext";
import { RequireCapability } from "./auth/RequireCapability";
import { CaptureFlow } from "./capture/CaptureFlow";
import { DriverHome } from "./driver/DriverHome";
import { NotFound } from "./shell/NotFound";
import { RouteTitle } from "./shell/RouteTitle";

// Every manager page loads on its own route and never on the capture
// route's first paint (ADR-0015, TYRE-238). CaptureFlow and DriverHome stay
// static: a lazy fetch in front of the driver's flow is the round trip
// ADR-0009 avoids. scripts/check-capture-bundle.mjs fails on a module under
// src/capture/ or src/driver/ made lazy, and on an entry over its budget.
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

// FR-DSH-001: a ViewFleet actor lands on the dashboard, rendered here at
// "/" rather than redirected, so the one landing has one URL. FR-DSH-012: a
// driver has no fleet view and goes to their own work. One-shot, since a
// capability check reads false before GET /api/me answers.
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

// FR-INS-048's one tap into the work. The task rides in the query so capture
// can check it is open for the unit in the path: an actor who is not
// tenant-wide starts only from one (TYRE-319, U143), and a link with none
// finds the one due on the unit (TYRE-491). A tenant-wide actor may open the
// unit alone.
export function CaptureRoute() {
  const { vehicleId } = useParams();
  const [params] = useSearchParams();
  const can = useCan("CaptureInspection");
  const settled = useActorSettled();
  if (!settled) return null;
  // A blank screen is not NFR-USE-005. RequireCapability hides silently,
  // which is right for a menu item and wrong for a destination someone
  // navigated to.
  if (!can) return <p role="alert">You do not have permission to capture inspections.</p>;
  if (!vehicleId) return <NotFound />;
  // FR-INS-062, U308: each vehicle gets its own capture, so nothing one
  // vehicle's holds reaches another's.
  return <CaptureFlow key={vehicleId} vehicleId={vehicleId} taskId={params.get("taskId")} />;
}

// D7's unit screen refuses out loud (a destination someone navigated to),
// unlike /fleet and /fleet/fitments, which stay hidden per D7.
export function UnitRoute() {
  const { unitId } = useParams();
  if (!unitId) return <NotFound />;
  return <UnitDetail unitId={unitId} />;
}

// TYRE-325: an inspection's page, reached from the unit screen, keyed on both
// ids so a status line or a dialog never carries over to another inspection.
export function InspectionRoute() {
  const { unitId, inspectionId } = useParams();
  if (!unitId || !inspectionId) return <NotFound />;
  return (
    <InspectionPage key={`${unitId}/${inspectionId}`} unitId={unitId} inspectionId={inspectionId} />
  );
}

// TYRE-243 D9: one exception record, keyed on its id so a dialog or a
// refusal never carries over to another record.
export function ExceptionRoute() {
  const { exceptionId } = useParams();
  if (!exceptionId) return <NotFound />;
  return <ExceptionRecord key={exceptionId} exceptionId={exceptionId} />;
}

// TYRE-287: one tyre's history, keyed on its id so nothing carries over to
// another tyre.
export function TyreHistoryRoute() {
  const { tyreId } = useParams();
  if (!tyreId) return <NotFound />;
  return <TyreHistoryPage key={tyreId} tyreId={tyreId} />;
}

// A destination someone navigated to says why it is refused; a menu item
// just disappears (RequireCapability). capability accepts a bare string or
// array; rules-of-hooks forbids branching per shape at the call site, so
// this normalises before the one hook call (D9, ADR-0011).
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

// The gallery loads behind a lazy boundary and never on the capture route
// (ADR-0015). DEV only, and the lazy() call itself is guarded so a
// production build emits no gallery chunk.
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
      {/* TYRE-457: each route is wrapped in RouteTitle, outside its gate.
          Landing wraps only the dashboard, so a driver passing through / never
          gets that title. */}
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
        {/* The catch-all is written in both branches so a production build,
            where galleries is null, folds this to that one route and leaves
            nothing behind in the entry chunk the capture budget gates. */}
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
