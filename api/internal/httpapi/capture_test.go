package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/httpapi"
	"tyreplatform/api/internal/store"
)

func TestCaptureContextIsCapabilityGatedAndCarriesNoMoney(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "capture")

	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	tests := []struct {
		role auth.Role
		want int
	}{
		{auth.RoleDriver, http.StatusOK},
		{auth.RoleTechnician, http.StatusForbidden},
		{auth.RoleOrgAdmin, http.StatusOK},
	}
	for _, tt := range tests {
		t.Run(string(tt.role), func(t *testing.T) {
			userID := plantUser(t, ctx, admin, f.Tenant, tt.role)
			if tt.role == auth.RoleDriver {
				plantTrip(t, ctx, admin, f.Tenant, f.Horse, userID)
			}
			rec := get(t, h, "/api/capture/vehicles/"+f.Horse.String(), f.Tenant.String(), userID.String())
			require.Equal(t, tt.want, rec.Code, rec.Body.String())

			if tt.want != http.StatusOK {
				return
			}
			var body map[string]any
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))

			t.Run("no money is served", func(t *testing.T) {
				for _, banned := range []string{"randPerMm", "casingValue", "treadValue", "purchasePrice"} {
					require.NotContains(t, rec.Body.String(), banned)
				}
			})

			t.Run("every unit of the rig can be read", func(t *testing.T) {
				rig, ok := body["combination"].(map[string]any)
				require.True(t, ok, "a rig's motive unit served no composition")
				for _, m := range rig["members"].([]any) {
					member := m.(map[string]any)["vehicleId"].(string)
					rec := get(t, h, "/api/capture/vehicles/"+member, f.Tenant.String(), userID.String())
					require.Equal(t, http.StatusOK, rec.Code, member)
				}
			})

			t.Run("the settings that the warnings need are served", func(t *testing.T) {
				cfg, ok := body["config"].(map[string]any)
				require.True(t, ok)
				require.NotNil(t, cfg["wearRateAlertMultiple"], "FR-INS-035 has no multiple")
				require.NotNil(t, cfg["removalThresholdMm"], "FR-INS-036 has no threshold")
				require.NotNil(t, cfg["widthSpreadWarnMm"], "FR-INS-041 has no margin")
				require.NotNil(t, cfg["odometerMaxDailyKm"], "FR-INS-033 has no ceiling")
				require.Equal(t, true, cfg["captureSpares"], "whether spares are captured is tenant configuration")
			})

			t.Run("each position carries what its warnings need", func(t *testing.T) {
				require.NotEmpty(t, body["positions"], "capture cannot proceed without positions")
				var sawRunningTarget bool
				for _, raw := range body["positions"].([]any) {
					pos := raw.(map[string]any)
					_, hasPrev := pos["previousGoverningMm"]
					require.True(t, hasPrev, "FR-INS-034 has no previous reading to compare against")
					_, hasFit := pos["fitmentSincePrevious"]
					require.True(t, hasFit, "FR-INS-034 cannot excuse an increase without fitment state")
					if pos["isSpare"] == true {
						require.Nil(t, pos["targetKpa"], "a spare was given a pressure target")
						require.Nil(t, pos["side"], "a spare was given a side")
						continue
					}
					require.Contains(t, []any{"LEFT", "RIGHT"}, pos["side"],
						"a running position's side was not served")
					if pos["targetKpa"] != nil {
						sawRunningTarget = true
						require.NotNil(t, pos["warnUnderPct"], "FR-INS-037 has no band edge")
						require.NotNil(t, pos["criticalOverPct"], "FR-INS-031a has no confirmation point")
					}
				}
				require.True(t, sawRunningTarget, "no running position was served a target pressure")
			})
		})
	}
}

func capturePositionAndTyre(t *testing.T, ctx context.Context, admin *pgx.Conn, vehicleID uuid.UUID) (uuid.UUID, *uuid.UUID) {
	t.Helper()

	var positionID uuid.UUID
	var tyreID *uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT p.id, f.tyre_id
		   FROM app.position p
		   JOIN app.vehicle v ON v.configuration_id = p.configuration_id
		   LEFT JOIN app.fitment f
		          ON f.position_id = p.id AND f.vehicle_id = v.id AND f.removed_at IS NULL
		  WHERE v.id = $1 AND NOT p.is_spare
		  ORDER BY p.sequence LIMIT 1`,
		vehicleID,
	).Scan(&positionID, &tyreID))
	return positionID, tyreID
}

func captureFixture(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID, vehicleID uuid.UUID) string {
	t.Helper()

	positionID, tyreID := capturePositionAndTyre(t, ctx, admin, vehicleID)

	now := time.Now().UTC()
	payload := map[string]any{
		"client_uuid":      uuid.New().String(),
		"vehicle_id":       vehicleID.String(),
		"started_at":       now.Add(-2 * time.Minute).Format(time.RFC3339),
		"submitted_at":     now.Format(time.RFC3339),
		"odometer_km":      60000,
		"duration_seconds": 120,
		"readings": []map[string]any{
			{
				"vehicle_id":   vehicleID.String(),
				"position_id":  positionID.String(),
				"tyre_id":      tyreID,
				"pressure_kpa": 800,
				"treads":       []float64{8.0, 8.5, 8.2},
			},
		},
	}
	raw, err := json.Marshal(payload)
	require.NoError(t, err)
	return string(raw)
}

func TestOneInspectionSentTwiceAtOnceIsStoredOnce(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	f := plantCaptureFixture(t, ctx, admin, "sent-twice")
	user := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	body := captureFixture(t, ctx, admin, f.Tenant, f.Horse)

	var first uuid.UUID
	var created bool
	var rec *httptest.ResponseRecorder
	require.NoError(t, runWhileWriterHolds(t, ctx, s, admin, store.ActorKey{TenantID: f.Tenant, UserID: user}, writerRace{
		first: func(tx pgx.Tx) error {
			return tx.QueryRow(ctx, `SELECT inspection_id, created FROM app.submit_inspection($1::jsonb)`, body).Scan(&first, &created)
		},
		second: func() error {
			rec = post(t, h, "/api/inspections", f.Tenant.String(), user.String(), body)
			return nil
		},
	}))
	require.True(t, created)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), first.String())
	var stored int
	require.NoError(t, admin.QueryRow(ctx, `SELECT count(*) FROM app.inspection WHERE client_uuid = ($1::jsonb->>'client_uuid')::uuid`, body).Scan(&stored))
	require.Equal(t, 1, stored)
}

func TestSubmitReplayContract(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "submit")
	driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	plantTrip(t, ctx, admin, f.Tenant, f.Horse, driverID)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	payload := withTaskID(t, captureFixture(t, ctx, admin, f.Tenant, f.Horse),
		plantOpenTask(t, ctx, admin, f.Tenant, f.Horse, dueInTheFarFuture))

	first := post(t, h, "/api/inspections", f.Tenant.String(), driverID.String(), payload)
	require.Equal(t, http.StatusCreated, first.Code, first.Body.String())

	var a, b struct {
		InspectionID string `json:"inspectionId"`
	}
	require.NoError(t, json.Unmarshal(first.Body.Bytes(), &a))
	require.NotEmpty(t, a.InspectionID)

	replay := post(t, h, "/api/inspections", f.Tenant.String(), driverID.String(), payload)
	require.Equal(t, http.StatusOK, replay.Code, replay.Body.String())
	require.NoError(t, json.Unmarshal(replay.Body.Bytes(), &b))
	require.Equal(t, a.InspectionID, b.InspectionID, "a replay created a second inspection")
}

func TestSubmitRefusals(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "refuse")
	driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	plantTrip(t, ctx, admin, f.Tenant, f.Horse, driverID)
	techID := plantUser(t, ctx, admin, f.Tenant, auth.RoleTechnician)
	task := plantOpenTask(t, ctx, admin, f.Tenant, f.Horse, dueInTheFarFuture)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	require.Equal(t, http.StatusForbidden,
		post(t, h, "/api/inspections", f.Tenant.String(), techID.String(),
			captureFixture(t, ctx, admin, f.Tenant, f.Horse)).Code,
		"a TECHNICIAN does not hold CaptureInspection")

	require.Equal(t, http.StatusBadRequest,
		post(t, h, "/api/inspections", f.Tenant.String(), driverID.String(), "{not json").Code)

	rec := post(t, h, "/api/inspections", f.Tenant.String(), driverID.String(), `{"vehicle_id":5}`)
	require.Equal(t, http.StatusBadRequest, rec.Code)
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, refusalBody{Code: "malformed_json", Message: "malformed json"}, ref)

	require.Equal(t, http.StatusCreated,
		post(t, h, "/api/inspections", f.Tenant.String(), driverID.String(),
			withTaskID(t, captureFixture(t, ctx, admin, f.Tenant, f.Horse), task)).Code)
	require.Equal(t, http.StatusConflict,
		post(t, h, "/api/inspections", f.Tenant.String(), driverID.String(),
			withTaskID(t, captureFixture(t, ctx, admin, f.Tenant, f.Horse), task)).Code)
}

func TestSubmitRefusesAVehicleIDFormTheCastDoesNotRead(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "vehicle-id-forms")
	driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	plantTrip(t, ctx, admin, f.Tenant, f.Horse, driverID)
	task := plantOpenTask(t, ctx, admin, f.Tenant, f.Horse, dueInTheFarFuture)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	payload := func(set map[string]string) string {
		var body map[string]any
		require.NoError(t, json.Unmarshal([]byte(withTaskID(t, captureFixture(t, ctx, admin, f.Tenant, f.Horse), task)), &body))
		for key, value := range set {
			body[key] = value
		}
		raw, err := json.Marshal(body)
		require.NoError(t, err)
		return string(raw)
	}
	inspections := func() int {
		var n int
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT count(*) FROM app.inspection WHERE vehicle_id = $1`, f.Horse).Scan(&n))
		return n
	}
	planted := inspections()
	id := f.Horse.String()
	var capitalsOnly map[string]any
	require.NoError(t, json.Unmarshal([]byte(payload(map[string]string{"VEHICLE_ID": id})), &capitalsOnly))
	delete(capitalsOnly, "vehicle_id")
	rest, err := json.Marshal(capitalsOnly)
	require.NoError(t, err)
	urnFirst := `{"vehicle_id":"urn:uuid:` + id + `",` + string(rest[1:])
	require.True(t, strings.HasPrefix(urnFirst, `{"vehicle_id":"urn:uuid:`+id+`","VEHICLE_ID":"`+id+`",`), urnFirst)
	for _, tc := range []struct{ name, body string }{
		{"a urn and no other field", `{"vehicle_id":"urn:uuid:` + id + `"}`},
		{"a urn", payload(map[string]string{"vehicle_id": "urn:uuid:" + id})},
		{"an upper-case urn", payload(map[string]string{"vehicle_id": "URN:UUID:" + strings.ToUpper(id)})},
		{"square brackets", payload(map[string]string{"vehicle_id": "[" + id + "]"})},
		{"parentheses", payload(map[string]string{"vehicle_id": "(" + id + ")"})},
		{"a space each side", payload(map[string]string{"vehicle_id": " " + id + " "})},
		{"an opening brace and a closing bracket", payload(map[string]string{"vehicle_id": "{" + id + "]"})},
		{"a urn beside a canonical id under a key in capitals", payload(map[string]string{
			"vehicle_id": "urn:uuid:" + id, "VEHICLE_ID": id,
		})},
		{"a urn before a canonical id under a key in capitals", urnFirst},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := post(t, h, "/api/inspections", f.Tenant.String(), driverID.String(), tc.body)
			require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, refusalBody{Code: "malformed_json", Message: "malformed json"}, ref)
		})
	}
	require.Equal(t, planted, inspections(), "a refused submit lands no inspection")

	braced := post(t, h, "/api/inspections", f.Tenant.String(), driverID.String(),
		payload(map[string]string{"vehicle_id": "{" + id + "}"}))
	require.Equal(t, http.StatusCreated, braced.Code, braced.Body.String())
	require.Equal(t, planted+1, inspections(), "the braced id is stored as the unit's own")
	for _, form := range []string{strings.ToUpper(id), strings.ReplaceAll(id, "-", "")} {
		t.Run(form, func(t *testing.T) {
			rec := post(t, h, "/api/inspections", f.Tenant.String(), driverID.String(),
				payload(map[string]string{"vehicle_id": form}))
			require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, "TY003", ref.Code, "a 409 from the window check, not a unique or exclusion violation")
		})
	}
}

