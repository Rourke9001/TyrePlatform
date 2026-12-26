package httpapi_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/httpapi"
	"tyreplatform/api/internal/testdb"
)

type observationRow struct {
	ID           string `json:"id"`
	InspectionID string `json:"inspectionId"`
	StartedAt    string `json:"startedAt"`
	SubmittedAt  string `json:"submittedAt"`
	Driver       struct {
		ID          string `json:"id"`
		DisplayName string `json:"displayName"`
	} `json:"driver"`
	Rig struct {
		ID                string   `json:"id"`
		MotiveFleetNumber string   `json:"motiveFleetNumber"`
		Members           []string `json:"members"`
	} `json:"rig"`
	Observed []string `json:"observed"`
	Removed  []string `json:"removed"`
	Stale    bool     `json:"stale"`
}

type applyResult struct {
	ResultingRigID *string `json:"resultingRigId"`
}

func plantMotive(t *testing.T, ctx context.Context, admin *pgx.Conn,
	tenantID uuid.UUID, homeDepot ...uuid.UUID,
) (motiveID uuid.UUID, fleet string, configID uuid.UUID) {
	t.Helper()
	suffix := uuid.NewString()[:8]
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.axle_configuration (tenant_id, code, name, axle_count)
		 VALUES ($1, $2, 'observation test rig', 2) RETURNING id`,
		tenantID, "OBSTEST-"+suffix).Scan(&configID))
	fleet = "OBS-H-" + suffix
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, unit_kind, home_depot_id)
		 VALUES ($1, $2, $3, 'HORSE'::app.unit_kind, ($4::uuid[])[1]) RETURNING id`,
		tenantID, fleet, configID, homeDepot).Scan(&motiveID))
	return motiveID, fleet, configID
}

func plantTrailer(t *testing.T, ctx context.Context, admin *pgx.Conn,
	tenantID, configID uuid.UUID, homeDepot ...uuid.UUID,
) (trailerID uuid.UUID, fleet string) {
	t.Helper()
	fleet = "OBS-T-" + uuid.NewString()[:8]
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, unit_kind, home_depot_id)
		 VALUES ($1, $2, $3, 'TRAILER'::app.unit_kind, ($4::uuid[])[1]) RETURNING id`,
		tenantID, fleet, configID, homeDepot).Scan(&trailerID))
	return trailerID, fleet
}

type plantedReport struct {
	tenant, motive, driver uuid.UUID
	trailers               []uuid.UUID
	observed               []uuid.UUID
	// The warning's text, in place of observed.
	entered string
	// The unit the inspection was sent for, when it is not the motive.
	addressed uuid.UUID
	source    string
}

func plantReport(t *testing.T, ctx context.Context, admin *pgx.Conn, r plantedReport) (warningID, rigID, inspectionID uuid.UUID) {
	t.Helper()
	if r.entered == "" {
		raw, err := json.Marshal(r.observed)
		require.NoError(t, err)
		r.entered = string(raw)
	}
	if r.addressed == uuid.Nil {
		r.addressed = r.motive
	}
	if r.source == "" {
		r.source = "SERVER"
	}
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.combination (tenant_id, motive_vehicle_id, effective_from)
		 VALUES ($1, $2, now() - interval '2 hours') RETURNING id`,
		r.tenant, r.motive).Scan(&rigID))
	for i, unit := range append([]uuid.UUID{r.motive}, r.trailers...) {
		_, err := admin.Exec(ctx,
			`INSERT INTO app.combination_member (tenant_id, combination_id, vehicle_id, sequence)
			 VALUES ($1, $2, $3, $4)`,
			r.tenant, rigID, unit, i+1)
		require.NoError(t, err)
	}

	tx, err := admin.Begin(ctx)
	require.NoError(t, err)
	defer tx.Rollback(ctx)
	require.NoError(t, tx.QueryRow(ctx,
		`INSERT INTO app.inspection
		   (tenant_id, vehicle_id, combination_id, user_id, client_uuid,
		    started_at, submitted_at, state)
		 VALUES ($1, $2, $3, $4, $5, now() - interval '1 hour', now() - interval '55 minutes', 'SYNCED')
		 RETURNING id`,
		r.tenant, r.addressed, rigID, r.driver, uuid.New()).Scan(&inspectionID))

	require.NoError(t, tx.QueryRow(ctx,
		`INSERT INTO app.inspection_warning
		   (tenant_id, inspection_id, warning_code, entered_value, source)
		 VALUES ($1, $2, 'FR-INS-063', $3, $4::app.warning_source) RETURNING id`,
		r.tenant, inspectionID, r.entered, r.source).Scan(&warningID))
	require.NoError(t, tx.Commit(ctx))
	return warningID, rigID, inspectionID
}

