package httpapi_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/httpapi"
)

type retreadJobBody struct {
	ID          string  `json:"id"`
	TyreID      string  `json:"tyreId"`
	DisplayCode string  `json:"displayCode"`
	DepotName   string  `json:"depotName"`
	SentAt      string  `json:"sentAt"`
	DaysOut     int     `json:"daysOut"`
	PatternID   *string `json:"patternId"`
	PatternName *string `json:"patternName"`
}

func plantOpenRetreadJob(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, sentDaysAgo int) (jobID, tyreID uuid.UUID, depotName string) {
	t.Helper()
	suffix := uuid.NewString()[:8]
	depotName = "retreader-" + suffix
	var depotID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.depot (tenant_id, name, type) VALUES ($1, $2, 'RETREADER'::app.depot_type) RETURNING id`,
		tenantID, depotName,
	).Scan(&depotID))

	var patternID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.tyre_pattern (tenant_id, name, applies_to) VALUES ($1, $2, 'RETREAD') RETURNING id`,
		tenantID, "RETREAD-TEST-"+suffix,
	).Scan(&patternID))

	tyreID = plantTyre(t, ctx, admin, tenantID, "RETREAD-JOB-"+suffix, nil)
	_, err := admin.Exec(ctx,
		`UPDATE app.tyre SET state = 'AT_RETREADER'::app.tyre_state, current_depot_id = $2, pattern_id = $3
		  WHERE id = $1`,
		tyreID, depotID, patternID)
	require.NoError(t, err)

	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.retread_job (tenant_id, tyre_id, retreader_depot_id, sent_at)
		 VALUES ($1, $2, $3,
		         (SELECT app.tenant_today(tn.timezone) FROM app.tenant tn WHERE tn.id = $1) - $4::int)
		 RETURNING id`,
		tenantID, tyreID, depotID, sentDaysAgo,
	).Scan(&jobID))
	return jobID, tyreID, depotName
}

func TestRetreadJobsRequireLogRetread(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "retread-gate")
	jobID, tyreID, depotName := plantOpenRetreadJob(t, ctx, admin, tenantID, 3)
	technician := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	t.Run("a technician is refused", func(t *testing.T) {
		require.Equal(t, http.StatusForbidden,
			get(t, h, "/api/retread-jobs?open=true", tenantID.String(), technician.String()).Code)
	})
	t.Run("a controller reads the open job", func(t *testing.T) {
		rec := get(t, h, "/api/retread-jobs?open=true", tenantID.String(), controller.String())
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

		var jobs []retreadJobBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &jobs))
		require.Len(t, jobs, 1)
		require.Equal(t, jobID.String(), jobs[0].ID)
		require.Equal(t, tyreID.String(), jobs[0].TyreID)
		require.Equal(t, depotName, jobs[0].DepotName)
		require.Equal(t, 3, jobs[0].DaysOut, "daysOut is computed in the tenant's own civil calendar")
	})
}

func TestRetreadJobsRefuseAReadThatDoesNotAskForTheOpenOnes(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "retread-open-only")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	rec := get(t, httpapi.New(s, httpapi.HeaderActorResolver{}), "/api/retread-jobs", tenantID.String(), controller.String())
	require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
}

func TestRetreadJobDaysOutIsTenantLocal(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	east, _ := plantTenantInZone(t, ctx, admin, "retread-tz-east", zoneUTCPlus14)
	west, _ := plantTenantInZone(t, ctx, admin, "retread-tz-west", zoneUTCMinus11)

	for _, tenantID := range []uuid.UUID{east, west} {
		_, _, _ = plantOpenRetreadJob(t, ctx, admin, tenantID, 3)
		controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

		rec := get(t, h, "/api/retread-jobs?open=true", tenantID.String(), controller.String())
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

		var jobs []retreadJobBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &jobs))
		require.Len(t, jobs, 1)
		require.Equal(t, 3, jobs[0].DaysOut, "daysOut is exact in this tenant's own civil calendar")
	}
}

func retreadReturnBody(returnedOn, reportReference, retreadCost, postTreadMm, casingValue string) string {
	return fmt.Sprintf(
		`{"returnedOn":%q,"casingAccepted":true,"reportReference":%q,`+
			`"retreadCost":%q,"postTreadMm":%q,"casingValue":%q}`,
		returnedOn, reportReference, retreadCost, postTreadMm, casingValue)
}

// The cost has three decimals so that a rate divided before the cost is rounded
// to cents differs from the expected one.
func TestLogRetreadReturnPropagates(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "retread-return")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	const retreadThresholdMm = "5.0"
	plantFleetRetreadPolicy(t, ctx, admin, tenantID, 2, retreadThresholdMm)
	jobID, tyreID, _ := plantOpenRetreadJob(t, ctx, admin, tenantID, 3)

	const retreadCost, postTreadMm, casingValue = "2500.005", "12.0", "800.00"

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := post(t, h, "/api/retread-jobs/"+jobID.String()+"/return", tenantID.String(), controller.String(),
		retreadReturnBody(tenantToday(t, ctx, admin, tenantID), "RPT-8841",
			retreadCost, postTreadMm, casingValue))
	require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())

	var expectedRate string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT app.rand_per_mm($1::numeric(12,2), $2::numeric(4,1), $3::numeric)::text`,
		retreadCost, postTreadMm, retreadThresholdMm).Scan(&expectedRate))

	listRec := get(t, h, "/api/tyres", tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, listRec.Code, listRec.Body.String())
	var listed tyresListBody
	require.NoError(t, json.Unmarshal(listRec.Body.Bytes(), &listed))
	var casing *tyreBody
	for i := range listed.Tyres {
		if listed.Tyres[i].ID == tyreID.String() {
			casing = &listed.Tyres[i]
		}
	}
	require.NotNil(t, casing, "the returned casing is back in the register")
	require.Equal(t, "RETREAD", casing.Status)
	require.Equal(t, 1, casing.RetreadCount)
	require.Equal(t, "IN_STOCK", casing.State)
	require.NotNil(t, casing.RandPerMm, "a CONTROLLER holds ViewValuation, so money is projected")
	require.Equal(t, expectedRate, *casing.RandPerMm,
		"the rate on the wire is app.rand_per_mm's own, at the precision it stored")

	var turnaround int
	var reportReference string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT turnaround_days, report_reference FROM app.retread_job WHERE id = $1`,
		jobID).Scan(&turnaround, &reportReference))
	require.Equal(t, 3, turnaround)
	require.Equal(t, "RPT-8841", reportReference)

	var valuations int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.casing_valuation
		  WHERE retread_job_id = $1 AND source = 'RETREADER' AND value = $2::numeric`,
		jobID, casingValue).Scan(&valuations))
	require.Equal(t, 1, valuations)
}

