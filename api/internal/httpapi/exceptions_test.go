package httpapi_test

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/httpapi"
)

type exceptionsBody struct {
	Scope      map[string]any `json:"scope"`
	JudgedAt   string         `json:"judgedAt"`
	Exceptions []struct {
		ID           *uuid.UUID      `json:"id"`
		RuleCode     string          `json:"ruleCode"`
		Severity     string          `json:"severity"`
		Urgent       bool            `json:"urgent"`
		SubjectType  string          `json:"subjectType"`
		FleetNumber  string          `json:"fleetNumber"`
		PositionCode *string         `json:"positionCode"`
		ThresholdMm  *float64        `json:"thresholdMm"`
		Detail       json.RawMessage `json:"detail"`
		State        string          `json:"state"`
		Open         bool            `json:"open"`
		RaisedAt     *string         `json:"raisedAt"`
		AssigneeID   *uuid.UUID      `json:"assigneeId"`
	} `json:"exceptions"`
}

func TestListExceptionsIsCapabilityGated(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "exceptions-gate")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	tests := []struct {
		role auth.Role
		want int
	}{
		{auth.RoleDriver, http.StatusForbidden},
		{auth.RoleTechnician, http.StatusOK},
		{auth.RoleController, http.StatusOK},
		{auth.RoleDepotManager, http.StatusOK},
		{auth.RoleOrgAdmin, http.StatusOK},
	}
	for _, tt := range tests {
		t.Run(string(tt.role), func(t *testing.T) {
			userID := plantUser(t, ctx, admin, tenantID, tt.role)
			rec := get(t, h, "/api/exceptions", tenantID.String(), userID.String())
			require.Equal(t, tt.want, rec.Code, rec.Body.String())
		})
	}
	// No identity at all is 401, not an empty list.
	rec := get(t, h, "/api/exceptions", "", "")
	require.Equal(t, http.StatusUnauthorized, rec.Code)
}

// The three-tier agreement (CLAUDE.md, Testing): the API relays exactly
// what suite section 59b pins, 19 rows, 11 urgent, 9 on FR-EXC-020, and
// the per-rule breakdown 020:9, 021:1, 022:1, 035:6, 036:1, 038:1.
func TestListExceptionsRelaysTheAppendixJFixture(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	requireSeed(t, ctx, admin)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	nomsa := seedID("controller1").String()

	rec := get(t, h, "/api/exceptions", bacTenant, nomsa)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var body exceptionsBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Equal(t, "SUBMITTED_AT", body.JudgedAt)
	require.Len(t, body.Exceptions, 19)

	byRule := map[string]int{}
	urgent := 0
	for _, e := range body.Exceptions {
		byRule[e.RuleCode]++
		if e.Urgent {
			urgent++
		}
		require.NotEmpty(t, e.Detail)
		// Stored records (TYRE-243 D7): each row is one, raised and open.
		require.NotNil(t, e.ID)
		require.Equal(t, "RAISED", e.State)
		require.True(t, e.Open)
		require.NotNil(t, e.RaisedAt)
		require.Nil(t, e.AssigneeID)
	}
	require.Equal(t, 11, urgent)
	require.Equal(t, map[string]int{"FR-EXC-020": 9, "FR-EXC-021": 1, "FR-EXC-022": 1, "FR-EXC-035": 6, "FR-EXC-036": 1, "FR-EXC-038": 1}, byRule)

	// Every 020 row carries the threshold it was judged against (U18).
	for _, e := range body.Exceptions {
		if e.RuleCode == "FR-EXC-020" {
			require.NotNil(t, e.ThresholdMm)
			require.Equal(t, 4.0, *e.ThresholdMm)
		}
	}

	// Filters narrow, never widen.
	rec = get(t, h, "/api/exceptions?rule=FR-EXC-020", bacTenant, nomsa)
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Len(t, body.Exceptions, 9)
	rec = get(t, h, "/api/exceptions?severity=CRITICAL", bacTenant, nomsa)
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Len(t, body.Exceptions, 11)
	rec = get(t, h, "/api/exceptions?vehicle="+seedID("veh1").String(), bacTenant, nomsa)
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.NotEmpty(t, body.Exceptions)
	for _, e := range body.Exceptions {
		require.Equal(t, "HORSE", e.FleetNumber)
	}

	// The status and assignee filters (TYRE-243 D7): open is the default.
	for _, c := range []struct {
		query string
		want  int
	}{{"?state=closed", 0}, {"?state=all", 19}, {"?state=open", 19}, {"?assignee=me", 0}} {
		rec = get(t, h, "/api/exceptions"+c.query, bacTenant, nomsa)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		require.Len(t, body.Exceptions, c.want, c.query)
	}
	for _, c := range []struct{ query, message string }{
		{"?state=loud", "state must be open, closed or all"},
		{"?assignee=you", "assignee must be me"},
	} {
		rec = get(t, h, "/api/exceptions"+c.query, bacTenant, nomsa)
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
		var ref refusalBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
		require.Equal(t, "invalid_submission", ref.Code)
		require.Equal(t, c.message, ref.Message)
	}
}