func observationPath(warningID uuid.UUID, action string) string {
	return "/api/combinations/observations/" + warningID.String() + "/" + action
}

func listReports(t *testing.T, h http.Handler, tenant, user string) []observationRow {
	t.Helper()
	rec := get(t, h, "/api/combinations/observations", tenant, user)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var out []observationRow
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
	return out
}

func displayNameOf(t *testing.T, ctx context.Context, admin *pgx.Conn, userID uuid.UUID) string {
	t.Helper()
	var name string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT display_name FROM app.app_user WHERE id = $1`, userID).Scan(&name))
	return name
}

func rigIsOpen(t *testing.T, ctx context.Context, admin *pgx.Conn, rigID uuid.UUID) bool {
	t.Helper()
	var open bool
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT effective_to IS NULL FROM app.combination WHERE id = $1`, rigID).Scan(&open))
	return open
}

type reportFixture struct {
	h                          http.Handler
	tenant, controller, driver uuid.UUID
}

func plantReportFixture(t *testing.T, ctx context.Context, slug string) (reportFixture, *pgx.Conn) {
	t.Helper()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, slug)
	return reportFixture{
		h:          httpapi.New(s, httpapi.HeaderActorResolver{}),
		tenant:     tenantID,
		controller: plantUser(t, ctx, admin, tenantID, auth.RoleController),
		driver:     plantUser(t, ctx, admin, tenantID, auth.RoleDriver),
	}, admin
}

// The rig is offered with two trailers and seen with the first alone.
func (f reportFixture) plantDroppedTrailer(t *testing.T, ctx context.Context, admin *pgx.Conn) (warning, rig, inspection uuid.UUID) {
	t.Helper()
	motive, _, config := plantMotive(t, ctx, admin, f.tenant)
	kept, _ := plantTrailer(t, ctx, admin, f.tenant, config)
	dropped, _ := plantTrailer(t, ctx, admin, f.tenant, config)
	return plantReport(t, ctx, admin, plantedReport{
		tenant: f.tenant, motive: motive, driver: f.driver,
		trailers: []uuid.UUID{kept, dropped}, observed: []uuid.UUID{motive, kept},
	})
}

func (f reportFixture) send(t *testing.T, user, warning uuid.UUID, action, body string) *httptest.ResponseRecorder {
	t.Helper()
	return post(t, f.h, observationPath(warning, action), f.tenant.String(), user.String(), body)
}

func (f reportFixture) list(t *testing.T, user uuid.UUID) []observationRow {
	t.Helper()
	return listReports(t, f.h, f.tenant.String(), user.String())
}