func TestSubmitUnknownVehicleIsUnprocessable(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "unknownveh")
	controllerID := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	var body map[string]any
	require.NoError(t, json.Unmarshal([]byte(captureFixture(t, ctx, admin, f.Tenant, f.Horse)), &body))
	body["vehicle_id"] = uuid.New().String()
	raw, err := json.Marshal(body)
	require.NoError(t, err)

	requireNotVisible(t, post(t, h, "/api/inspections", f.Tenant.String(), controllerID.String(), string(raw)))
}

func plantUnrelatedVehicle(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) (uuid.UUID, uuid.UUID) {
	t.Helper()
	suffix := uuid.NewString()[:8]

	var configID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.axle_configuration (tenant_id, code, name, axle_count)
		 VALUES ($1, $2, 'unrelated test rig', 1) RETURNING id`,
		tenantID, "UNRELATED-"+suffix,
	).Scan(&configID))

	var positionID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.position
		   (tenant_id, configuration_id, code, sequence, axle_number, axle_class, side, slot, is_spare)
		 VALUES ($1, $2, '1L', 1, 1, 'STEER'::app.axle_class, 'LEFT'::app.side, 'SINGLE'::app.fitment_slot, false)
		 RETURNING id`,
		tenantID, configID,
	).Scan(&positionID))

	var vehicleID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, unit_kind) VALUES ($1, $2, $3, 'HORSE'::app.unit_kind) RETURNING id`,
		tenantID, "UNRELATED-"+suffix, configID,
	).Scan(&vehicleID))

	return vehicleID, positionID
}

func TestSubmitAuthorizesEveryVehicleInASuperlinkPayload(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "superlink")
	driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	plantTrip(t, ctx, admin, f.Tenant, f.Horse, driverID)
	task := plantOpenTask(t, ctx, admin, f.Tenant, f.Horse, dueInTheFarFuture)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	var body map[string]any
	require.NoError(t, json.Unmarshal([]byte(withTaskID(t, captureFixture(t, ctx, admin, f.Tenant, f.Horse), task)), &body))

	trailerPositionID, trailerTyreID := capturePositionAndTyre(t, ctx, admin, f.Trailer)
	readings, ok := body["readings"].([]any)
	require.True(t, ok)
	body["readings"] = append(readings, map[string]any{
		"vehicle_id":   f.Trailer.String(),
		"position_id":  trailerPositionID.String(),
		"tyre_id":      trailerTyreID,
		"pressure_kpa": 800,
		"treads":       []float64{7.0, 7.5, 7.2},
	})
	raw, err := json.Marshal(body)
	require.NoError(t, err)

	rec := post(t, h, "/api/inspections", f.Tenant.String(), driverID.String(), string(raw))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
}

func TestSubmitRefusesReadingAgainstUnauthorizedVehicle(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "unauth-reading")
	driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	plantTrip(t, ctx, admin, f.Tenant, f.Horse, driverID)
	unrelatedVehicleID, unrelatedPositionID := plantUnrelatedVehicle(t, ctx, admin, f.Tenant)
	task := plantOpenTask(t, ctx, admin, f.Tenant, f.Horse, dueInTheFarFuture)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	var body map[string]any
	require.NoError(t, json.Unmarshal([]byte(withTaskID(t, captureFixture(t, ctx, admin, f.Tenant, f.Horse), task)), &body))
	readings, ok := body["readings"].([]any)
	require.True(t, ok)
	body["readings"] = append(readings, map[string]any{
		"vehicle_id":   unrelatedVehicleID.String(),
		"position_id":  unrelatedPositionID.String(),
		"pressure_kpa": 800,
		"treads":       []float64{7.0, 7.5, 7.2},
	})
	raw, err := json.Marshal(body)
	require.NoError(t, err)

	inspections := func() int {
		var n int
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT count(*) FROM app.inspection WHERE tenant_id = $1`, f.Tenant).Scan(&n))
		return n
	}
	before := inspections()
	requireNotVisible(t, post(t, h, "/api/inspections", f.Tenant.String(), driverID.String(), string(raw)))
	require.Equal(t, before, inspections(), "the refused sheet stored an inspection")
}

func TestSubmitEndpointIsRateLimited(t *testing.T) {
	h := httpapi.New(nil, httpapi.HeaderActorResolver{})
	tenant := uuid.NewString()
	user := uuid.NewString()

	var sawAllowed, saw429 bool
	for i := 0; i < 61 && !saw429; i++ {
		rec := post(t, h, "/api/inspections", tenant, user, "{not json")
		switch rec.Code {
		case http.StatusTooManyRequests:
			saw429 = true
		case http.StatusBadRequest:
			sawAllowed = true
		default:
			t.Fatalf("request %d: unexpected status %d: %s", i, rec.Code, rec.Body.String())
		}
	}
	require.True(t, sawAllowed, "an earlier request in the run must not have been refused")
	require.True(t, saw429, "the account limit must eventually refuse this single user")
}