type exceptionRecordBody struct {
	Exception struct {
		ID    uuid.UUID `json:"id"`
		State string    `json:"state"`
	} `json:"exception"`
	Moves     []string `json:"moves"`
	Assignees *[]struct {
		UserID      uuid.UUID `json:"userId"`
		DisplayName string    `json:"displayName"`
		Role        string    `json:"role"`
	} `json:"assignees"`
	Timeline []struct {
		StateBefore *string `json:"stateBefore"`
		StateAfter  string  `json:"stateAfter"`
		ActorName   *string `json:"actorName"`
		Note        *string `json:"note"`
	} `json:"timeline"`
}

func TestGetExceptionReadsOneRecord(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "exception-read")
	other, _ := plantTenant(t, ctx, admin, "exception-read-other")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	spare := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	technician := plantUser(t, ctx, admin, f.Tenant, auth.RoleTechnician)
	assignDepot(t, ctx, admin, f.Tenant, technician, f.DepotA)
	managerB := plantUser(t, ctx, admin, f.Tenant, auth.RoleDepotManager)
	assignDepot(t, ctx, admin, f.Tenant, managerB, f.DepotB)
	stranger := plantUser(t, ctx, admin, other, auth.RoleController)
	var id uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT id FROM app.exception WHERE tenant_id = $1 AND vehicle_id = $2`, f.Tenant, f.VehicleA).Scan(&id))
	path := "/api/exceptions/" + id.String()

	read := func(user uuid.UUID) exceptionRecordBody {
		rec := get(t, h, path, f.Tenant.String(), user.String())
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var body exceptionRecordBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		return body
	}
	body := read(controller)
	require.Equal(t, id, body.Exception.ID)
	require.Equal(t, "RAISED", body.Exception.State)
	require.Len(t, body.Timeline, 1)
	require.Equal(t, "RAISED", body.Timeline[0].StateAfter)
	require.Nil(t, body.Timeline[0].ActorName, "the pass raised it, so the timeline names no one")
	require.Equal(t, []string{"acknowledge", "action", "close", "assign"}, body.Moves)
	require.NotNil(t, body.Assignees)
	offered := map[uuid.UUID]bool{}
	for _, a := range *body.Assignees {
		offered[a.UserID] = true
	}
	require.True(t, offered[controller])
	require.True(t, offered[spare])

	body = read(technician)
	require.Equal(t, []string{}, body.Moves)
	require.Nil(t, body.Assignees)

	for _, c := range []struct {
		path, tenant string
		user         uuid.UUID
	}{
		{path, f.Tenant.String(), managerB},
		{path, other.String(), stranger},
		{"/api/exceptions/" + uuid.NewString(), f.Tenant.String(), controller},
	} {
		rec := get(t, h, c.path, c.tenant, c.user.String())
		require.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
		var ref refusalBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
		require.Equal(t, "not_found", ref.Code)
	}
	rec := get(t, h, "/api/exceptions/not-a-uuid", f.Tenant.String(), controller.String())
	require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())

	// Review Focus 5: a deactivated user is not offered.
	_, err := admin.Exec(ctx, `UPDATE app.app_user SET active = false WHERE id = $1`, spare)
	require.NoError(t, err)
	body = read(controller)
	for _, a := range *body.Assignees {
		require.NotEqual(t, spare, a.UserID)
	}
}

// FR-TYR-017: each exception carries the age of the sheet it was observed
// on, in the fleet's calendar.
func TestListExceptionsCarriesObservedAge(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	requireSeed(t, ctx, admin)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := get(t, h, "/api/exceptions", bacTenant, seedID("controller1").String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var body struct {
		Exceptions []struct {
			RuleCode        string `json:"ruleCode"`
			ObservedAt      string `json:"observedAt"`
			ObservedAgeDays int    `json:"observedAgeDays"`
		} `json:"exceptions"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.NotEmpty(t, body.Exceptions)
	for _, e := range body.Exceptions {
		want := tenantDaysSince(t, ctx, admin, uuid.MustParse(bacTenant), e.ObservedAt)
		require.GreaterOrEqual(t, want, 2, "the premise: the fixture's sheets are days back")
		require.Equal(t, want, e.ObservedAgeDays, e.RuleCode)
	}
}