func TestObservationListProjectsTheReport(t *testing.T) {
	ctx := context.Background()
	f, admin := plantReportFixture(t, ctx, "obs-list")
	motive, motiveFleet, configID := plantMotive(t, ctx, admin, f.tenant)
	kept, keptFleet := plantTrailer(t, ctx, admin, f.tenant, configID)
	dropped, droppedFleet := plantTrailer(t, ctx, admin, f.tenant, configID)
	warning, rig, inspection := plantReport(t, ctx, admin, plantedReport{
		tenant: f.tenant, motive: motive, driver: f.driver,
		trailers: []uuid.UUID{kept, dropped}, observed: []uuid.UUID{motive, kept},
	})

	listed := f.list(t, f.controller)
	require.Len(t, listed, 1)
	got := listed[0]
	require.Equal(t, warning.String(), got.ID)
	require.Equal(t, inspection.String(), got.InspectionID)
	_, err := time.Parse(time.RFC3339, got.StartedAt)
	require.NoError(t, err)
	_, err = time.Parse(time.RFC3339, got.SubmittedAt)
	require.NoError(t, err)
	require.Equal(t, f.driver.String(), got.Driver.ID)
	require.Equal(t, displayNameOf(t, ctx, admin, f.driver), got.Driver.DisplayName)
	require.Equal(t, rig.String(), got.Rig.ID)
	require.Equal(t, motiveFleet, got.Rig.MotiveFleetNumber)
	require.Equal(t, []string{motiveFleet, keptFleet, droppedFleet}, got.Rig.Members)
	require.ElementsMatch(t, []string{motiveFleet, keptFleet}, got.Observed)
	require.Equal(t, []string{droppedFleet}, got.Removed)
	require.False(t, got.Stale)
}

func TestObservationListFollowsTheReport(t *testing.T) {
	ctx := context.Background()
	f, admin := plantReportFixture(t, ctx, "obs-list-state")

	t.Run("a report on a rig that has ended is stale", func(t *testing.T) {
		warning, rig, _ := f.plantDroppedTrailer(t, ctx, admin)
		_, err := admin.Exec(ctx, `UPDATE app.combination SET effective_to = now() WHERE id = $1`, rig)
		require.NoError(t, err)
		listed := f.list(t, f.controller)
		require.Len(t, listed, 1)
		require.True(t, listed[0].Stale)

		rec := f.send(t, f.controller, warning, "dismiss", `{"note":"the rig has ended"}`)
		require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())
	})
	t.Run("a settled report leaves the list", func(t *testing.T) {
		warning, _, _ := f.plantDroppedTrailer(t, ctx, admin)
		require.Len(t, f.list(t, f.controller), 1)
		rec := f.send(t, f.controller, warning, "dismiss", `{"note":"settled by hand"}`)
		require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())
		require.Empty(t, f.list(t, f.controller))
	})
	t.Run("the report of a voided inspection leaves the list", func(t *testing.T) {
		_, _, inspection := f.plantDroppedTrailer(t, ctx, admin)
		require.Len(t, f.list(t, f.controller), 1)
		_, err := admin.Exec(ctx,
			`UPDATE app.inspection SET state = 'VOIDED', void_reason = 'captured on the wrong unit' WHERE id = $1`,
			inspection)
		require.NoError(t, err)
		require.Empty(t, f.list(t, f.controller))
	})
}

func TestObservationApply(t *testing.T) {
	ctx := context.Background()
	f, admin := plantReportFixture(t, ctx, "obs-apply")

	t.Run("ends the offered rig and opens the one the driver saw", func(t *testing.T) {
		warning, rig, _ := f.plantDroppedTrailer(t, ctx, admin)
		rec := f.send(t, f.controller, warning, "apply", `{"note":"seen in the yard"}`)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var result applyResult
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &result))
		require.NotNil(t, result.ResultingRigID)
		require.False(t, rigIsOpen(t, ctx, admin, rig), "the offered rig ends at the observed instant")
	})
	t.Run("opens no rig for a motive seen alone", func(t *testing.T) {
		motive, _, config := plantMotive(t, ctx, admin, f.tenant)
		trailer, _ := plantTrailer(t, ctx, admin, f.tenant, config)
		warning, rig, _ := plantReport(t, ctx, admin, plantedReport{
			tenant: f.tenant, motive: motive, driver: f.driver, trailers: []uuid.UUID{trailer}, observed: []uuid.UUID{motive},
		})
		rec := f.send(t, f.controller, warning, "apply", `{"note":"walked the yard"}`)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var result applyResult
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &result))
		require.Nil(t, result.ResultingRigID)
		require.False(t, rigIsOpen(t, ctx, admin, rig))
	})
	t.Run("refuses a report already applied", func(t *testing.T) {
		warning, _, _ := f.plantDroppedTrailer(t, ctx, admin)
		require.Equal(t, http.StatusOK, f.send(t, f.controller, warning, "apply", `{"note":"seen"}`).Code)
		rec := f.send(t, f.controller, warning, "apply", `{"note":"again"}`)
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
		ref := decodeRefusal(t, rec.Body.Bytes())
		require.Equal(t, "TY022", ref.Code)
		require.Contains(t, ref.Message, "already applied")
	})
}