func TestSubmitUnretryableShapesAreClientErrors(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "unretryable")
	driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	plantTrip(t, ctx, admin, f.Tenant, f.Horse, driverID)
	controllerID := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	task := plantOpenTask(t, ctx, admin, f.Tenant, f.Horse, dueInTheFarFuture)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	firstReading := func(body map[string]any) map[string]any {
		return body["readings"].([]any)[0].(map[string]any)
	}

	tests := []struct {
		name                string
		mutate              func(map[string]any)
		wantCode            string
		wantMessageContains string
		asController        bool
	}{
		{"a tyre_id this tenant cannot see", func(b map[string]any) {
			firstReading(b)["tyre_id"] = uuid.NewString()
		}, "invalid_submission", "refused as invalid", false},
		{"a combination_id this tenant cannot see", func(b map[string]any) {
			b["combination_id"] = uuid.NewString()
		}, "invalid_submission", "refused as invalid", true},
		{"a client_uuid that is not a uuid", func(b map[string]any) {
			b["client_uuid"] = "not-a-uuid"
		}, "invalid_submission", "refused as invalid", true},
		{"a NUL in a note", func(b map[string]any) {
			b["note"] = "a\x00b"
		}, "invalid_submission", "refused as invalid", false},
		{"a tread just past FR-INS-030's range", func(b map[string]any) {
			firstReading(b)["treads"] = []float64{8.0, 35.1, 8.2}
		}, "TY005", "is outside the accepted range of 0 to", false},
		{"a pressure just past FR-INS-031's range", func(b map[string]any) {
			firstReading(b)["pressure_kpa"] = 1201
		}, "TY005", "kPa is outside the accepted range", false},
		{"a null inside treads", func(b map[string]any) {
			firstReading(b)["treads"] = []any{8.0, nil, 8.2}
		}, "TY005", "is not a number", false},
		{"no readings at all", func(b map[string]any) {
			delete(b, "readings")
		}, "TY005", "carries no readings array", false},
		{"an empty readings array", func(b map[string]any) {
			b["readings"] = []any{}
		}, "TY005", "carries an empty readings array", false},
		{"a task_id that is not a uuid", func(b map[string]any) {
			b["task_id"] = "not-a-uuid"
		}, "invalid_submission", "refused as invalid", false},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			var body map[string]any
			require.NoError(t, json.Unmarshal(
				[]byte(captureFixture(t, ctx, admin, f.Tenant, f.Horse)), &body))
			body["task_id"] = task.String()
			tc.mutate(body)
			raw, err := json.Marshal(body)
			require.NoError(t, err)

			actor := driverID
			if tc.asController {
				actor = controllerID
			}
			rec := post(t, h, "/api/inspections", f.Tenant.String(), actor.String(), string(raw))
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			ref := decodeRefusal(t, rec.Body.Bytes())
			require.Equal(t, tc.wantCode, ref.Code, rec.Body.String())
			require.Contains(t, ref.Message, tc.wantMessageContains, rec.Body.String())
		})
	}
}

