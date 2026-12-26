package httpapi_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/httpapi"
)

type unitTaskRow struct {
	ID                     string  `json:"id"`
	VehicleID              string  `json:"vehicleId"`
	FleetNumber            string  `json:"fleetNumber"`
	DueAt                  string  `json:"dueAt"`
	State                  string  `json:"state"`
	Overdue                bool    `json:"overdue"`
	ResponsibleUserID      *string `json:"responsibleUserId"`
	ResponsibleDisplayName *string `json:"responsibleDisplayName"`
	ResponsibleVia         *string `json:"responsibleVia"`
	Escalated              bool    `json:"escalated"`
}

func unitTasks(t *testing.T, h http.Handler, tenantID, actor, unitID uuid.UUID) []unitTaskRow {
	t.Helper()
	rec := get(t, h, "/api/vehicles/"+unitID.String()+"/inspection-tasks", tenantID.String(), actor.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var rows []unitTaskRow
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &rows))
	return rows
}

func plantOpenTask(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID, unitID uuid.UUID, dueAt string) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.inspection_task (tenant_id, vehicle_id, due_at, created_at)
		 VALUES ($1, $2, $3::timestamptz, now() - interval '2 hours') RETURNING id`,
		tenantID, unitID, dueAt).Scan(&id))
	return id
}

func TestUnitTasksNameTheResponsibleDriver(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horseID, trailerID := plantTenantWithHorseAndTrailer(t, ctx, admin, "unit-tasks")
	idle := plantRigUnit(t, ctx, admin, tenantID, "HORSE")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	nominee := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	plantTrip(t, ctx, admin, tenantID, horseID, driver)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	trip := plantOpenTask(t, ctx, admin, tenantID, horseID, "2099-01-01T21:59:59Z")
	nominated := plantOpenTask(t, ctx, admin, tenantID, trailerID, "2099-01-01T21:59:59Z")
	plantNomination(t, ctx, admin, tenantID, nominated, nominee)
	later := plantOpenTask(t, ctx, admin, tenantID, idle, "2099-06-01T21:59:59Z")
	overdue := plantOpenTask(t, ctx, admin, tenantID, idle, "2025-01-01T21:59:59Z")
	reason := "test"
	_, err := admin.Exec(ctx,
		`INSERT INTO app.inspection_task (tenant_id, vehicle_id, due_at, state, cancelled_reason)
		 VALUES ($1, $2, '2099-06-01T21:59:59Z', 'CANCELLED', $3)`, tenantID, idle, reason)
	require.NoError(t, err)

	rows := unitTasks(t, h, tenantID, controller, horseID)
	require.Len(t, rows, 1)
	require.Equal(t, trip.String(), rows[0].ID)
	require.Equal(t, driver.String(), *rows[0].ResponsibleUserID)
	require.Equal(t, displayNameOf(t, ctx, admin, driver), *rows[0].ResponsibleDisplayName)
	require.Equal(t, "TRIP", *rows[0].ResponsibleVia)
	require.False(t, rows[0].Escalated)

	rows = unitTasks(t, h, tenantID, controller, trailerID)
	require.Len(t, rows, 1)
	require.Equal(t, nominated.String(), rows[0].ID)
	require.Equal(t, nominee.String(), *rows[0].ResponsibleUserID)
	require.Equal(t, "NOMINATION", *rows[0].ResponsibleVia)
	require.False(t, rows[0].Escalated)

	rows = unitTasks(t, h, tenantID, controller, idle)
	require.Len(t, rows, 2)
	require.Equal(t, overdue.String(), rows[0].ID)
	require.True(t, rows[0].Overdue)
	require.Equal(t, "2025-01-01T21:59:59Z", rows[0].DueAt)
	require.Equal(t, later.String(), rows[1].ID)
	require.False(t, rows[1].Overdue)
	for _, row := range rows {
		require.Equal(t, "OPEN", row.State)
		require.Nil(t, row.ResponsibleUserID)
		require.Nil(t, row.ResponsibleDisplayName)
		require.Nil(t, row.ResponsibleVia)
		require.True(t, row.Escalated)
		require.NotEmpty(t, row.FleetNumber)
	}
}

func TestUnitTaskReadsAreCapabilityGated(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horseID, _ := plantTenantWithHorseAndTrailer(t, ctx, admin, "task-reads-gate")
	technician := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	path := "/api/vehicles/" + horseID.String() + "/inspection-tasks"
	require.Equal(t, http.StatusOK, get(t, h, path, tenantID.String(), technician.String()).Code)
	require.Equal(t, http.StatusForbidden, get(t, h, path, tenantID.String(), driver.String()).Code)
	require.Equal(t, http.StatusBadRequest,
		get(t, h, "/api/vehicles/not-a-uuid/inspection-tasks", tenantID.String(), technician.String()).Code)
}

func TestUnitTaskReadsCrossTenantAreEmpty(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantA, horseID, _ := plantTenantWithHorseAndTrailer(t, ctx, admin, "task-reads-a")
	driverA := plantUser(t, ctx, admin, tenantA, auth.RoleDriver)
	plantTrip(t, ctx, admin, tenantA, horseID, driverA)
	plantOpenTask(t, ctx, admin, tenantA, horseID, "2099-01-01T21:59:59Z")
	tenantB, _ := plantTenant(t, ctx, admin, "task-reads-b")
	controllerB := plantUser(t, ctx, admin, tenantB, auth.RoleController)
	controllerA := plantUser(t, ctx, admin, tenantA, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	path := "/api/vehicles/" + horseID.String() + "/inspection-tasks"
	rec := get(t, h, path, tenantB.String(), controllerB.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.JSONEq(t, `[]`, rec.Body.String(), "tenant B read tenant A's tasks")
	rec = get(t, h, path, tenantA.String(), controllerA.String())
	var own []map[string]any
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &own))
	require.NotEmpty(t, own, "the control: tenant A reads its own tasks")
}

func TestScheduleTaskIsSeenByTheDriverAndClosedBySubmit(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "task-dod")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	driver := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	plantTrip(t, ctx, admin, f.Tenant, f.Horse, driver)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := post(t, h, "/api/vehicles/"+f.Horse.String()+"/inspection-tasks", f.Tenant.String(), controller.String(), `{}`)
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var task unitTaskRow
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &task))
	require.Equal(t, f.Horse.String(), task.VehicleID)
	require.Equal(t, "OPEN", task.State)
	require.False(t, task.Overdue)
	require.NotNil(t, task.ResponsibleUserID)
	require.Equal(t, driver.String(), *task.ResponsibleUserID)
	require.Equal(t, "TRIP", *task.ResponsibleVia)
	require.NotNil(t, task.ResponsibleDisplayName)
	require.NotEmpty(t, *task.ResponsibleDisplayName)
	var wantDue time.Time
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT ((app.tenant_today(t.timezone) + 1)::timestamp AT TIME ZONE t.timezone) - interval '1 microsecond'
		   FROM app.tenant t WHERE t.id = $1`, f.Tenant).Scan(&wantDue))
	require.Equal(t, wantDue.UTC().Format(time.RFC3339), task.DueAt)

	rec = post(t, h, "/api/vehicles/"+f.Trailer.String()+"/inspection-tasks", f.Tenant.String(), controller.String(), `{}`)
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var trailerTask unitTaskRow
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &trailerTask))
	require.Equal(t, driver.String(), *trailerTask.ResponsibleUserID, "the horse's driver takes the trailer's task")

	rec = get(t, h, "/api/my/tasks", f.Tenant.String(), driver.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var mine []struct {
		ID string `json:"id"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &mine))
	require.Len(t, mine, 2)

	var payload map[string]any
	require.NoError(t, json.Unmarshal([]byte(captureFixture(t, ctx, admin, f.Tenant, f.Horse)), &payload))
	payload["task_id"] = task.ID
	raw, err := json.Marshal(payload)
	require.NoError(t, err)
	rec = post(t, h, "/api/inspections", f.Tenant.String(), driver.String(), string(raw))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())

	rec = get(t, h, "/api/my/tasks", f.Tenant.String(), driver.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &mine))
	require.Len(t, mine, 1, "the horse's task closed and the trailer's stayed: %s", rec.Body.String())
	require.Equal(t, trailerTask.ID, mine[0].ID)
	rec = get(t, h, "/api/vehicles/"+f.Horse.String()+"/inspection-tasks", f.Tenant.String(), controller.String())
	require.JSONEq(t, `[]`, rec.Body.String())
}

func TestSubmitCompletesTheRigsDueTasks(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "task-rig")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	driver := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	plantTrip(t, ctx, admin, f.Tenant, f.Horse, driver)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	var horseTask, trailerTask unitTaskRow
	rec := post(t, h, "/api/vehicles/"+f.Horse.String()+"/inspection-tasks", f.Tenant.String(), controller.String(), `{}`)
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &horseTask))
	rec = post(t, h, "/api/vehicles/"+f.Trailer.String()+"/inspection-tasks", f.Tenant.String(), controller.String(), `{}`)
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &trailerTask))

	now := time.Now()
	payload := captureBetween(t, ctx, admin, f.Tenant, f.Horse, now.Add(-2*time.Minute), now)
	positionID, tyreID := capturePositionAndTyre(t, ctx, admin, f.Trailer)
	payload["readings"] = append(payload["readings"].([]any), map[string]any{
		"vehicle_id": f.Trailer.String(), "position_id": positionID.String(), "tyre_id": tyreID,
		"pressure_kpa": 800, "treads": []float64{8.0, 8.5, 8.2},
	})
	payload["task_id"] = horseTask.ID
	raw, err := json.Marshal(payload)
	require.NoError(t, err)
	rec = post(t, h, "/api/inspections", f.Tenant.String(), driver.String(), string(raw))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())

	require.Empty(t, unitTasks(t, h, f.Tenant, controller, f.Trailer))
	var state string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT state::text FROM app.inspection_task WHERE id = $1`, trailerTask.ID).Scan(&state))
	require.Equal(t, "COMPLETED", state)
}