func TestObservationDismiss(t *testing.T) {
	ctx := context.Background()
	f, admin := plantReportFixture(t, ctx, "obs-dismiss")
	warning, rig, _ := f.plantDroppedTrailer(t, ctx, admin)

	t.Run("refuses a blank reason", func(t *testing.T) {
		rec := f.send(t, f.controller, warning, "dismiss", `{"note":"  "}`)
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
		ref := decodeRefusal(t, rec.Body.Bytes())
		require.Equal(t, "TY022", ref.Code)
		require.Contains(t, ref.Message, "a dismissal carries a reason")
	})
	t.Run("touches no rig", func(t *testing.T) {
		rec := f.send(t, f.controller, warning, "dismiss", `{"note":"the link was there"}`)
		require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())
		require.True(t, rigIsOpen(t, ctx, admin, rig))
	})
}

func TestObservationOfAnUnknownIDIsRefused(t *testing.T) {
	ctx := context.Background()
	f, admin := plantReportFixture(t, ctx, "obs-unknown")
	_, rig, _ := f.plantDroppedTrailer(t, ctx, admin)
	for _, action := range []string{"apply", "dismiss"} {
		t.Run(action, func(t *testing.T) {
			rec := f.send(t, f.controller, rig, action, `{"note":"x"}`)
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			require.Equal(t, refusalBody{Code: "TY012", Message: "no such observation in this fleet"},
				decodeRefusal(t, rec.Body.Bytes()))
		})
	}
}

func TestObservationSurfaceIsCapabilityGated(t *testing.T) {
	ctx := context.Background()
	f, admin := plantReportFixture(t, ctx, "obs-gate")
	technician := plantUser(t, ctx, admin, f.tenant, auth.RoleTechnician)
	warning, _, _ := f.plantDroppedTrailer(t, ctx, admin)
	for _, tc := range []struct {
		name string
		user uuid.UUID
		list int
	}{
		{"a driver reads and settles nothing", f.driver, http.StatusForbidden},
		{"a technician reads and settles nothing", technician, http.StatusOK},
	} {
		t.Run(tc.name, func(t *testing.T) {
			require.Equal(t, tc.list,
				get(t, f.h, "/api/combinations/observations", f.tenant.String(), tc.user.String()).Code)
			require.Equal(t, http.StatusForbidden, f.send(t, tc.user, warning, "apply", `{"note":"x"}`).Code)
			require.Equal(t, http.StatusForbidden, f.send(t, tc.user, warning, "dismiss", `{"note":"x"}`).Code)
		})
	}
}