func TestCaptureContextCarriesPreviousReadingAge(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	requireSeed(t, ctx, admin)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := get(t, h, "/api/capture/vehicles/"+seedID("veh1").String(), bacTenant, seedID("controller1").String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var body struct {
		Positions []struct {
			Code                   string  `json:"code"`
			PreviousReadingAt      *string `json:"previousReadingAt"`
			PreviousReadingAgeDays *int    `json:"previousReadingAgeDays"`
		} `json:"positions"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	read := 0
	for _, p := range body.Positions {
		if p.PreviousReadingAt == nil {
			require.Nil(t, p.PreviousReadingAgeDays, p.Code)
			continue
		}
		want := tenantDaysSince(t, ctx, admin, uuid.MustParse(bacTenant), *p.PreviousReadingAt)
		require.GreaterOrEqual(t, want, 2, "the premise: %s was read days back", p.Code)
		require.NotNil(t, p.PreviousReadingAgeDays, p.Code)
		require.Equal(t, want, *p.PreviousReadingAgeDays, p.Code)
		read++
	}
	require.Positive(t, read, "the fixture's veh1 has read positions")
}

func TestCaptureContextServesTheLastOdometerReading(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "odometer")
	driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	plantTrip(t, ctx, admin, f.Tenant, f.Horse, driverID)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	read := func(t *testing.T) struct {
		LastOdometerKm      *int64     `json:"lastOdometerKm"`
		LastOdometerAt      *time.Time `json:"lastOdometerAt"`
		LastOdometerAgeDays *int       `json:"lastOdometerAgeDays"`
	} {
		t.Helper()
		rec := get(t, h, "/api/capture/vehicles/"+f.Horse.String(),
			f.Tenant.String(), driverID.String())
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var body struct {
			LastOdometerKm      *int64     `json:"lastOdometerKm"`
			LastOdometerAt      *time.Time `json:"lastOdometerAt"`
			LastOdometerAgeDays *int       `json:"lastOdometerAgeDays"`
		}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		return body
	}

	t.Run("a unit with no reading serves none", func(t *testing.T) {
		before := read(t)
		require.Nil(t, before.LastOdometerKm)
		require.Nil(t, before.LastOdometerAt)
		require.Nil(t, before.LastOdometerAgeDays)
	})

	for _, r := range []struct {
		daysAgo int
		km      int64
	}{
		{5, 110000},
		{30, 100000},
	} {
		_, err := admin.Exec(ctx,
			`INSERT INTO app.vehicle_odometer_reading
			   (tenant_id, vehicle_id, reading_date, odometer_km, source)
			 VALUES ($1, $2, (now() AT TIME ZONE 'UTC')::date - $3::int, $4, 'MANUAL')`,
			f.Tenant, f.Horse, r.daysAgo, r.km)
		require.NoError(t, err)
	}

	t.Run("the reading of the latest day is served with its date", func(t *testing.T) {
		after := read(t)
		require.NotNil(t, after.LastOdometerKm)
		require.Equal(t, int64(110000), *after.LastOdometerKm)
		require.NotNil(t, after.LastOdometerAt)
		wantDate := time.Now().UTC().AddDate(0, 0, -5).Format("2006-01-02")
		require.Equal(t, wantDate, after.LastOdometerAt.UTC().Format("2006-01-02"))
	})
}

func TestCaptureContextServesTheHigherOfTwoReadingsOnOneDay(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	for _, order := range [][]int64{{125000, 120000}, {120000, 125000}} {
		t.Run(fmt.Sprintf("planted %d then %d", order[0], order[1]), func(t *testing.T) {
			f := plantCaptureFixture(t, ctx, admin,
				fmt.Sprintf("odometer-tie-%d", order[0]))
			driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
			plantTrip(t, ctx, admin, f.Tenant, f.Horse, driverID)
			for i, km := range order {
				_, err := admin.Exec(ctx,
					`INSERT INTO app.vehicle_odometer_reading
					   (tenant_id, vehicle_id, reading_date, odometer_km, source)
					 VALUES ($1, $2, (now() AT TIME ZONE 'UTC')::date - 2, $3, $4)`,
					f.Tenant, f.Horse, km, []string{"MANUAL", "FUEL_RECORD"}[i])
				if i == 1 && km < order[0] {
					var pgErr *pgconn.PgError
					require.ErrorAs(t, err, &pgErr, "a lower second reading on the day was written")
					require.Equal(t, "TY001", pgErr.Code, pgErr.Message)
					continue
				}
				require.NoError(t, err)
			}

			rec := get(t, h, "/api/capture/vehicles/"+f.Horse.String(),
				f.Tenant.String(), driverID.String())
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			var body struct {
				LastOdometerKm *int64 `json:"lastOdometerKm"`
				OdometerBaseKm *int64 `json:"odometerBaseKm"`
			}
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
			require.NotNil(t, body.LastOdometerKm)
			require.Equal(t, int64(125000), *body.LastOdometerKm,
				"the lower of two readings on the last day was served as the last one")
			require.NotNil(t, body.OdometerBaseKm)
			require.Equal(t, int64(125000), *body.OdometerBaseKm,
				"the lower of two readings on the base day was served as FR-INS-033's base")
		})
	}
}

func TestCaptureContextServesTheOdometerBaseFromAnEarlierDay(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "odometer-base")
	driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	plantTrip(t, ctx, admin, f.Tenant, f.Horse, driverID)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	read := func(t *testing.T) (base *int64, age *int) {
		t.Helper()
		rec := get(t, h, "/api/capture/vehicles/"+f.Horse.String(),
			f.Tenant.String(), driverID.String())
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var body struct {
			OdometerBaseKm      *int64 `json:"odometerBaseKm"`
			OdometerBaseAgeDays *int   `json:"odometerBaseAgeDays"`
		}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		return body.OdometerBaseKm, body.OdometerBaseAgeDays
	}

	plant := func(t *testing.T, daysAgo int, km int64, source string) {
		t.Helper()
		_, err := admin.Exec(ctx,
			`INSERT INTO app.vehicle_odometer_reading
			   (tenant_id, vehicle_id, reading_date, odometer_km, source)
			 SELECT id, $2, app.tenant_today(timezone) - $3::int, $4, $5
			   FROM app.tenant WHERE id = $1`,
			f.Tenant, f.Horse, daysAgo, km, source)
		require.NoError(t, err)
	}

	plant(t, 0, 100500, "FUEL_RECORD")
	base, age := read(t)
	require.Nil(t, base, "a reading dated today was served as FR-INS-033's base")
	require.Nil(t, age, "no base, yet an age was served")

	plant(t, 1, 100000, "MANUAL")
	base, age = read(t)
	require.NotNil(t, base, "yesterday's reading did not reach FR-INS-033's base")
	require.Equal(t, int64(100000), *base, "today's reading was served as FR-INS-033's base")
	require.NotNil(t, age)
	require.Equal(t, 1, *age, "the base's age is counted in this fleet's own calendar")
}

func TestCaptureContextCountsTheOdometerAgeInTheFleetsDays(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	for _, zone := range []string{zoneUTCPlus14, zoneUTCMinus11} {
		t.Run(zone, func(t *testing.T) {
			f := plantCaptureFixture(t, ctx, admin, "odometer-age")
			_, err := admin.Exec(ctx, `UPDATE app.tenant SET timezone = $2 WHERE id = $1`, f.Tenant, zone)
			require.NoError(t, err)
			driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
			plantTrip(t, ctx, admin, f.Tenant, f.Horse, driverID)

			_, err = admin.Exec(ctx,
				`INSERT INTO app.vehicle_odometer_reading
				   (tenant_id, vehicle_id, reading_date, odometer_km, source)
				 SELECT id, $2, app.tenant_today(timezone) - 3, 100000, 'MANUAL'
				   FROM app.tenant WHERE id = $1`,
				f.Tenant, f.Horse)
			require.NoError(t, err)

			rec := get(t, h, "/api/capture/vehicles/"+f.Horse.String(),
				f.Tenant.String(), driverID.String())
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			var body struct {
				LastOdometerAgeDays *int `json:"lastOdometerAgeDays"`
			}
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
			require.NotNil(t, body.LastOdometerAgeDays, "a dated reading served no age")
			require.Equal(t, 3, *body.LastOdometerAgeDays, "the age is counted in this fleet's own calendar")
		})
	}
}

func captureBetween(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID, vehicleID uuid.UUID,
	started, submitted time.Time) map[string]any {
	t.Helper()
	var body map[string]any
	require.NoError(t, json.Unmarshal([]byte(captureFixture(t, ctx, admin, tenantID, vehicleID)), &body))
	body["started_at"] = started.UTC().Format(time.RFC3339Nano)
	body["submitted_at"] = submitted.UTC().Format(time.RFC3339Nano)
	return body
}

func plantTripSpan(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID, motiveID, userID uuid.UUID,
	startedAgo, endedAgo string) {
	t.Helper()
	_, err := admin.Exec(ctx,
		`INSERT INTO app.trip (tenant_id, vehicle_id, user_id, started_at, ended_at)
		 VALUES ($1, $2, $3, now() - $4::interval, now() - $5::interval)`,
		tenantID, motiveID, userID, startedAgo, endedAgo)
	require.NoError(t, err)
}

func postCapture(t *testing.T, h http.Handler, tenantID, actor uuid.UUID, body map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	raw, err := json.Marshal(body)
	require.NoError(t, err)
	return post(t, h, "/api/inspections", tenantID.String(), actor.String(), string(raw))
}

func requireNotVisible(t *testing.T, rec *httptest.ResponseRecorder) {
	t.Helper()
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	require.Equal(t, "TY007", decodeRefusal(t, rec.Body.Bytes()).Code, rec.Body.String())
}

func TestSubmitAcceptsATripClosedDuringTheCapture(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "window-closed")
	driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	plantTripSpan(t, ctx, admin, f.Tenant, f.Horse, driverID, "2 hours", "30 minutes")
	task := plantOpenTask(t, ctx, admin, f.Tenant, f.Horse, dueInTheFarFuture)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	now := time.Now()
	body := captureBetween(t, ctx, admin, f.Tenant, f.Horse, now.Add(-40*time.Minute), now.Add(-10*time.Minute))
	body["task_id"] = task.String()
	rec := postCapture(t, h, f.Tenant, driverID, body)
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
}

func TestSubmitRefusesAUnitHeldAtNoInstantOfTheCapture(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "window-never")
	driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	plantTripSpan(t, ctx, admin, f.Tenant, f.Horse, driverID, "3 hours", "2 hours")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	now := time.Now()
	requireNotVisible(t, postCapture(t, h, f.Tenant, driverID,
		captureBetween(t, ctx, admin, f.Tenant, f.Horse, now.Add(-time.Hour), now)))
}

func TestSubmitAcceptsANomineeWhoseTaskWasCancelled(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "window-cancelled")
	driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	var taskID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.inspection_task (tenant_id, vehicle_id, due_at, created_at)
		 VALUES ($1, $2, now() + interval '1 day', now() - interval '2 hours') RETURNING id`,
		f.Tenant, f.Horse).Scan(&taskID))
	_, err := admin.Exec(ctx,
		`INSERT INTO app.inspection_task_nomination (tenant_id, task_id, user_id, nominated_at)
		 VALUES ($1, $2, $3, now() - interval '1 hour')`, f.Tenant, taskID, driverID)
	require.NoError(t, err)

	now := time.Now()
	body := captureBetween(t, ctx, admin, f.Tenant, f.Horse, now.Add(-30*time.Minute), now)
	body["task_id"] = taskID.String()
	_, err = admin.Exec(ctx,
		`UPDATE app.inspection_task SET state = 'CANCELLED', cancelled_reason = 'test' WHERE id = $1`, taskID)
	require.NoError(t, err)

	rec := postCapture(t, h, f.Tenant, driverID, body)
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var state string
	var completedBy *uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT state::text, completed_inspection_id FROM app.inspection_task WHERE id = $1`, taskID).
		Scan(&state, &completedBy))
	require.Equal(t, "CANCELLED", state)
	require.Nil(t, completedBy)
}

func TestSubmitAcceptsALongCaptureOnItsLastPart(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "window-long")
	driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	_, err := admin.Exec(ctx,
		`INSERT INTO app.trip (tenant_id, vehicle_id, user_id, started_at)
		 VALUES ($1, $2, $3, now() - interval '5 hours')`, f.Tenant, f.Horse, driverID)
	require.NoError(t, err)
	task := plantOpenTask(t, ctx, admin, f.Tenant, f.Horse, dueInTheFarFuture)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	now := time.Now()
	body := captureBetween(t, ctx, admin, f.Tenant, f.Horse, now.Add(-14*time.Hour), now)
	body["task_id"] = task.String()
	rec := postCapture(t, h, f.Tenant, driverID, body)
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
}

func TestSubmitRefusesALongCaptureHeldOnlyEarly(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "window-early")
	driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	plantTripSpan(t, ctx, admin, f.Tenant, f.Horse, driverID, "14 hours", "13 hours")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	now := time.Now()
	requireNotVisible(t, postCapture(t, h, f.Tenant, driverID,
		captureBetween(t, ctx, admin, f.Tenant, f.Horse, now.Add(-14*time.Hour), now)))
}

func TestSubmitRefusesAPayloadWithNoStartedAt(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "window-nostart")
	driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	plantTrip(t, ctx, admin, f.Tenant, f.Horse, driverID)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	now := time.Now()
	body := captureBetween(t, ctx, admin, f.Tenant, f.Horse, now.Add(-2*time.Minute), now)
	delete(body, "started_at")
	rec := postCapture(t, h, f.Tenant, driverID, body)
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	ref := decodeRefusal(t, rec.Body.Bytes())
	require.Equal(t, "TY005", ref.Code)
	require.Equal(t, "the payload carries no started_at", ref.Message)
}

func TestSubmitRefusesAnAbsentSpareOnAnUnheldUnit(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "window-spare")
	driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	plantTrip(t, ctx, admin, f.Tenant, f.Horse, driverID)
	unrelatedID, unrelatedPos := plantUnrelatedVehicle(t, ctx, admin, f.Tenant)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	now := time.Now()
	body := captureBetween(t, ctx, admin, f.Tenant, f.Horse, now.Add(-2*time.Minute), now)
	body["absent_spares"] = []map[string]any{
		{"vehicle_id": unrelatedID.String(), "position_id": unrelatedPos.String()},
	}
	requireNotVisible(t, postCapture(t, h, f.Tenant, driverID, body))
}

func TestSubmitRefusesACombinationNotOfferedToTheUnit(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "window-rig")
	driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	plantTrip(t, ctx, admin, f.Tenant, f.Horse, driverID)
	unrelatedID, _ := plantUnrelatedVehicle(t, ctx, admin, f.Tenant)
	var otherRig uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.combination (tenant_id, motive_vehicle_id, effective_from)
		 VALUES ($1, $2, now() - interval '1 hour') RETURNING id`, f.Tenant, unrelatedID).Scan(&otherRig))
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	now := time.Now()
	body := captureBetween(t, ctx, admin, f.Tenant, f.Horse, now.Add(-2*time.Minute), now)
	body["combination_id"] = otherRig.String()
	requireNotVisible(t, postCapture(t, h, f.Tenant, driverID, body))
}

func TestSubmitAcceptsASoloCaptureWithANullCombination(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "window-solo")
	driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	plantTrip(t, ctx, admin, f.Tenant, f.Horse, driverID)
	task := plantOpenTask(t, ctx, admin, f.Tenant, f.Horse, dueInTheFarFuture)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	now := time.Now()
	body := captureBetween(t, ctx, admin, f.Tenant, f.Horse, now.Add(-2*time.Minute), now)
	body["task_id"] = task.String()
	body["combination_id"] = nil
	rec := postCapture(t, h, f.Tenant, driverID, body)
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
}