func TestScheduleTaskWithoutADriverIsEscalated(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horseID, _ := plantTenantWithHorseAndTrailer(t, ctx, admin, "task-escalated")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := post(t, h, "/api/vehicles/"+horseID.String()+"/inspection-tasks", tenantID.String(), controller.String(), `{}`)
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var task unitTaskRow
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &task))
	require.Nil(t, task.ResponsibleUserID)
	require.Nil(t, task.ResponsibleVia)
	require.True(t, task.Escalated)
	var n int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.inspection_task_nomination WHERE task_id = $1`, task.ID).Scan(&n))
	require.Zero(t, n)
}

func TestScheduleTaskNominatesADriverWhoReadsTheTaskAndClosesItByCapture(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "task-nominate")
	idle, _ := plantUnrelatedVehicle(t, ctx, admin, f.Tenant)
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	nominee := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := post(t, h, "/api/vehicles/"+idle.String()+"/inspection-tasks", f.Tenant.String(), controller.String(),
		fmt.Sprintf(`{"nomineeUserId":%q}`, nominee))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var task unitTaskRow
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &task))
	require.Equal(t, nominee.String(), *task.ResponsibleUserID)
	require.Equal(t, displayNameOf(t, ctx, admin, nominee), *task.ResponsibleDisplayName)
	require.Equal(t, "NOMINATION", *task.ResponsibleVia)
	require.False(t, task.Escalated)

	rec = get(t, h, "/api/my/tasks", f.Tenant.String(), nominee.String())
	var mine []struct {
		ID string `json:"id"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &mine))
	require.Len(t, mine, 1)
	require.Equal(t, task.ID, mine[0].ID)

	now := time.Now()
	payload := captureBetween(t, ctx, admin, f.Tenant, idle, now.Add(-2*time.Minute), now)
	payload["task_id"] = task.ID
	raw, err := json.Marshal(payload)
	require.NoError(t, err)
	rec = post(t, h, "/api/inspections", f.Tenant.String(), nominee.String(), string(raw))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	rec = get(t, h, "/api/my/tasks", f.Tenant.String(), nominee.String())
	require.JSONEq(t, `[]`, rec.Body.String())
}