func TestObservationSurfaceIsDepotScoped(t *testing.T) {
	ctx := context.Background()
	f, admin := plantReportFixture(t, ctx, "obs-depot")
	manager := plantUser(t, ctx, admin, f.tenant, auth.RoleDepotManager)
	mine := plantDepotWithVehicle(t, ctx, admin, f.tenant)
	joinDepot(t, ctx, admin, f.tenant, manager, mine.Depot)
	elsewhere := plantDepotWithVehicle(t, ctx, admin, f.tenant)
	reportOn := func(u depotUnit) (warning, rig uuid.UUID) {
		trailer, _ := plantTrailer(t, ctx, admin, f.tenant, u.Config)
		warning, rig, _ = plantReport(t, ctx, admin, plantedReport{
			tenant: f.tenant, motive: u.Vehicle, driver: f.driver,
			trailers: []uuid.UUID{trailer}, observed: []uuid.UUID{u.Vehicle},
		})
		return warning, rig
	}
	mineWarning, _ := reportOn(mine)
	elsewhereWarning, elsewhereRig := reportOn(elsewhere)

	t.Run("a manager lists their own depot's reports", func(t *testing.T) {
		listed := f.list(t, manager)
		require.Len(t, listed, 1)
		require.Equal(t, mine.Fleet, listed[0].Rig.MotiveFleetNumber)
	})
	t.Run("FR-AUT-007 a controller lists every depot's", func(t *testing.T) {
		require.Len(t, f.list(t, f.controller), 2)
	})
	for _, action := range []string{"apply", "dismiss"} {
		t.Run("a manager may not "+action+" another depot's report", func(t *testing.T) {
			rec := f.send(t, manager, elsewhereWarning, action, `{"note":"x"}`)
			require.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
			require.Equal(t, "not_found", decodeRefusal(t, rec.Body.Bytes()).Code)
			require.True(t, rigIsOpen(t, ctx, admin, elsewhereRig), "a refused write writes nothing")
		})
	}
	t.Run("a manager applies their own depot's", func(t *testing.T) {
		rec := f.send(t, manager, mineWarning, "apply", `{"note":"walked the yard"}`)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	})
	t.Run("a controller applies any depot's", func(t *testing.T) {
		rec := f.send(t, f.controller, elsewhereWarning, "apply", `{"note":"walked the yard"}`)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		require.False(t, rigIsOpen(t, ctx, admin, elsewhereRig))
	})
}

func TestObservationSurfaceHomesTheRigOnItsMotive(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "obs-motive")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	horseManager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	trailerManager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)

	horse := plantDepotWithVehicle(t, ctx, admin, tenantID)
	joinDepot(t, ctx, admin, tenantID, horseManager, horse.Depot)
	trailerDepot := plantDepotWithVehicle(t, ctx, admin, tenantID).Depot
	joinDepot(t, ctx, admin, tenantID, trailerManager, trailerDepot)

	motive := horse.Vehicle
	trailer, _ := plantTrailer(t, ctx, admin, tenantID, horse.Config, trailerDepot)

	warning, rig, _ := plantReport(t, ctx, admin, plantedReport{
		tenant: tenantID, motive: motive, addressed: trailer, driver: driver,
		trailers: []uuid.UUID{trailer}, observed: []uuid.UUID{motive},
	})

	tn := tenantID.String()
	hMgr, tMgr, ctl := horseManager.String(), trailerManager.String(), controller.String()
	applyPath := observationPath(warning, "apply")
	dismissPath := observationPath(warning, "dismiss")

	require.Empty(t, listReports(t, h, tn, tMgr),
		"a rig is homed on its motive, not on the unit the capture was addressed to")
	refusedApply := post(t, h, applyPath, tn, tMgr, `{"note":"x"}`)
	require.Equal(t, http.StatusNotFound, refusedApply.Code, refusedApply.Body.String())
	refusedDismiss := post(t, h, dismissPath, tn, tMgr, `{"note":"x"}`)
	require.Equal(t, http.StatusNotFound, refusedDismiss.Code, refusedDismiss.Body.String())
	require.True(t, rigIsOpen(t, ctx, admin, rig), "a refused write writes nothing")

	mine := listReports(t, h, tn, hMgr)
	require.Len(t, mine, 1)
	require.Equal(t, horse.Fleet, mine[0].Rig.MotiveFleetNumber)
	require.Len(t, listReports(t, h, tn, ctl), 1)
	own := post(t, h, applyPath, tn, hMgr, `{"note":"walked the yard"}`)
	require.Equal(t, http.StatusOK, own.Code, own.Body.String())
	require.False(t, rigIsOpen(t, ctx, admin, rig))
}