func TestRetreadJobsCarryTheTyresPattern(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "retread-pattern-read")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	jobID, tyreID, _ := plantOpenRetreadJob(t, ctx, admin, tenantID, 3)
	var patternID, patternName string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT p.id::text, p.name FROM app.tyre t JOIN app.tyre_pattern p ON p.id = t.pattern_id WHERE t.id = $1`,
		tyreID).Scan(&patternID, &patternName))
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	read := func() retreadJobBody {
		t.Helper()
		rec := get(t, h, "/api/retread-jobs?open=true", tenantID.String(), controller.String())
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var jobs []retreadJobBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &jobs))
		require.Len(t, jobs, 1)
		require.Equal(t, jobID.String(), jobs[0].ID)
		return jobs[0]
	}
	job := read()
	require.NotNil(t, job.PatternID, "the job carries no patternId")
	require.NotNil(t, job.PatternName, "the job carries no patternName")
	require.Equal(t, patternID, *job.PatternID)
	require.Equal(t, patternName, *job.PatternName)

	_, err := admin.Exec(ctx, `UPDATE app.tyre SET pattern_id = NULL WHERE id = $1`, tyreID)
	require.NoError(t, err)
	job = read()
	require.Nil(t, job.PatternID)
	require.Nil(t, job.PatternName)
}

func TestLogRetreadReturnStoresTheNamedPattern(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "retread-pattern-write")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	plantFleetRetreadPolicy(t, ctx, admin, tenantID, 2, "5.0")
	jobID, tyreID, _ := plantOpenRetreadJob(t, ctx, admin, tenantID, 3)
	var named uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.tyre_pattern (tenant_id, name, applies_to) VALUES ($1, $2, 'RETREAD') RETURNING id`,
		tenantID, "RETREAD-NAMED-"+uuid.NewString()[:8]).Scan(&named))

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	body := fmt.Sprintf(
		`{"returnedOn":%q,"casingAccepted":true,"reportReference":"RPT-PAT",`+
			`"retreadCost":"2500.00","postTreadMm":"12.0","casingValue":"800.00","newPatternId":%q}`,
		tenantToday(t, ctx, admin, tenantID), named.String())
	rec := post(t, h, "/api/retread-jobs/"+jobID.String()+"/return", tenantID.String(), controller.String(), body)
	require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())

	var stored uuid.UUID
	require.NoError(t, admin.QueryRow(ctx, `SELECT pattern_id FROM app.tyre WHERE id = $1`, tyreID).Scan(&stored))
	require.Equal(t, named, stored)
}