func TestScheduleTaskRefusesANomineeOnACoveredUnit(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horseID, _ := plantTenantWithHorseAndTrailer(t, ctx, admin, "task-covered")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	other := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	plantTrip(t, ctx, admin, tenantID, horseID, driver)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := post(t, h, "/api/vehicles/"+horseID.String()+"/inspection-tasks", tenantID.String(), controller.String(),
		fmt.Sprintf(`{"nomineeUserId":%q}`, other))
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	ref := decodeRefusal(t, rec.Body.Bytes())
	require.Equal(t, "TY018", ref.Code)
	require.Equal(t, fmt.Sprintf("%s is on %s's trip; the inspection already goes to them",
		fleetNumberOf(t, ctx, admin, horseID), displayNameOf(t, ctx, admin, driver)), ref.Message)
	require.Equal(t, 0, countTasks(t, ctx, admin, tenantID))
}

func TestScheduleTaskRefusesANomineeWhoCannotCapture(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horseID, _ := plantTenantWithHorseAndTrailer(t, ctx, admin, "task-capturer")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	technician := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := post(t, h, "/api/vehicles/"+horseID.String()+"/inspection-tasks", tenantID.String(), controller.String(),
		fmt.Sprintf(`{"nomineeUserId":%q}`, technician))
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	ref := decodeRefusal(t, rec.Body.Bytes())
	require.Equal(t, "invalid_submission", ref.Code)
	require.Equal(t, "nomineeUserId names a user whose role cannot capture inspections", ref.Message)
	require.Equal(t, 0, countTasks(t, ctx, admin, tenantID))
}