func TestObservationListRendersANullObservedID(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "obs-null")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)

	motive, _, configID := plantMotive(t, ctx, admin, tenantID)
	trailer1, _ := plantTrailer(t, ctx, admin, tenantID, configID)
	trailer2, trailer2Fleet := plantTrailer(t, ctx, admin, tenantID, configID)
	healthy, _, _ := plantReport(t, ctx, admin, plantedReport{
		tenant: tenantID, motive: motive, driver: driver,
		trailers: []uuid.UUID{trailer1, trailer2}, observed: []uuid.UUID{motive, trailer1},
	})

	nullMotive, nullMotiveFleet, nullConfig := plantMotive(t, ctx, admin, tenantID)
	nullTrailer, nullTrailerFleet := plantTrailer(t, ctx, admin, tenantID, nullConfig)
	broken, _, _ := plantReport(t, ctx, admin, plantedReport{
		tenant: tenantID, motive: nullMotive, driver: driver, trailers: []uuid.UUID{nullTrailer}, entered: `[null]`,
	})

	tn, ctl := tenantID.String(), controller.String()
	got := listReports(t, h, tn, ctl)
	require.Len(t, got, 2)
	byID := map[string]observationRow{}
	for _, row := range got {
		byID[row.ID] = row
	}
	require.Equal(t, []string{trailer2Fleet}, byID[healthy.String()].Removed,
		"a healthy report's removed set is unaffected by another report's null")
	require.ElementsMatch(t, []string{}, byID[broken.String()].Observed,
		"the unusable element is dropped, and it was the whole observed set")
	require.ElementsMatch(t, []string{nullMotiveFleet, nullTrailerFleet},
		byID[broken.String()].Removed,
		"nothing was observed, so every member of the offered rig reads as removed")

	refused := post(t, h, observationPath(broken, "apply"), tn, ctl, `{"note":"x"}`)
	require.Equal(t, http.StatusUnprocessableEntity, refused.Code, refused.Body.String())
	ref := decodeRefusal(t, refused.Body.Bytes())
	require.Equal(t, "TY022", ref.Code)
	require.Contains(t, ref.Message, "carries no observed set")

	dismissed := post(t, h, observationPath(broken, "dismiss"), tn, ctl, `{"note":"the phone sent nothing usable"}`)
	require.Equal(t, http.StatusNoContent, dismissed.Code, dismissed.Body.String())
	require.Len(t, listReports(t, h, tn, ctl), 1)
}

func TestObservationSurfaceIgnoresAClientNamedReport(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "obs-client")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)

	motive, _, configID := plantMotive(t, ctx, admin, tenantID)
	trailer, _ := plantTrailer(t, ctx, admin, tenantID, configID)
	healthy, _, _ := plantReport(t, ctx, admin, plantedReport{
		tenant: tenantID, motive: motive, driver: driver, trailers: []uuid.UUID{trailer}, observed: []uuid.UUID{motive},
	})

	clientMotive, _, clientConfig := plantMotive(t, ctx, admin, tenantID)
	clientTrailer, _ := plantTrailer(t, ctx, admin, tenantID, clientConfig)
	client, clientRig, _ := plantReport(t, ctx, admin, plantedReport{
		tenant: tenantID, motive: clientMotive, driver: driver, trailers: []uuid.UUID{clientTrailer},
		entered: `not json`, source: "CLIENT",
	})

	tn, ctl := tenantID.String(), controller.String()
	got := listReports(t, h, tn, ctl)
	require.Len(t, got, 1)
	require.Equal(t, healthy.String(), got[0].ID)

	applied := post(t, h, observationPath(client, "apply"), tn, ctl, `{"note":"x"}`)
	require.Equal(t, http.StatusUnprocessableEntity, applied.Code, applied.Body.String())
	ref := decodeRefusal(t, applied.Body.Bytes())
	require.Equal(t, "TY022", ref.Code)
	require.Equal(t, "this warning is not a composition report", ref.Message)

	dismissed := post(t, h, observationPath(client, "dismiss"), tn, ctl,
		`{"note":"the phone named the code itself"}`)
	require.Equal(t, http.StatusUnprocessableEntity, dismissed.Code, dismissed.Body.String())
	ref = decodeRefusal(t, dismissed.Body.Bytes())
	require.Equal(t, "TY022", ref.Code)
	require.Equal(t, "this warning is not a composition report", ref.Message)
	require.True(t, rigIsOpen(t, ctx, admin, clientRig), "a refused report touches no rig")
}