func TestListExceptionsRefusesMalformedFilters(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "exceptions-params")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	user := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	rec := get(t, h, "/api/exceptions?vehicle=not-a-uuid", tenantID.String(), user.String())
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "invalid_submission", ref.Code)
	require.Equal(t, "vehicle must be a uuid", ref.Message)
	// A severity outside the enum is judged by the cast, canned 422
	// (listDepots does the same with ?type=).
	rec = get(t, h, "/api/exceptions?severity=LOUD", tenantID.String(), user.String())
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
}

func TestListExceptionsIsTenantAndDepotScoped(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "exceptions-scope")
	other, _ := plantTenant(t, ctx, admin, "exceptions-other")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	technician := plantUser(t, ctx, admin, f.Tenant, auth.RoleTechnician)
	assignDepot(t, ctx, admin, f.Tenant, technician, f.DepotA)
	unassigned := plantUser(t, ctx, admin, f.Tenant, auth.RoleTechnician)
	stranger := plantUser(t, ctx, admin, other, auth.RoleController)

	count := func(path, tenant, user string) (int, map[string]any) {
		rec := get(t, h, path, tenant, user)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var body exceptionsBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		return len(body.Exceptions), body.Scope
	}

	n, scope := count("/api/exceptions", f.Tenant.String(), controller.String())
	require.Equal(t, 2, n)
	require.Equal(t, "TENANT", scope["level"])

	n, scope = count("/api/exceptions", f.Tenant.String(), technician.String())
	require.Equal(t, 1, n)
	require.Equal(t, "DEPOTS", scope["level"])
	require.EqualValues(t, 1, scope["depotCount"])

	n, _ = count("/api/exceptions?depot="+f.DepotB.String(), f.Tenant.String(), controller.String())
	require.Equal(t, 1, n)
	// A depot outside the technician's own reads as nothing, not as 403
	// (ADR-0011: not yours and does not exist are the same answer).
	n, _ = count("/api/exceptions?depot="+f.DepotB.String(), f.Tenant.String(), technician.String())
	require.Equal(t, 0, n)
	n, _ = count("/api/exceptions", f.Tenant.String(), unassigned.String())
	require.Equal(t, 0, n)
	n, _ = count("/api/exceptions", other.String(), stranger.String())
	require.Equal(t, 0, n)
}