func TestNominateForTask(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "nominate")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	first := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	second := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	mineUnit := plantDepotWithVehicle(t, ctx, admin, tenantID)
	joinDepot(t, ctx, admin, tenantID, manager, mineUnit.Depot)
	elsewhereUnit := plantDepotWithVehicle(t, ctx, admin, tenantID)
	mine, elsewhere := mineUnit.Vehicle, elsewhereUnit.Vehicle
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	nominate := func(actor, taskID, userID uuid.UUID) *unitTaskRow {
		t.Helper()
		rec := post(t, h, "/api/inspection-tasks/"+taskID.String()+"/nominations", tenantID.String(), actor.String(),
			fmt.Sprintf(`{"userId":%q}`, userID))
		if rec.Code != http.StatusCreated {
			return nil
		}
		var row unitTaskRow
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &row))
		return &row
	}

	task := plantOpenTask(t, ctx, admin, tenantID, mine, "2099-01-01T21:59:59Z")
	t.Run("a controller nominates a driver", func(t *testing.T) {
		row := nominate(controller, task, first)
		require.NotNil(t, row)
		require.Equal(t, first.String(), *row.ResponsibleUserID)
		require.Equal(t, "NOMINATION", *row.ResponsibleVia)
	})
	t.Run("a newer nomination by the unit's depot manager replaces it", func(t *testing.T) {
		row := nominate(manager, task, second)
		require.NotNil(t, row, "a depot manager nominates on their own depot's unit")
		require.Equal(t, second.String(), *row.ResponsibleUserID)
	})
	t.Run("a driver is refused", func(t *testing.T) {
		rec := post(t, h, "/api/inspection-tasks/"+task.String()+"/nominations", tenantID.String(), first.String(),
			fmt.Sprintf(`{"userId":%q}`, first))
		require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
	})
	t.Run("a task that does not exist", func(t *testing.T) {
		rec := post(t, h, "/api/inspection-tasks/"+uuid.NewString()+"/nominations", tenantID.String(), controller.String(),
			fmt.Sprintf(`{"userId":%q}`, first))
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
		ref := decodeRefusal(t, rec.Body.Bytes())
		require.Equal(t, "TY012", ref.Code)
		require.Equal(t, "no such inspection task in this fleet", ref.Message)
	})
	t.Run("a manager is refused another depot's task", func(t *testing.T) {
		away := plantOpenTask(t, ctx, admin, tenantID, elsewhere, "2099-01-01T21:59:59Z")
		rec := post(t, h, "/api/inspection-tasks/"+away.String()+"/nominations", tenantID.String(), manager.String(),
			fmt.Sprintf(`{"userId":%q}`, first))
		require.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
		require.Equal(t, "no such inspection task in this fleet", decodeRefusal(t, rec.Body.Bytes()).Message)
		require.NotNil(t, nominate(controller, away, first), "the control: a controller reaches the same task")
	})
	t.Run("a completed task", func(t *testing.T) {
		var insp uuid.UUID
		require.NoError(t, admin.QueryRow(ctx,
			`INSERT INTO app.inspection (tenant_id, vehicle_id, user_id, client_uuid, started_at, submitted_at)
		 VALUES ($1, $2, $3, gen_random_uuid(), now() - interval '1 hour', now() - interval '50 minutes')
		 RETURNING id`, tenantID, mine, first).Scan(&insp))
		done := plantOpenTask(t, ctx, admin, tenantID, mine, "2099-02-01T21:59:59Z")
		_, err := admin.Exec(ctx,
			`UPDATE app.inspection_task SET state = 'COMPLETED', completed_inspection_id = $2 WHERE id = $1`, done, insp)
		require.NoError(t, err)
		rec := post(t, h, "/api/inspection-tasks/"+done.String()+"/nominations", tenantID.String(), controller.String(),
			fmt.Sprintf(`{"userId":%q}`, first))
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
		ref := decodeRefusal(t, rec.Body.Bytes())
		require.Equal(t, "TY018", ref.Code)
		require.Equal(t, "this inspection is completed; only an open one takes a driver", ref.Message)
	})
}