func TestSubmitReplayIsAnsweredAfterTheTripEnds(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "window-replay-ended")
	driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	trip := plantTrip(t, ctx, admin, f.Tenant, f.Horse, driverID)
	task := plantOpenTask(t, ctx, admin, f.Tenant, f.Horse, dueInTheFarFuture)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	now := time.Now()
	body := captureBetween(t, ctx, admin, f.Tenant, f.Horse, now.Add(-2*time.Minute), now)
	body["task_id"] = task.String()
	inspectionID := func(rec *httptest.ResponseRecorder) string {
		var answer struct {
			InspectionID string `json:"inspectionId"`
		}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &answer))
		return answer.InspectionID
	}
	first := postCapture(t, h, f.Tenant, driverID, body)
	require.Equal(t, http.StatusCreated, first.Code, first.Body.String())

	_, err := admin.Exec(ctx, `UPDATE app.trip SET ended_at = now() WHERE id = $1`, trip)
	require.NoError(t, err)
	require.Equal(t, http.StatusForbidden,
		get(t, h, contextPath(f.Horse, nil), f.Tenant.String(), driverID.String()).Code,
		"the control: the driver no longer holds the unit")

	replay := postCapture(t, h, f.Tenant, driverID, body)
	require.Equal(t, http.StatusOK, replay.Code, replay.Body.String())
	require.NotEmpty(t, inspectionID(first))
	require.Equal(t, inspectionID(first), inspectionID(replay))
}

func TestSubmitReplayIsAnsweredWhenTheDriverHeldTheUnitAtNoInstant(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "window-replay")
	driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	now := time.Now()
	body := captureBetween(t, ctx, admin, f.Tenant, f.Horse, now.Add(-3*time.Hour), now.Add(-170*time.Minute))
	var stored uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.inspection (tenant_id, vehicle_id, user_id, client_uuid, started_at, submitted_at)
		 VALUES ($1, $2, $3, $4, now() - interval '3 hours', now() - interval '170 minutes') RETURNING id`,
		f.Tenant, f.Horse, driverID, body["client_uuid"]).Scan(&stored))

	rec := postCapture(t, h, f.Tenant, driverID, body)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var got struct {
		InspectionID string `json:"inspectionId"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &got))
	require.Equal(t, stored.String(), got.InspectionID)
}

func TestSubmitByAControllerNeedsNoTrip(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "window-controller")
	controllerID := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	now := time.Now()
	rec := postCapture(t, h, f.Tenant, controllerID,
		captureBetween(t, ctx, admin, f.Tenant, f.Horse, now.Add(-2*time.Minute), now))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
}

const dueInTheFarFuture = "2099-01-01T21:59:59Z"

func withTaskID(t *testing.T, submission string, task uuid.UUID) string {
	t.Helper()
	var body map[string]any
	require.NoError(t, json.Unmarshal([]byte(submission), &body))
	body["task_id"] = task.String()
	raw, err := json.Marshal(body)
	require.NoError(t, err)
	return string(raw)
}

func TestSubmitByAScopedActorMustCiteATaskItCovers(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	for _, tc := range []struct {
		name string
		role auth.Role
		cite func(t *testing.T, tenantID uuid.UUID, body map[string]any) string
	}{
		{"no task key", auth.RoleDriver, func(_ *testing.T, _ uuid.UUID, body map[string]any) string {
			delete(body, "task_id")
			return "this inspection names no inspection task"
		}},
		{"a null task", auth.RoleDriver, func(_ *testing.T, _ uuid.UUID, body map[string]any) string {
			body["task_id"] = nil
			return "this inspection names no inspection task"
		}},
		{"an unknown task", auth.RoleDriver, func(_ *testing.T, _ uuid.UUID, body map[string]any) string {
			body["task_id"] = uuid.NewString()
			return "this inspection names a task that is not in this fleet"
		}},
		{"a task it does not cover", auth.RoleDriver, func(t *testing.T, tenantID uuid.UUID, body map[string]any) string {
			other, _ := plantUnrelatedVehicle(t, ctx, admin, tenantID)
			body["task_id"] = plantOpenTask(t, ctx, admin, tenantID, other, dueInTheFarFuture).String()
			var fleet string
			require.NoError(t, admin.QueryRow(ctx,
				`SELECT fleet_number FROM app.vehicle WHERE id = $1`, other).Scan(&fleet))
			return "this inspection names a task on " + fleet + ", which it does not cover"
		}},
		{"a depot manager, no task", auth.RoleDepotManager, func(_ *testing.T, _ uuid.UUID, body map[string]any) string {
			delete(body, "task_id")
			return "this inspection names no inspection task"
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := plantCaptureFixture(t, ctx, admin, "cite-task")
			actor := plantUser(t, ctx, admin, f.Tenant, tc.role)
			plantTrip(t, ctx, admin, f.Tenant, f.Horse, actor)
			inspections := func() int {
				var n int
				require.NoError(t, admin.QueryRow(ctx,
					`SELECT count(*) FROM app.inspection WHERE vehicle_id = $1`, f.Horse).Scan(&n))
				return n
			}
			before := inspections()

			now := time.Now()
			body := captureBetween(t, ctx, admin, f.Tenant, f.Horse, now.Add(-2*time.Minute), now)
			want := tc.cite(t, f.Tenant, body)
			rec := postCapture(t, h, f.Tenant, actor, body)
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			require.Equal(t, refusalBody{Code: "TY029", Message: want}, decodeRefusal(t, rec.Body.Bytes()))
			require.Equal(t, before, inspections(), "a refused submit stores nothing")
		})
	}
}

func TestSubmitOnAUnitNeverHeldIsNotVisibleWhateverItsTask(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "cite-never-held")
	driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	task := plantOpenTask(t, ctx, admin, f.Tenant, f.Horse, dueInTheFarFuture)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	now := time.Now()
	body := captureBetween(t, ctx, admin, f.Tenant, f.Horse, now.Add(-2*time.Minute), now)
	requireNotVisible(t, postCapture(t, h, f.Tenant, driverID, body))
	body["task_id"] = task.String()
	requireNotVisible(t, postCapture(t, h, f.Tenant, driverID, body))
}

func TestCaptureContextAdmitsAResumedDraftsWindow(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "resume")
	driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	controllerID := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	plantTripSpan(t, ctx, admin, f.Tenant, f.Horse, driverID, "2 hours", "10 minutes")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	read := func(t *testing.T, unit, actor uuid.UUID, startedAgo *time.Duration) int {
		t.Helper()
		var startedAt *time.Time
		if startedAgo != nil {
			at := time.Now().Add(-*startedAgo)
			startedAt = &at
		}
		return get(t, h, contextPath(unit, startedAt), f.Tenant.String(), actor.String()).Code
	}
	twenty, five := 20*time.Minute, 5*time.Minute

	t.Run("a draft begun during the trip opens the rig", func(t *testing.T) {
		require.Equal(t, http.StatusOK, read(t, f.Horse, driverID, &twenty))
		require.Equal(t, http.StatusOK, read(t, f.Trailer, driverID, &twenty))
	})
	t.Run("nothing opens once the trip has ended", func(t *testing.T) {
		require.Equal(t, http.StatusForbidden, read(t, f.Horse, driverID, nil))
		require.Equal(t, http.StatusForbidden, read(t, f.Horse, driverID, &five), "a draft begun after the end")
	})
	t.Run("a start that is no instant is refused", func(t *testing.T) {
		rec := get(t, h, "/api/capture/vehicles/"+f.Horse.String()+"?startedAt=yesterday", f.Tenant.String(), driverID.String())
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
		ref := decodeRefusal(t, rec.Body.Bytes())
		require.Equal(t, "invalid_submission", ref.Code)
		require.Contains(t, ref.Message, "startedAt")
	})
	t.Run("a nominee keeps a draft begun before another driver's trip", func(t *testing.T) {
		nominee := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
		other := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
		unrelated, _ := plantUnrelatedVehicle(t, ctx, admin, f.Tenant)
		var taskID uuid.UUID
		require.NoError(t, admin.QueryRow(ctx,
			`INSERT INTO app.inspection_task (tenant_id, vehicle_id, due_at, created_at)
			 VALUES ($1, $2, now() + interval '1 day', now() - interval '2 hours') RETURNING id`,
			f.Tenant, unrelated).Scan(&taskID))
		plantNomination(t, ctx, admin, f.Tenant, taskID, nominee)
		_, err := admin.Exec(ctx,
			`INSERT INTO app.trip (tenant_id, vehicle_id, user_id, started_at)
			 VALUES ($1, $2, $3, now() - interval '10 minutes')`, f.Tenant, unrelated, other)
		require.NoError(t, err)
		require.Equal(t, http.StatusOK, read(t, unrelated, nominee, &twenty))
		require.Equal(t, http.StatusForbidden, read(t, unrelated, nominee, nil))
	})
	t.Run("a controller needs no trip", func(t *testing.T) {
		require.Equal(t, http.StatusOK, read(t, f.Horse, controllerID, nil))
		require.Equal(t, http.StatusOK, read(t, f.Horse, controllerID, &twenty))
	})
}