// Spec D2 and Lead's call 21: the record names a position whose reading in
// the inspection it was last seen on asked for a photograph and has none.
// A photograph on that reading settles it, and an ask on the raising
// inspection alone is history.
func TestExceptionRecordNamesAnOwedPhoto(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "photo-owed")
	h := httpapi.New(s, httpapi.HeaderActorResolver{}, httpapi.WithPhotoStore(newMemStore()))
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	driver := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	_, err := admin.Exec(ctx,
		`INSERT INTO app.exception_rule (tenant_id, code, name, enabled, severity, cleared_by)
		 VALUES ($1, 'FR-EXC-028', 'Damage reported', true, 'WARNING'::app.severity, 'NEVER')`, f.Tenant)
	require.NoError(t, err)

	// One damaged sheet of unit at tyre, the ask recorded as the phone does.
	damaged := func(unit, tyre uuid.UUID, ago time.Duration, asked bool) uuid.UUID {
		tx, err := admin.Begin(ctx)
		require.NoError(t, err)
		defer func() { _ = tx.Rollback(ctx) }()
		var insp, reading uuid.UUID
		require.NoError(t, tx.QueryRow(ctx,
			`INSERT INTO app.inspection (tenant_id, vehicle_id, user_id, client_uuid, started_at, submitted_at, odometer)
			 VALUES ($1, $2, $3, $4, now() - $5 * interval '1 second', now() - $5 * interval '1 second', 60000)
			 RETURNING id`,
			f.Tenant, unit, driver, uuid.New(), int(ago.Seconds())).Scan(&insp))
		require.NoError(t, tx.QueryRow(ctx,
			`INSERT INTO app.reading (tenant_id, inspection_id, vehicle_id, position_id, tyre_id, pressure_kpa,
			                          damage_flag, damage_type)
			 SELECT $1, $2, $3, p.id, $4, 800, true, 'Cut'
			   FROM app.position p JOIN app.vehicle v ON v.configuration_id = p.configuration_id
			  WHERE v.id = $3 AND p.code = '1' RETURNING id`,
			f.Tenant, insp, unit, tyre).Scan(&reading))
		_, err = tx.Exec(ctx,
			`INSERT INTO app.reading_measurement (tenant_id, reading_id, ordinal, position, tread_mm, orientation_known)
			 VALUES ($1, $2, 1, 'OUTER'::app.tread_position, 8.0, true),
			        ($1, $2, 2, 'CENTRE'::app.tread_position, 8.0, true),
			        ($1, $2, 3, 'INNER'::app.tread_position, 8.0, true)`, f.Tenant, reading)
		require.NoError(t, err)
		if asked {
			_, err = tx.Exec(ctx,
				`INSERT INTO app.inspection_warning (tenant_id, inspection_id, reading_id, warning_code, response, source)
				 VALUES ($1, $2, $3, 'FR-INS-039', 'ACKNOWLEDGED', 'CLIENT')`, f.Tenant, insp, reading)
			require.NoError(t, err)
		}
		require.NoError(t, tx.Commit(ctx))
		httpapi.EvaluateAfter(ctx, s, f.Tenant)
		return insp
	}
	owed := func(record uuid.UUID) []string {
		t.Helper()
		got := get(t, h, "/api/exceptions/"+record.String(), f.Tenant.String(), controller.String())
		require.Equal(t, http.StatusOK, got.Code, got.Body.String())
		var body struct {
			PhotoOwed []string `json:"photoOwed"`
		}
		require.NoError(t, json.Unmarshal(got.Body.Bytes(), &body))
		require.NotNil(t, body.PhotoOwed, got.Body.String())
		return body.PhotoOwed
	}

	inspA := damaged(f.VehicleA, f.TyreA, time.Hour, true)
	recA := recordOf(t, ctx, admin, f.Tenant, f.TyreA, "FR-EXC-028")
	require.Equal(t, inspA, recA.Inspection)
	require.Equal(t, []string{"1"}, owed(recA.ID))

	var cli, pos uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT i.client_uuid, r.position_id FROM app.inspection i JOIN app.reading r ON r.inspection_id = i.id
		  WHERE i.id = $1`, inspA).Scan(&cli, &pos))
	up := putRaw(t, h, photoPath(cli, uuid.New(), f.VehicleA, pos, "2026-12-07T08:00:00Z"), f.Tenant, driver, jpeg(16))
	require.Equal(t, http.StatusCreated, up.Code, up.Body.String())
	require.Equal(t, []string{}, owed(recA.ID))

	damaged(f.VehicleB, f.TyreB, 6*time.Hour, true)
	inspB := damaged(f.VehicleB, f.TyreB, time.Hour, false)
	recB := recordOf(t, ctx, admin, f.Tenant, f.TyreB, "FR-EXC-028")
	require.Equal(t, inspB, recB.Inspection)
	require.NotEqual(t, inspB, recB.RaisedInspection)
	require.Equal(t, []string{}, owed(recB.ID))
}