func TestLogRetreadRequiresLogRetread(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "retread-return-gate")
	plantFleetRetreadPolicy(t, ctx, admin, tenantID, 2, "4.0")
	jobID, _, _ := plantOpenRetreadJob(t, ctx, admin, tenantID, 1)
	technician := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := post(t, h, "/api/retread-jobs/"+jobID.String()+"/return", tenantID.String(), technician.String(),
		retreadReturnBody(tenantToday(t, ctx, admin, tenantID), "RPT-GATE", "1000.00", "12.0", "500.00"))
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())

	var returnedAt *string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT returned_at::text FROM app.retread_job WHERE id = $1`, jobID).Scan(&returnedAt))
	require.Nil(t, returnedAt, "the refused request closed nothing")
}

func TestRetreadReturnCrossTenantIsInvisible(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantA, _ := plantTenant(t, ctx, admin, "retread-xten-a")
	jobA, tyreA, _ := plantOpenRetreadJob(t, ctx, admin, tenantA, 2)

	tenantB, _ := plantTenant(t, ctx, admin, "retread-xten-b")
	plantFleetRetreadPolicy(t, ctx, admin, tenantB, 2, "4.0")
	controllerB := plantUser(t, ctx, admin, tenantB, auth.RoleController)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := post(t, h, "/api/retread-jobs/"+jobA.String()+"/return", tenantB.String(), controllerB.String(),
		retreadReturnBody(tenantToday(t, ctx, admin, tenantB), "RPT-XTEN", "1000.00", "12.0", "500.00"))
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code,
		"tenant B closed tenant A's retread job: RLS leaked the row (got %s)", rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "TY012", ref.Code)
	require.Equal(t, "no such open retread job in this fleet", ref.Message)

	var returnedAt *string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT returned_at::text FROM app.retread_job WHERE id = $1`, jobA).Scan(&returnedAt))
	require.Nil(t, returnedAt, "tenant A's job is still open")

	var state string
	var retreadCount int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT state::text, retread_count FROM app.tyre WHERE id = $1`, tyreA).Scan(&state, &retreadCount))
	require.Equal(t, "AT_RETREADER", state, "tenant A's casing did not come back")
	require.Zero(t, retreadCount)
}

func TestLogRetreadReturnShapeRefusals(t *testing.T) {
	for _, tc := range []struct {
		name            string
		body            func(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) string
		wantMessagePart string
		checkTyreState  bool
	}{
		{
			name: "malformed returnedOn",
			body: func(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) string {
				return retreadReturnBody("31-12-2026", "RPT-BAD", "1000.00", "12.0", "500.00")
			},
			wantMessagePart: "returnedOn",
		},
		{
			name: "absent casingAccepted",
			body: func(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) string {
				return fmt.Sprintf(`{"returnedOn":%q,"reportReference":"RPT-NODEC"}`,
					tenantToday(t, ctx, admin, tenantID))
			},
			wantMessagePart: "casingAccepted",
			checkTyreState:  true,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			s, admin := testStore(t, ctx)
			tenantID, _ := plantTenant(t, ctx, admin, "retread-shape-refusal")
			controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
			plantFleetRetreadPolicy(t, ctx, admin, tenantID, 2, "4.0")
			jobID, tyreID, _ := plantOpenRetreadJob(t, ctx, admin, tenantID, 1)

			h := httpapi.New(s, httpapi.HeaderActorResolver{})
			rec := post(t, h, "/api/retread-jobs/"+jobID.String()+"/return", tenantID.String(), controller.String(),
				tc.body(t, ctx, admin, tenantID))
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, "invalid_submission", ref.Code)
			require.Contains(t, ref.Message, tc.wantMessagePart)

			var returnedAt *string
			require.NoError(t, admin.QueryRow(ctx,
				`SELECT returned_at::text FROM app.retread_job WHERE id = $1`, jobID).Scan(&returnedAt))
			require.Nil(t, returnedAt, "the refusal never reached the database")

			if tc.checkTyreState {
				var state string
				require.NoError(t, admin.QueryRow(ctx,
					`SELECT state::text FROM app.tyre WHERE id = $1`, tyreID).Scan(&state))
				require.Equal(t, "AT_RETREADER", state, "an absent decision scrapped nothing")
			}
		})
	}
}

func TestLogRetreadReturnRejectedCasingIsScrapped(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "retread-rejected")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	plantFleetRetreadPolicy(t, ctx, admin, tenantID, 2, "4.0")
	jobID, tyreID, _ := plantOpenRetreadJob(t, ctx, admin, tenantID, 2)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := post(t, h, "/api/retread-jobs/"+jobID.String()+"/return", tenantID.String(), controller.String(),
		fmt.Sprintf(`{"returnedOn":%q,"casingAccepted":false,"reportReference":"RPT-REJECT"}`,
			tenantToday(t, ctx, admin, tenantID)))
	require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())

	var state string
	var retreadCount int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT state::text, retread_count FROM app.tyre WHERE id = $1`, tyreID).Scan(&state, &retreadCount))
	require.Equal(t, "SCRAPPED", state)
	require.Zero(t, retreadCount, "a rejection is not a retread")

	var zeroValuations int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.casing_valuation
		  WHERE retread_job_id = $1 AND source = 'RETREADER' AND value = 0`,
		jobID).Scan(&zeroValuations))
	require.Equal(t, 1, zeroValuations, "the rejection is recorded as a valuation, not as an absence")
}

func TestLogRetreadReturnBeforeTheFirstPolicyRowNamesTheDay(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "retread-before-policy")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	_, err := admin.Exec(ctx,
		`INSERT INTO app.threshold_policy (tenant_id, retread_threshold_mm, max_retreads)
		 VALUES ($1, 4.0, 2)`, tenantID)
	require.NoError(t, err)
	jobID, tyreID, _ := plantOpenRetreadJob(t, ctx, admin, tenantID, 3)

	var yesterday string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT (app.tenant_today(tn.timezone) - 1)::text FROM app.tenant tn WHERE tn.id = $1`,
		tenantID).Scan(&yesterday))

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := post(t, h, "/api/retread-jobs/"+jobID.String()+"/return", tenantID.String(), controller.String(),
		retreadReturnBody(yesterday, "RPT-BEFORE", "2500.00", "16.0", "800.00"))
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "TY014", ref.Code)
	require.Equal(t, "no removal threshold is configured for this fleet on "+yesterday, ref.Message)

	var state string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT state::text FROM app.tyre WHERE id = $1`, tyreID).Scan(&state))
	require.Equal(t, "AT_RETREADER", state, "a refused return left the casing at the retreader")
}