func requireDaysDiffer(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, at time.Time) {
	t.Helper()
	var tenants, utc string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT ($2::timestamptz AT TIME ZONE timezone)::date::text, ($2::timestamptz AT TIME ZONE 'UTC')::date::text
		   FROM app.tenant WHERE id = $1`, tenantID, at).Scan(&tenants, &utc))
	require.NotEqual(t, utc, tenants, "%s is one day in both calendars, so it cannot tell them apart", at)
}

func tenantInstant(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, daysAgo int, clock string) time.Time {
	t.Helper()
	var at time.Time
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT ((app.tenant_today(timezone) - $2::int) + $3::time) AT TIME ZONE timezone
		   FROM app.tenant WHERE id = $1`,
		tenantID, daysAgo, clock,
	).Scan(&at))
	return at
}

func tenantDate(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, daysAgo int) string {
	t.Helper()
	var day string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT (app.tenant_today(timezone) - $2::int)::text FROM app.tenant WHERE id = $1`,
		tenantID, daysAgo,
	).Scan(&day))
	return day
}

func contextPath(vehicleID uuid.UUID, startedAt *time.Time) string {
	path := "/api/capture/vehicles/" + vehicleID.String()
	if startedAt != nil {
		path += "?startedAt=" + url.QueryEscape(startedAt.UTC().Format(time.RFC3339Nano))
	}
	return path
}

func TestCaptureContextCountsADraftsOdometerToItsStartDay(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	type odometer struct {
		LastOdometerKm      *int64     `json:"lastOdometerKm"`
		LastOdometerAt      *time.Time `json:"lastOdometerAt"`
		LastOdometerAgeDays *int       `json:"lastOdometerAgeDays"`
		OdometerBaseKm      *int64     `json:"odometerBaseKm"`
		OdometerBaseAgeDays *int       `json:"odometerBaseAgeDays"`
	}
	type want struct {
		lastKm, baseKm   int64
		lastAgo, lastAge int
		baseAge          int
	}
	today := &want{lastKm: 103000, lastAgo: 0, lastAge: 0, baseKm: 102500, baseAge: 1}

	for _, zone := range []struct{ name, clock string }{
		{zoneUTCPlus14, "06:00"},
		{zoneUTCMinus11, "20:00"},
	} {
		t.Run(zone.name, func(t *testing.T) {
			f := plantCaptureFixture(t, ctx, admin, "draft-odometer")
			_, err := admin.Exec(ctx, `UPDATE app.tenant SET timezone = $2 WHERE id = $1`, f.Tenant, zone.name)
			require.NoError(t, err)
			driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
			plantTrip(t, ctx, admin, f.Tenant, f.Horse, driverID)
			controllerID := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)

			for _, r := range []struct {
				daysAgo int
				km      int64
			}{{8, 100000}, {5, 101200}, {3, 101500}, {1, 102500}, {0, 103000}} {
				_, err := admin.Exec(ctx,
					`INSERT INTO app.vehicle_odometer_reading
					   (tenant_id, vehicle_id, reading_date, odometer_km, source)
					 SELECT id, $2, app.tenant_today(timezone) - $3::int, $4, 'MANUAL'
					   FROM app.tenant WHERE id = $1`,
					f.Tenant, f.Horse, r.daysAgo, r.km)
				require.NoError(t, err)
			}

			startedOn := func(daysAgo int) *time.Time {
				at := tenantInstant(t, ctx, admin, f.Tenant, daysAgo, zone.clock)
				return &at
			}
			later := time.Now().Add(72 * time.Hour)
			for _, row := range []struct {
				name      string
				startedAt *time.Time
				want      *want
			}{
				{"no start", nil, today},
				{"started 3 days back", startedOn(3),
					&want{lastKm: 101500, lastAgo: 3, lastAge: 0, baseKm: 101200, baseAge: 2}},
				{"started 4 days back", startedOn(4),
					&want{lastKm: 101200, lastAgo: 5, lastAge: 1, baseKm: 101200, baseAge: 1}},
				{"started before every reading", startedOn(10), nil},
				{"started after now", &later, today},
			} {
				for _, actor := range []struct {
					name string
					id   uuid.UUID
				}{{"driver", driverID}, {"controller", controllerID}} {
					t.Run(row.name+"/"+actor.name, func(t *testing.T) {
						rec := get(t, h, contextPath(f.Horse, row.startedAt), f.Tenant.String(), actor.id.String())
						require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
						var got odometer
						require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &got))
						if row.want == nil {
							require.Nil(t, got.LastOdometerKm, "a reading dated after the start day was served")
							require.Nil(t, got.LastOdometerAt)
							require.Nil(t, got.LastOdometerAgeDays)
							require.Nil(t, got.OdometerBaseKm)
							require.Nil(t, got.OdometerBaseAgeDays)
							return
						}
						w := row.want
						require.NotNil(t, got.LastOdometerKm)
						require.Equal(t, w.lastKm, *got.LastOdometerKm, "the last reading on or before the start day")
						require.NotNil(t, got.LastOdometerAt)
						require.Equal(t, tenantDate(t, ctx, admin, f.Tenant, w.lastAgo),
							got.LastOdometerAt.UTC().Format("2006-01-02"))
						require.NotNil(t, got.LastOdometerAgeDays)
						require.Equal(t, w.lastAge, *got.LastOdometerAgeDays, "counted to the start day")
						require.NotNil(t, got.OdometerBaseKm)
						require.Equal(t, w.baseKm, *got.OdometerBaseKm, "the base is the last reading before the start day")
						require.NotNil(t, got.OdometerBaseAgeDays)
						require.Equal(t, w.baseAge, *got.OdometerBaseAgeDays, "counted to the start day")
					})
				}
			}

			_, err = admin.Exec(ctx,
				`INSERT INTO app.vehicle_odometer_reading
				   (tenant_id, vehicle_id, reading_date, odometer_km, source)
				 SELECT id, $2, app.tenant_today(timezone) + 1, 103400, 'MANUAL'
				   FROM app.tenant WHERE id = $1`,
				f.Tenant, f.Horse)
			require.NoError(t, err)
			for _, row := range []struct {
				startedAt *time.Time
				lastKm    int64
			}{{nil, 103400}, {startedOn(3), 101500}} {
				rec := get(t, h, contextPath(f.Horse, row.startedAt), f.Tenant.String(), driverID.String())
				require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
				var got odometer
				require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &got))
				require.NotNil(t, got.LastOdometerKm)
				require.Equal(t, row.lastKm, *got.LastOdometerKm, "started %v", row.startedAt)
			}
		})
	}
}

func TestCaptureContextReadsTheSheetReceivedLastOfTwoAtOneInstant(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	type sheet struct {
		receivedAfter string
		mm            float64
	}
	first, last := sheet{"10 minutes", 7.0}, sheet{"20 minutes", 5.0}
	for name, byID := range map[string][]sheet{
		"the later one has the higher id": {first, last},
		"the later one has the lower id":  {last, first},
	} {
		t.Run(name, func(t *testing.T) {
			f := plantCaptureFixture(t, ctx, admin, "tied-sheets")
			controllerID := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
			positionID, tyreID := capturePositionAndTyre(t, ctx, admin, f.Horse)
			at := time.Now().Add(-time.Hour)
			ids := []uuid.UUID{uuid.New(), uuid.New()}
			slices.SortFunc(ids, func(a, b uuid.UUID) int { return bytes.Compare(a[:], b[:]) })
			for i, sh := range byID {
				tx, err := admin.Begin(ctx)
				require.NoError(t, err)
				defer tx.Rollback(ctx)
				_, err = tx.Exec(ctx,
					`INSERT INTO app.inspection (id, tenant_id, vehicle_id, user_id, client_uuid, started_at, submitted_at, received_at)
					 VALUES ($1, $2, $3, $4, $5, $6, $6, $6::timestamptz + $7::interval)`,
					ids[i], f.Tenant, f.Horse, controllerID, uuid.New(), at, sh.receivedAfter)
				require.NoError(t, err)
				var reading uuid.UUID
				require.NoError(t, tx.QueryRow(ctx,
					`INSERT INTO app.reading (tenant_id, inspection_id, vehicle_id, position_id, tyre_id)
					 VALUES ($1, $2, $3, $4, $5) RETURNING id`,
					f.Tenant, ids[i], f.Horse, positionID, tyreID).Scan(&reading))
				_, err = tx.Exec(ctx,
					`INSERT INTO app.reading_measurement (tenant_id, reading_id, ordinal, tread_mm, position, orientation_known)
					 VALUES ($1, $2, 1, $3::numeric, 'CENTRE'::app.tread_position, true)`,
					f.Tenant, reading, sh.mm)
				require.NoError(t, err)
				require.NoError(t, tx.Commit(ctx))
			}

			rec := get(t, h, contextPath(f.Horse, nil), f.Tenant.String(), controllerID.String())
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			var body struct {
				Positions []struct {
					Code                string   `json:"code"`
					PreviousGoverningMm *float64 `json:"previousGoverningMm"`
				} `json:"positions"`
			}
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
			require.NotEmpty(t, body.Positions)
			require.Equal(t, "1L", body.Positions[0].Code)
			require.NotNil(t, body.Positions[0].PreviousGoverningMm)
			require.InDelta(t, last.mm, *body.Positions[0].PreviousGoverningMm, 0.0001)
		})
	}
}

func TestCaptureContextServesADraftTheTreadHistoryItStartedOn(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	type position struct {
		Code                   string     `json:"code"`
		PreviousGoverningMm    *float64   `json:"previousGoverningMm"`
		PreviousReadingAt      *time.Time `json:"previousReadingAt"`
		PreviousReadingAgeDays *int       `json:"previousReadingAgeDays"`
	}

	for _, zone := range []struct{ name, sheet, early, late, later string }{
		{zoneUTCPlus14, "05:00", "02:00", "06:00", "09:00"},
		{zoneUTCMinus11, "15:00", "14:00", "16:00", "20:00"},
	} {
		t.Run(zone.name, func(t *testing.T) {
			f := plantCaptureFixture(t, ctx, admin, "draft-tread")
			_, err := admin.Exec(ctx, `UPDATE app.tenant SET timezone = $2 WHERE id = $1`, f.Tenant, zone.name)
			require.NoError(t, err)
			driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
			plantTrip(t, ctx, admin, f.Tenant, f.Horse, driverID)
			controllerID := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)

			sixBack := tenantInstant(t, ctx, admin, f.Tenant, 6, zone.sheet)
			threeBackLate := tenantInstant(t, ctx, admin, f.Tenant, 3, zone.late)
			oneBack := tenantInstant(t, ctx, admin, f.Tenant, 1, zone.sheet)
			for _, sheet := range []struct {
				at     time.Time
				treads []float64
			}{
				{sixBack, []float64{8.4, 8.6, 8.5}},
				{threeBackLate, []float64{8.2, 8.4, 8.3}},
				{oneBack, []float64{8.0, 8.5, 8.2}},
			} {
				body := captureBetween(t, ctx, admin, f.Tenant, f.Horse, sheet.at.Add(-2*time.Minute), sheet.at)
				delete(body, "odometer_km")
				body["readings"].([]any)[0].(map[string]any)["treads"] = sheet.treads
				rec := postCapture(t, h, f.Tenant, controllerID, body)
				require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
			}

			threeBackEarly := tenantInstant(t, ctx, admin, f.Tenant, 3, zone.early)
			threeBackLater := tenantInstant(t, ctx, admin, f.Tenant, 3, zone.later)
			for _, at := range []time.Time{sixBack, threeBackEarly, threeBackLate, threeBackLater, oneBack} {
				requireDaysDiffer(t, ctx, admin, f.Tenant, at)
			}
			longBack := tenantInstant(t, ctx, admin, f.Tenant, 100, zone.early)
			later := time.Now().Add(72 * time.Hour)
			type want struct {
				mm  float64
				at  time.Time
				age int
			}
			today := &want{8.0, oneBack, 1}
			for _, row := range []struct {
				name      string
				startedAt *time.Time
				want      *want
			}{
				{"no start", nil, today},
				{"started before that day's later sheet", &threeBackEarly, &want{8.4, sixBack, 3}},
				{"started after that day's later sheet", &threeBackLater, &want{8.2, threeBackLate, 0}},
				{"started before every sheet", &longBack, nil},
				{"started after now", &later, today},
			} {
				for _, actor := range []struct {
					name string
					id   uuid.UUID
				}{{"driver", driverID}, {"controller", controllerID}} {
					t.Run(row.name+"/"+actor.name, func(t *testing.T) {
						rec := get(t, h, contextPath(f.Horse, row.startedAt), f.Tenant.String(), actor.id.String())
						require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
						var body struct {
							Positions []position `json:"positions"`
						}
						require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
						var got *position
						for i := range body.Positions {
							if body.Positions[i].Code == "1L" {
								got = &body.Positions[i]
							}
						}
						require.NotNil(t, got, "the fixture's 1L was not served")
						if row.want == nil {
							require.Nil(t, got.PreviousGoverningMm, "a sheet submitted after the start was served")
							require.Nil(t, got.PreviousReadingAt)
							require.Nil(t, got.PreviousReadingAgeDays)
							return
						}
						require.NotNil(t, got.PreviousGoverningMm)
						require.InDelta(t, row.want.mm, *got.PreviousGoverningMm, 0.0001,
							"the previous sheet as at the start")
						require.NotNil(t, got.PreviousReadingAt)
						require.True(t, row.want.at.Equal(*got.PreviousReadingAt),
							"want %s, got %s", row.want.at, *got.PreviousReadingAt)
						require.NotNil(t, got.PreviousReadingAgeDays)
						require.Equal(t, row.want.age, *got.PreviousReadingAgeDays, "counted to the start day")
					})
				}
			}

			ahead := time.Now().Add(2 * time.Minute)
			body := captureBetween(t, ctx, admin, f.Tenant, f.Horse, ahead.Add(-2*time.Minute), ahead)
			delete(body, "odometer_km")
			body["readings"].([]any)[0].(map[string]any)["treads"] = []float64{7.9, 8.1, 8.0}
			rec := postCapture(t, h, f.Tenant, controllerID, body)
			require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
			rec = get(t, h, contextPath(f.Horse, nil), f.Tenant.String(), driverID.String())
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			var after struct {
				Positions []position `json:"positions"`
			}
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &after))
			served := false
			for _, p := range after.Positions {
				if p.Code == "1L" {
					served = true
					require.NotNil(t, p.PreviousGoverningMm)
					require.InDelta(t, 7.9, *p.PreviousGoverningMm, 0.0001, "the sheet ahead of now was not served")
				}
			}
			require.True(t, served, "the fixture's 1L was not served")
		})
	}
}

func TestCaptureContextServesADraftTheRigOpenAtItsStart(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	f := plantCaptureFixture(t, ctx, admin, "draft-rig")
	driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	plantTrip(t, ctx, admin, f.Tenant, f.Horse, driverID)
	controllerID := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)

	var first, second, swapID uuid.UUID
	var ended time.Time
	require.NoError(t, admin.QueryRow(ctx,
		`UPDATE app.combination SET effective_to = now() - interval '20 minutes'
		  WHERE motive_vehicle_id = $1 RETURNING id, effective_to`, f.Horse).Scan(&first, &ended))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, unit_kind)
		 SELECT tenant_id, fleet_number || '-SWAP', configuration_id, unit_kind
		   FROM app.vehicle WHERE id = $1 RETURNING id`, f.Trailer).Scan(&swapID))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.combination (tenant_id, motive_vehicle_id, effective_from)
		 VALUES ($1, $2, $3) RETURNING id`, f.Tenant, f.Horse, ended).Scan(&second))
	_, err := admin.Exec(ctx,
		`INSERT INTO app.combination_member (tenant_id, combination_id, vehicle_id, sequence, descriptor)
		 VALUES ($1, $2, $3, 1, 'Horse'), ($1, $2, $4, 2, 'Swap')`,
		f.Tenant, second, f.Horse, swapID)
	require.NoError(t, err)

	type rig struct {
		ID      uuid.UUID `json:"id"`
		Members []struct {
			VehicleID uuid.UUID `json:"vehicleId"`
			Sequence  int       `json:"sequence"`
		} `json:"members"`
	}
	fromEnd := func(d time.Duration) *time.Time {
		at := ended.Add(d)
		return &at
	}
	later := time.Now().Add(72 * time.Hour)
	firstRig := []uuid.UUID{f.Horse, f.Trailer}
	secondRig := []uuid.UUID{f.Horse, swapID}
	for _, row := range []struct {
		name      string
		startedAt *time.Time
		want      *uuid.UUID
		members   []uuid.UUID
	}{
		{"no start", nil, &second, secondRig},
		{"started while the first rig was open", fromEnd(-20 * time.Minute), &first, firstRig},
		{"started a second before it ended", fromEnd(-time.Second), &first, firstRig},
		{"started the instant it ended", fromEnd(0), &second, secondRig},
		{"started after it ended", fromEnd(10 * time.Minute), &second, secondRig},
		{"started before any rig", fromEnd(-50 * time.Minute), nil, nil},
		{"started after now", &later, &second, secondRig},
	} {
		for _, actor := range []struct {
			name string
			id   uuid.UUID
		}{{"driver", driverID}, {"controller", controllerID}} {
			t.Run(row.name+"/"+actor.name, func(t *testing.T) {
				rec := get(t, h, contextPath(f.Horse, row.startedAt), f.Tenant.String(), actor.id.String())
				require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
				var body struct {
					Combination *rig `json:"combination"`
				}
				require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
				if row.want == nil {
					require.Nil(t, body.Combination, "a rig opened after the start was served")
					return
				}
				require.NotNil(t, body.Combination, "no rig was served")
				require.Equal(t, *row.want, body.Combination.ID, "the rig open at the start")
				var got []uuid.UUID
				for i, m := range body.Combination.Members {
					require.Equal(t, i+1, m.Sequence, "members in sequence")
					got = append(got, m.VehicleID)
				}
				require.Equal(t, row.members, got)
			})
		}
	}

	for _, row := range []struct {
		name      string
		actor     uuid.UUID
		startedAt *time.Time
		want      int
	}{
		{"driver, started while the first rig was open", driverID, fromEnd(-20 * time.Minute), http.StatusOK},
		{"driver, started after it ended", driverID, fromEnd(10 * time.Minute), http.StatusForbidden},
		{"controller, started after it ended", controllerID, fromEnd(10 * time.Minute), http.StatusOK},
	} {
		rec := get(t, h, contextPath(f.Trailer, row.startedAt), f.Tenant.String(), row.actor.String())
		require.Equal(t, row.want, rec.Code, row.name+": "+rec.Body.String())
	}
}

func TestCaptureContextNamesTheSettingAFleetLacks(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "no-spare-setting")
	_, err := admin.Exec(ctx, `DELETE FROM app.configuration WHERE tenant_id = $1 AND key = 'capture_spares'`, f.Tenant)
	require.NoError(t, err)
	user := plantUser(t, ctx, admin, f.Tenant, auth.RoleOrgAdmin)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := get(t, h, "/api/capture/vehicles/"+f.Horse.String(), f.Tenant.String(), user.String())
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, refusalBody{Code: "TY005",
		Message: "the setting capture_spares has no value for this fleet; call support to have it set"}, ref)
}

func TestCaptureContextServesDamageTypes(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	for _, tc := range []struct {
		name  string
		plant string
		want  string
	}{
		{"planted", `["Cut","Bulge"]`, `"damageTypes":["Cut","Bulge"]`},
		{"none", "", `"damageTypes":[]`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := plantCaptureFixture(t, ctx, admin, "damage-types-"+tc.name)
			if tc.plant != "" {
				_, err := admin.Exec(ctx,
					`INSERT INTO app.configuration (tenant_id, key, value, effective_from)
					 VALUES ($1, 'damage_types', $2::jsonb, '-infinity')`, f.Tenant, tc.plant)
				require.NoError(t, err)
			}
			user := plantUser(t, ctx, admin, f.Tenant, auth.RoleOrgAdmin)
			rec := get(t, h, "/api/capture/vehicles/"+f.Horse.String(), f.Tenant.String(), user.String())
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			var body struct {
				Config json.RawMessage `json:"config"`
			}
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
			require.Contains(t, strings.ReplaceAll(string(body.Config), " ", ""), tc.want)
		})
	}
}

func TestCaptureContextServesEachPositionsSlot(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "capture-slot")
	adminID := plantUser(t, ctx, admin, f.Tenant, auth.RoleOrgAdmin)
	_, err := admin.Exec(ctx,
		`INSERT INTO app.position (tenant_id, configuration_id, code, sequence, axle_number, axle_class, side, slot, is_spare)
		 SELECT $1, v.configuration_id, c.code, c.sequence, 2, 'DRIVE'::app.axle_class,
		        'LEFT'::app.side, c.slot::app.fitment_slot, false
		   FROM app.vehicle v,
		        (VALUES ('2LO', 4, 'OUTER'), ('2LI', 5, 'INNER')) AS c(code, sequence, slot)
		  WHERE v.id = $2`, f.Tenant, f.Horse)
	require.NoError(t, err)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := get(t, h, "/api/capture/vehicles/"+f.Horse.String(), f.Tenant.String(), adminID.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var body struct {
		Positions []map[string]any `json:"positions"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))

	want := map[string]any{"1L": "SINGLE", "1R": "SINGLE", "2LO": "OUTER", "2LI": "INNER", "SP1": nil}
	require.Len(t, body.Positions, len(want))
	for _, p := range body.Positions {
		code := p["code"].(string)
		slot, ok := p["slot"]
		require.True(t, ok, "%s: slot not served", code)
		require.Equal(t, want[code], slot, code)
	}
}