func TestScheduleInspectionTaskIsDepotScoped(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "task-depot")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	mineUnit := plantDepotWithVehicle(t, ctx, admin, tenantID)
	joinDepot(t, ctx, admin, tenantID, manager, mineUnit.Depot)
	elsewhereUnit := plantDepotWithVehicle(t, ctx, admin, tenantID)

	mine, elsewhere := mineUnit.Vehicle, elsewhereUnit.Vehicle

	schedule := func(actor, unit uuid.UUID) *httptest.ResponseRecorder {
		return post(t, h, "/api/vehicles/"+unit.String()+"/inspection-tasks", tenantID.String(), actor.String(), `{}`)
	}

	t.Run("a manager is refused another depot's unit", func(t *testing.T) {
		rec := schedule(manager, elsewhere)
		require.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
		require.Equal(t, "not_found", decodeRefusal(t, rec.Body.Bytes()).Code)
		require.Zero(t, countTasks(t, ctx, admin, tenantID), "the refused request wrote a task")
	})
	t.Run("a manager schedules their own depot's unit", func(t *testing.T) {
		rec := schedule(manager, mine)
		require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	})
	t.Run("a controller schedules any depot's unit", func(t *testing.T) {
		rec := schedule(controller, elsewhere)
		require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	})
}

func TestScheduleTaskShapeAndDate(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horseID, _ := plantTenantWithHorseAndTrailer(t, ctx, admin, "task-shape")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	path := "/api/vehicles/" + horseID.String() + "/inspection-tasks"

	cases := []struct {
		name, body, field string
	}{
		{"nomineeUserId not a uuid", `{"nomineeUserId":"nope"}`, "nomineeUserId"},
		{"dueOn not a date", `{"dueOn":"tomorrow"}`, "dueOn"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := post(t, h, path, tenantID.String(), controller.String(), tc.body)
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, "invalid_submission", ref.Code)
			require.Contains(t, ref.Message, tc.field)
		})
	}
	t.Run("a unit id that is not a uuid", func(t *testing.T) {
		require.Equal(t, http.StatusBadRequest,
			post(t, h, "/api/vehicles/not-a-uuid/inspection-tasks", tenantID.String(), controller.String(), `{}`).Code)
	})
	t.Run("a null nominee is no nominee", func(t *testing.T) {
		rec := post(t, h, path, tenantID.String(), controller.String(), `{"nomineeUserId":null}`)
		require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	})
	t.Run("a day to come", func(t *testing.T) {
		rec := post(t, h, path, tenantID.String(), controller.String(), `{"dueOn":"2099-01-01"}`)
		require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	})
	t.Run("a day that has passed", func(t *testing.T) {
		rec := post(t, h, path, tenantID.String(), controller.String(), `{"dueOn":"2000-01-01"}`)
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
		ref := decodeRefusal(t, rec.Body.Bytes())
		require.Equal(t, "TY018", ref.Code)
		require.Equal(t, "a task is due today or later, never in the past", ref.Message)
	})
}