type settling struct {
	tenant, depot, driver, actor uuid.UUID
	action                       string
}

// Settles a report while another session holds one of its trailers. rigLocked is the error of a
// NOWAIT lock on the rig, tried while the request waits for that trailer.
func settleWhileATrailerIsHeld(t *testing.T, ctx context.Context, h http.Handler, admin *pgx.Conn, by settling) (rec *httptest.ResponseRecorder, rigLocked error) {
	t.Helper()
	motive, _, configID := plantMotive(t, ctx, admin, by.tenant, by.depot)
	kept, _ := plantTrailer(t, ctx, admin, by.tenant, configID)
	dropped, _ := plantTrailer(t, ctx, admin, by.tenant, configID)
	warning, rig, _ := plantReport(t, ctx, admin, plantedReport{
		tenant: by.tenant, motive: motive, driver: by.driver,
		trailers: []uuid.UUID{kept, dropped}, observed: []uuid.UUID{motive, kept},
	})

	connect := func() *pgx.Conn {
		t.Helper()
		conn, err := pgx.Connect(ctx, testdb.Admin(t))
		require.NoError(t, err)
		t.Cleanup(func() { _ = conn.Close(context.Background()) })
		return conn
	}
	holder, prober := connect(), connect()
	hold, err := holder.Begin(ctx)
	require.NoError(t, err)
	released := false
	release := func() {
		if !released {
			released = true
			_ = hold.Rollback(context.Background())
		}
	}
	t.Cleanup(release)
	_, err = hold.Exec(ctx, `SELECT 1 FROM app.vehicle WHERE id = $1 FOR UPDATE`, kept)
	require.NoError(t, err)

	done := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		done <- post(t, h, observationPath(warning, by.action),
			by.tenant.String(), by.actor.String(), `{"note":"lock order"}`)
	}()
	awaitWaiterOn(t, ctx, admin, hold)

	probe, err := prober.Begin(ctx)
	require.NoError(t, err)
	_, rigLocked = probe.Exec(ctx, `SELECT 1 FROM app.combination WHERE id = $1 FOR UPDATE NOWAIT`, rig)
	require.NoError(t, probe.Rollback(ctx))
	release()
	select {
	case rec = <-done:
		return rec, rigLocked
	case <-time.After(15 * time.Second):
		t.Fatalf("the %s did not finish once the trailer was released", by.action)
		return nil, nil
	}
}

func TestSettlingAReportLocksTheUnitsBeforeTheRig(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "obs-lock-order")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	depot := plantDepotWithVehicle(t, ctx, admin, tenantID).Depot
	joinDepot(t, ctx, admin, tenantID, manager, depot)

	for _, tc := range []struct {
		action, by string
		actor      uuid.UUID
		want       int
	}{
		{"apply", "a controller", controller, http.StatusOK},
		{"apply", "a depot manager", manager, http.StatusOK},
		{"dismiss", "a controller", controller, http.StatusNoContent},
		{"dismiss", "a depot manager", manager, http.StatusNoContent},
	} {
		t.Run(tc.action+" by "+tc.by, func(t *testing.T) {
			rec, rigLocked := settleWhileATrailerIsHeld(t, ctx, h, admin,
				settling{tenant: tenantID, depot: depot, driver: driver, actor: tc.actor, action: tc.action})
			require.NoError(t, rigLocked, "the rig was locked while the request waited on a unit")
			require.Equal(t, tc.want, rec.Code, rec.Body.String())
		})
	}
}