func TestCaptureContextServesTheOdometerFiguresAppCaptureOdometerGives(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "odometer-fn")
	controllerID := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	for _, r := range []struct {
		day    int
		km     int64
		source string
	}{{-12, 100000, "MANUAL"}, {-6, 103000, "LOGBOOK"}, {-6, 103400, "FUEL_RECORD"},
		{-2, 105000, "MANUAL"}, {1, 105600, "MANUAL"}} {
		_, err := admin.Exec(ctx,
			`INSERT INTO app.vehicle_odometer_reading (tenant_id, vehicle_id, reading_date, odometer_km, source)
			 SELECT $1, $2, app.tenant_today(tn.timezone) + $3::int, $4, $5::app.reading_source
			   FROM app.tenant tn WHERE tn.id = $1`,
			f.Tenant, f.Horse, r.day, r.km, r.source)
		require.NoError(t, err)
	}

	type figures struct {
		LastOdometerKm      *int64     `json:"lastOdometerKm"`
		LastOdometerAt      *time.Time `json:"lastOdometerAt"`
		LastOdometerAgeDays *int       `json:"lastOdometerAgeDays"`
		OdometerBaseKm      *int64     `json:"odometerBaseKm"`
		OdometerBaseAgeDays *int       `json:"odometerBaseAgeDays"`
		OdometerCeilingKm   *int64     `json:"odometerCeilingKm"`
		OdometerProjectedKm *int64     `json:"odometerProjectedKm"`
	}
	type want struct {
		last, base, ceiling int64
		lastAge, baseAge    int
		projected           *int64
	}
	projected := int64(104533)
	started := tenantInstant(t, ctx, admin, f.Tenant, 4, "12:00")
	for _, row := range []struct {
		name      string
		startedAt *time.Time
		want      want
	}{
		{"no start", nil, want{last: 105600, lastAge: -1, base: 105000, baseAge: 2, ceiling: 107000}},
		{"started 4 days back", &started,
			want{last: 103400, lastAge: 2, base: 103400, baseAge: 2, ceiling: 105400, projected: &projected}},
	} {
		t.Run(row.name, func(t *testing.T) {
			rec := get(t, h, contextPath(f.Horse, row.startedAt), f.Tenant.String(), controllerID.String())
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			var got figures
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &got))

			var (
				lastKm, baseKm, maxKm, projKm *int64
				lastDay                       *string
				lastAge, baseAge              *int
			)
			require.NoError(t, s.InActorTx(ctx, store.ActorKey{TenantID: f.Tenant, UserID: controllerID},
				func(tx pgx.Tx, _ auth.Actor) error {
					return tx.QueryRow(ctx,
						`SELECT co.last_km, co.last_day::text, co.last_age_days, co.base_km, co.base_age_days,
						        co.max_km, co.projected_km
						   FROM app.tenant tn
						  CROSS JOIN LATERAL app.capture_odometer($2,
						        app.tenant_today(tn.timezone, least(COALESCE($1::timestamptz, now()), now())),
						        $1::timestamptz IS NULL) co
						  WHERE tn.id = app.current_tenant_id()`,
						row.startedAt, f.Horse).
						Scan(&lastKm, &lastDay, &lastAge, &baseKm, &baseAge, &maxKm, &projKm)
				}))

			require.Equal(t, lastKm, got.LastOdometerKm, "lastOdometerKm")
			require.NotNil(t, lastDay)
			require.NotNil(t, got.LastOdometerAt)
			require.Equal(t, *lastDay, got.LastOdometerAt.UTC().Format("2006-01-02"), "lastOdometerAt")
			require.Equal(t, lastAge, got.LastOdometerAgeDays, "lastOdometerAgeDays")
			require.Equal(t, baseKm, got.OdometerBaseKm, "odometerBaseKm")
			require.Equal(t, baseAge, got.OdometerBaseAgeDays, "odometerBaseAgeDays")
			require.Equal(t, maxKm, got.OdometerCeilingKm, "odometerCeilingKm")
			require.Equal(t, projKm, got.OdometerProjectedKm, "odometerProjectedKm")

			w := row.want
			require.NotNil(t, got.OdometerCeilingKm)
			require.Equal(t, w.ceiling, *got.OdometerCeilingKm)
			require.NotNil(t, got.LastOdometerKm)
			require.Equal(t, w.last, *got.LastOdometerKm)
			require.Equal(t, w.lastAge, *got.LastOdometerAgeDays)
			require.NotNil(t, got.OdometerBaseKm)
			require.Equal(t, w.base, *got.OdometerBaseKm)
			require.Equal(t, w.baseAge, *got.OdometerBaseAgeDays)
			require.Equal(t, w.projected, got.OdometerProjectedKm)
			require.NotContains(t, rec.Body.String(), "averageDailyKm", "the rate behind the projection is not served")
		})
	}
}

func TestCaptureContextServesTheCohortView(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	requireSeed(t, ctx, admin)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := get(t, h, "/api/capture/vehicles/"+seedID("veh1").String(), bacTenant, seedID("controller1").String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var body struct {
		Cohort map[string]float64 `json:"cohortWearRateMmPerMonth"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))

	want := map[string]float64{}
	require.NoError(t, s.InActorTx(ctx,
		store.ActorKey{TenantID: uuid.MustParse(bacTenant), UserID: seedID("controller1")},
		func(tx pgx.Tx, _ auth.Actor) error {
			rows, err := tx.Query(ctx,
				`SELECT c.axle_class::text || ':' || c.axle_type::text, c.rate_mm_per_month
				   FROM app.v_cohort_wear_rate c`)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var key string
				var rate float64
				if err := rows.Scan(&key, &rate); err != nil {
					return err
				}
				want[key] = rate
			}
			return rows.Err()
		}))
	require.NotEmpty(t, want, "the seed's cohort is empty, so the comparison would be vacuous")
	require.Equal(t, want, body.Cohort)
}