func TestScheduleTaskIsCapabilityGated(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horseID, _ := plantTenantWithHorseAndTrailer(t, ctx, admin, "task-gate")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	for _, tt := range []struct {
		role auth.Role
		want int
	}{
		{auth.RoleTechnician, http.StatusForbidden},
		{auth.RoleDriver, http.StatusForbidden},
		{auth.RoleController, http.StatusCreated},
	} {
		t.Run(string(tt.role), func(t *testing.T) {
			actor := plantUser(t, ctx, admin, tenantID, tt.role)
			rec := post(t, h, "/api/vehicles/"+horseID.String()+"/inspection-tasks", tenantID.String(), actor.String(), `{}`)
			require.Equal(t, tt.want, rec.Code, rec.Body.String())
		})
	}
}

func TestScheduleTaskCrossTenantIsInvisible(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantA, horseA, _ := plantTenantWithHorseAndTrailer(t, ctx, admin, "task-xten-a")
	driverA := plantUser(t, ctx, admin, tenantA, auth.RoleDriver)
	controllerA := plantUser(t, ctx, admin, tenantA, auth.RoleController)
	tenantB, horseB, _ := plantTenantWithHorseAndTrailer(t, ctx, admin, "task-xten-b")
	controllerB := plantUser(t, ctx, admin, tenantB, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	body := fmt.Sprintf(`{"nomineeUserId":%q}`, driverA)

	rec := post(t, h, "/api/vehicles/"+horseA.String()+"/inspection-tasks", tenantB.String(), controllerB.String(), `{}`)
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "TY012", ref.Code, "tenant B scheduled on tenant A's unit: RLS leaked the row (got %s)", rec.Body.String())
	require.Equal(t, "no such unit in this fleet", ref.Message)

	rec = post(t, h, "/api/vehicles/"+horseB.String()+"/inspection-tasks", tenantB.String(), controllerB.String(), body)
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "TY012", ref.Code, "tenant B nominated tenant A's driver: RLS leaked the row (got %s)", rec.Body.String())
	require.Equal(t, "no such user in this fleet", ref.Message)
	require.Equal(t, 0, countTasks(t, ctx, admin, tenantA))
	require.Equal(t, 0, countTasks(t, ctx, admin, tenantB))

	rec = post(t, h, "/api/vehicles/"+horseA.String()+"/inspection-tasks", tenantA.String(), controllerA.String(), body)
	require.Equal(t, http.StatusCreated, rec.Code, "the control: the unit's own tenant schedules it: %s", rec.Body.String())

	driverB := plantUser(t, ctx, admin, tenantB, auth.RoleDriver)
	rec = post(t, h, "/api/vehicles/"+horseB.String()+"/inspection-tasks", tenantB.String(), controllerB.String(),
		fmt.Sprintf(`{"nomineeUserId":%q}`, driverB))
	require.Equal(t, http.StatusCreated, rec.Code, "the control: tenant B nominates its own driver: %s", rec.Body.String())
}

func countTasks(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) int {
	t.Helper()
	var n int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.inspection_task WHERE tenant_id = $1`, tenantID).Scan(&n))
	return n
}