func TestObservationOutOfDepotResolutionLocksNothing(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "obs-lock-scope")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	mine := plantDepotWithVehicle(t, ctx, admin, tenantID).Depot
	elsewhere := plantDepotWithVehicle(t, ctx, admin, tenantID).Depot
	joinDepot(t, ctx, admin, tenantID, manager, mine)

	for _, action := range []struct{ name, body string }{
		{"apply", `{"note":"x"}`}, {"dismiss", `{"note":"x"}`},
	} {
		t.Run(action.name, func(t *testing.T) {
			motive, _, configID := plantMotive(t, ctx, admin, tenantID, elsewhere)
			trailer, _ := plantTrailer(t, ctx, admin, tenantID, configID)
			warning, rig, _ := plantReport(t, ctx, admin, plantedReport{
				tenant: tenantID, motive: motive, driver: driver,
				trailers: []uuid.UUID{trailer}, observed: []uuid.UUID{motive},
			})

			holder, err := pgx.Connect(ctx, testdb.Admin(t))
			require.NoError(t, err)
			t.Cleanup(func() { _ = holder.Close(context.Background()) })
			hold, err := holder.Begin(ctx)
			require.NoError(t, err)
			t.Cleanup(func() { _ = hold.Rollback(context.Background()) })
			_, err = hold.Exec(ctx, `SELECT 1 FROM app.vehicle WHERE id = ANY ($1) FOR UPDATE`,
				[]uuid.UUID{motive, trailer})
			require.NoError(t, err)

			done := make(chan *httptest.ResponseRecorder, 1)
			go func() {
				done <- post(t, h, observationPath(warning, action.name),
					tenantID.String(), manager.String(), action.body)
			}()
			var rec *httptest.ResponseRecorder
			for deadline := time.Now().Add(10 * time.Second); rec == nil && time.Now().Before(deadline); {
				select {
				case rec = <-done:
					continue
				default:
				}
				queued, err := blocksAnother(ctx, admin, hold)
				require.NoError(t, err)
				if queued {
					_ = hold.Rollback(ctx)
					<-done
					t.Fatalf("the out-of-depot %s queued behind a unit it may not touch", action.name)
				}
				time.Sleep(20 * time.Millisecond)
			}
			require.NotNil(t, rec, "the out-of-depot %s never answered", action.name)
			require.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
			require.True(t, rigIsOpen(t, ctx, admin, rig), "a refused write writes nothing")
		})
	}
}

func TestObservationOnRigWithNoMembersResolvesInDepot(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "obs-lock-motive")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	mine := plantDepotWithVehicle(t, ctx, admin, tenantID).Depot
	joinDepot(t, ctx, admin, tenantID, manager, mine)

	motive, fleet, _ := plantMotive(t, ctx, admin, tenantID, mine)
	warning, rig, _ := plantReport(t, ctx, admin,
		plantedReport{tenant: tenantID, motive: motive, driver: driver, observed: []uuid.UUID{motive}})
	_, err := admin.Exec(ctx, `DELETE FROM app.combination_member WHERE combination_id = $1`, rig)
	require.NoError(t, err)

	tn, mgr := tenantID.String(), manager.String()
	listed := listReports(t, h, tn, mgr)
	require.Len(t, listed, 1)
	require.Equal(t, fleet, listed[0].Rig.MotiveFleetNumber)
	require.Empty(t, listed[0].Rig.Members, "the rig has no member rows")

	rec := post(t, h, observationPath(warning, "dismiss"),
		tn, mgr, `{"note":"the rig was never recorded"}`)
	require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())
	require.Empty(t, listReports(t, h, tn, mgr), "a dismissed report leaves the list")
}
