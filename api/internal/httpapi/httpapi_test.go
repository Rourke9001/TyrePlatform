package httpapi_test

import (
	"bytes"
	"context"
	"crypto/md5"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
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
	"tyreplatform/api/internal/testdb"
)

func testStore(t *testing.T, ctx context.Context) (*store.Store, *pgx.Conn) {
	t.Helper()
	appURL := testdb.App(t)
	adminURL := testdb.Admin(t)

	admin, err := pgx.Connect(ctx, adminURL)
	require.NoError(t, err)
	t.Cleanup(func() { _ = admin.Close(context.Background()) })

	s, err := store.New(ctx, appURL)
	require.NoError(t, err)
	t.Cleanup(s.Close)
	return s, admin
}

func plantTenant(t *testing.T, ctx context.Context, admin *pgx.Conn, label string) (uuid.UUID, string) {
	t.Helper()
	suffix := uuid.NewString()[:8]
	name := "httpapi-test-" + label

	var tenantID uuid.UUID
	err := admin.QueryRow(ctx,
		`INSERT INTO app.tenant (name, subdomain, state) VALUES ($1, $2, 'ACTIVE') RETURNING id`,
		name, "httpapi-test-"+suffix,
	).Scan(&tenantID)
	require.NoError(t, err)
	t.Cleanup(func() {
		_, err := admin.Exec(context.Background(), `DELETE FROM app.tenant WHERE id = $1`, tenantID)
		require.NoError(t, err)
	})
	plantSettings(t, ctx, admin, tenantID, map[string]string{
		"submitted_at_future_skew_minutes": "5",
		"duplicate_inspection_min_hours":   "4",
		"inspection_max_duration_hours":    "12",
		"due_inspection_blocks_trip":       "true",
		"capture_spares":                   "true",
		"photo_requirement":                `"optional"`,
		"photo_max_per_position":           "2",
		"photo_max_dimension_px":           "1600",
		"photo_jpeg_quality_pct":           "70",
	})
	return tenantID, name
}

func plantSettings(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, settings map[string]string) {
	t.Helper()
	for key, value := range settings {
		_, err := admin.Exec(ctx, `DELETE FROM app.configuration WHERE tenant_id = $1 AND key = $2`, tenantID, key)
		require.NoError(t, err)
		_, err = admin.Exec(ctx,
			`INSERT INTO app.configuration (tenant_id, key, value, effective_from) VALUES ($1, $2, $3::jsonb, '-infinity')`,
			tenantID, key, value)
		require.NoError(t, err)
	}
}

func plantTenantWithVehicle(t *testing.T, ctx context.Context, admin *pgx.Conn, label string) (uuid.UUID, string) {
	t.Helper()
	tenantID, _ := plantTenant(t, ctx, admin, label)
	suffix := uuid.NewString()[:8]
	fleet := fmt.Sprintf("%s-%s", label, suffix)

	var configID uuid.UUID
	err := admin.QueryRow(ctx,
		`INSERT INTO app.axle_configuration (tenant_id, code, name, axle_count)
		 VALUES ($1, 'HTTPTEST', 'httpapi test rig', 2) RETURNING id`,
		tenantID,
	).Scan(&configID)
	require.NoError(t, err)

	_, err = admin.Exec(ctx,
		`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, unit_kind) VALUES ($1, $2, $3, 'HORSE'::app.unit_kind)`,
		tenantID, fleet, configID,
	)
	require.NoError(t, err)
	return tenantID, fleet
}

// The audit log's own policy refuses with the same code, so the table is checked too.
func requireRowPolicyRefusal(t *testing.T, err error, table string) {
	t.Helper()
	const insufficientPrivilege = "42501"
	var pgErr *pgconn.PgError
	require.ErrorAs(t, err, &pgErr)
	require.Equal(t, insufficientPrivilege, pgErr.Code)
	require.Contains(t, pgErr.Message, `row-level security policy for table "`+table+`"`)
}

// At any hour one of these zones is on a different date from UTC, so a test of
// the tenant's day needs both.
const (
	zoneUTCPlus14  = "Pacific/Kiritimati"
	zoneUTCMinus11 = "Pacific/Pago_Pago"
)

func plantTenantInZone(t *testing.T, ctx context.Context, admin *pgx.Conn, label, tz string) (uuid.UUID, string) {
	t.Helper()
	tenantID, fleet := plantTenantWithVehicle(t, ctx, admin, label)
	_, err := admin.Exec(ctx, `UPDATE app.tenant SET timezone = $2 WHERE id = $1`, tenantID, tz)
	require.NoError(t, err)
	return tenantID, fleet
}

func get(t *testing.T, h http.Handler, path, tenant, user string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, path, nil)
	if tenant != "" {
		req.Header.Set("X-Tenant-ID", tenant)
	}
	if user != "" {
		req.Header.Set("X-User-ID", user)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func post(t *testing.T, h http.Handler, path, tenant, user, body string) *httptest.ResponseRecorder {
	t.Helper()
	return send(t, h, http.MethodPost, path, tenant, user, body)
}

func patch(t *testing.T, h http.Handler, path, tenant, user, body string) *httptest.ResponseRecorder {
	t.Helper()
	return send(t, h, http.MethodPatch, path, tenant, user, body)
}

func send(t *testing.T, h http.Handler, method, path, tenant, user, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("X-Tenant-ID", tenant)
	req.Header.Set("X-User-ID", user)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func plantUser(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, role auth.Role) uuid.UUID {
	t.Helper()
	suffix := uuid.NewString()[:8]

	var userID uuid.UUID
	err := admin.QueryRow(ctx,
		`INSERT INTO app.app_user (tenant_id, email, display_name, role)
		 VALUES ($1, $2, $3, $4::app.user_role) RETURNING id`,
		tenantID, "httpapi-test-"+suffix+"@example.invalid", "Httpapi Test "+suffix, string(role),
	).Scan(&userID)
	require.NoError(t, err)
	return userID
}

type captureRig struct {
	Tenant, Horse, Trailer uuid.UUID
}

func plantCaptureFixture(t *testing.T, ctx context.Context, admin *pgx.Conn, label string) captureRig {
	t.Helper()
	tenantID, _ := plantTenant(t, ctx, admin, label)
	suffix := uuid.NewString()[:8]

	var configID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.axle_configuration (tenant_id, code, name, axle_count)
		 VALUES ($1, $2, 'capture test rig', 1) RETURNING id`,
		tenantID, "CAPTURETEST-"+suffix,
	).Scan(&configID))

	var leftPos uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.position
		   (tenant_id, configuration_id, code, sequence, axle_number, axle_class, side, slot, is_spare)
		 VALUES ($1, $2, '1L', 1, 1, 'STEER'::app.axle_class, 'LEFT'::app.side, 'SINGLE'::app.fitment_slot, false)
		 RETURNING id`,
		tenantID, configID,
	).Scan(&leftPos))

	_, err := admin.Exec(ctx,
		`INSERT INTO app.position
		   (tenant_id, configuration_id, code, sequence, axle_number, axle_class, side, slot, is_spare)
		 VALUES ($1, $2, '1R', 2, 1, 'STEER'::app.axle_class, 'RIGHT'::app.side, 'SINGLE'::app.fitment_slot, false)`,
		tenantID, configID)
	require.NoError(t, err)

	_, err = admin.Exec(ctx,
		`INSERT INTO app.position (tenant_id, configuration_id, code, sequence, axle_class, is_spare)
		 VALUES ($1, $2, 'SP1', 3, 'SPARE'::app.axle_class, true)`,
		tenantID, configID)
	require.NoError(t, err)

	var motiveID, trailerID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, unit_kind)
		 VALUES ($1, $2, $3, 'HORSE'::app.unit_kind) RETURNING id`,
		tenantID, "CAPTURE-HORSE-"+suffix, configID,
	).Scan(&motiveID))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, unit_kind)
		 VALUES ($1, $2, $3, 'TRAILER'::app.unit_kind) RETURNING id`,
		tenantID, "CAPTURE-TRAILER-"+suffix, configID,
	).Scan(&trailerID))

	var combinationID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.combination (tenant_id, motive_vehicle_id, effective_from)
		 VALUES ($1, $2, now() - interval '1 hour') RETURNING id`,
		tenantID, motiveID,
	).Scan(&combinationID))
	_, err = admin.Exec(ctx,
		`INSERT INTO app.combination_member (tenant_id, combination_id, vehicle_id, sequence, descriptor)
		 VALUES ($1, $2, $3, 1, 'Horse'), ($1, $2, $4, 2, 'Trailer')`,
		tenantID, combinationID, motiveID, trailerID)
	require.NoError(t, err)

	plantSettings(t, ctx, admin, tenantID, map[string]string{
		"tread_reading_count":          "3",
		"width_spread_warn_mm":         "2.0",
		"odometer_max_daily_km":        "1000",
		"wear_rate_alert_multiple":     "1.5",
		"tread_capture_granularity_mm": "1.0",
		"odometer_rate_window_days":    "90",
	})

	_, err = admin.Exec(ctx,
		`INSERT INTO app.threshold_policy (tenant_id, retread_threshold_mm, max_retreads, effective_from)
		 VALUES ($1, 4.0, 2, '-infinity')`,
		tenantID)
	require.NoError(t, err)

	_, err = admin.Exec(ctx,
		`INSERT INTO app.target_pressure (tenant_id, axle_class, target_kpa, effective_from)
		 VALUES ($1, 'STEER'::app.axle_class, 800, '-infinity')`,
		tenantID)
	require.NoError(t, err)

	historyDriver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)

	var tyreID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.tyre (tenant_id, display_code, purchase_price, cost_source, new_tread_mm, rand_per_mm, casing_value, state)
		 VALUES ($1, $2, 3000.00, 'INVOICE', 14.0, 250.0000, 800.00, 'FITTED') RETURNING id`,
		tenantID, "CAPTURE-TYRE-"+suffix,
	).Scan(&tyreID))
	_, err = admin.Exec(ctx,
		`INSERT INTO app.fitment (tenant_id, tyre_id, vehicle_id, position_id, fitted_at, fitted_odometer)
		 VALUES ($1, $2, $3, $4, now() - interval '90 days', 0)`,
		tenantID, tyreID, motiveID, leftPos)
	require.NoError(t, err)

	for _, rd := range []struct {
		daysAgo  int
		treadMm  float64
		odometer int64
	}{
		{60, 10.0, 50000},
		{30, 9.0, 55000},
	} {
		tx, err := admin.Begin(ctx)
		require.NoError(t, err)
		var inspID, readingID uuid.UUID
		require.NoError(t, tx.QueryRow(ctx,
			`INSERT INTO app.inspection
			   (tenant_id, vehicle_id, user_id, client_uuid, started_at, submitted_at, odometer)
			 VALUES ($1, $2, $3, $4,
			         now() - make_interval(days => $5), now() - make_interval(days => $5), $6)
			 RETURNING id`,
			tenantID, motiveID, historyDriver, uuid.New(), rd.daysAgo, rd.odometer,
		).Scan(&inspID))
		require.NoError(t, tx.QueryRow(ctx,
			`INSERT INTO app.reading (tenant_id, inspection_id, vehicle_id, position_id, tyre_id)
			 VALUES ($1, $2, $3, $4, $5) RETURNING id`,
			tenantID, inspID, motiveID, leftPos, tyreID,
		).Scan(&readingID))
		_, err = tx.Exec(ctx,
			`INSERT INTO app.reading_measurement (tenant_id, reading_id, ordinal, tread_mm, position, orientation_known)
			 VALUES ($1, $2, 1, $3::numeric, 'CENTRE'::app.tread_position, true)`,
			tenantID, readingID, rd.treadMm)
		require.NoError(t, err)
		require.NoError(t, tx.Commit(ctx))
	}

	return captureRig{Tenant: tenantID, Horse: motiveID, Trailer: trailerID}
}

func plantTrip(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID, motiveID, userID uuid.UUID) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.trip (tenant_id, vehicle_id, user_id, started_at)
		 VALUES ($1, $2, $3, now() - interval '1 hour') RETURNING id`,
		tenantID, motiveID, userID).Scan(&id))
	return id
}

func plantNomination(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID, taskID, userID uuid.UUID) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.inspection_task_nomination (tenant_id, task_id, user_id, nominated_at)
		 VALUES ($1, $2, $3, now() - interval '1 hour') RETURNING id`,
		tenantID, taskID, userID).Scan(&id))
	return id
}

func TestVehiclesScopedToHeaderTenant(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantA, fleetA := plantTenantWithVehicle(t, ctx, admin, "a")
	_, fleetB := plantTenantWithVehicle(t, ctx, admin, "b")
	userA := plantUser(t, ctx, admin, tenantA, auth.RoleController)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := get(t, h, "/api/vehicles", tenantA.String(), userA.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	var vehicles []struct {
		ID          string `json:"id"`
		FleetNumber string `json:"fleetNumber"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &vehicles))

	var fleets []string
	for _, v := range vehicles {
		fleets = append(fleets, v.FleetNumber)
	}
	require.Contains(t, fleets, fleetA)
	require.NotContains(t, fleets, fleetB, "tenant A's response must never contain tenant B's vehicle")
}

func TestListVehiclesCarriesUnitKindAndStatus(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, fleetPlain := plantTenantWithVehicle(t, ctx, admin, "unitkind")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	var configID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT configuration_id FROM app.vehicle WHERE tenant_id = $1 AND fleet_number = $2`,
		tenantID, fleetPlain).Scan(&configID))

	fleetTrailer := "unitkind-trailer-" + uuid.NewString()[:8]
	_, err := admin.Exec(ctx,
		`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, unit_kind)
		 VALUES ($1, $2, $3, 'TRAILER'::app.unit_kind)`,
		tenantID, fleetTrailer, configID)
	require.NoError(t, err)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := get(t, h, "/api/vehicles", tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	var units []struct {
		FleetNumber string  `json:"fleetNumber"`
		UnitKind    *string `json:"unitKind"`
		Status      string  `json:"status"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &units))

	find := func(fleet string) (unitKind *string, status string) {
		for _, u := range units {
			if u.FleetNumber == fleet {
				return u.UnitKind, u.Status
			}
		}
		t.Fatalf("fleet %s not found in response", fleet)
		return nil, ""
	}

	plainKind, plainStatus := find(fleetPlain)
	require.NotNil(t, plainKind)
	require.Equal(t, "HORSE", *plainKind)
	require.Equal(t, "ACTIVE", plainStatus)

	trailerKind, trailerStatus := find(fleetTrailer)
	require.NotNil(t, trailerKind)
	require.Equal(t, "TRAILER", *trailerKind)
	require.Equal(t, "ACTIVE", trailerStatus)
}

func TestMyVehiclesSendsThreeFieldsOfEachUnit(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, fleet := plantTenantWithVehicle(t, ctx, admin, "my-vehicles")
	var vehicleID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT id FROM app.vehicle WHERE tenant_id = $1 AND fleet_number = $2`, tenantID, fleet).Scan(&vehicleID))
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	plantTrip(t, ctx, admin, tenantID, vehicleID, driver)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := get(t, h, "/api/my/vehicles", tenantID.String(), driver.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	var mine []map[string]json.RawMessage
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &mine))
	require.Len(t, mine, 1)
	gotKeys := make([]string, 0, len(mine[0]))
	for k := range mine[0] {
		gotKeys = append(gotKeys, k)
	}
	require.ElementsMatch(t, []string{"id", "fleetNumber", "registration"}, gotKeys)
}

func plantBranding(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, value string) {
	t.Helper()
	_, err := admin.Exec(ctx,
		`INSERT INTO app.configuration (tenant_id, key, value, effective_from)
		 VALUES ($1, 'branding', $2::jsonb, '-infinity')`,
		tenantID, value,
	)
	require.NoError(t, err)
}

func plantBrandingFrom(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, value, offset string) {
	t.Helper()
	_, err := admin.Exec(ctx,
		`INSERT INTO app.configuration (tenant_id, key, value, effective_from)
		 VALUES ($1, 'branding', $2::jsonb, now() + $3::interval)`,
		tenantID, value, offset,
	)
	require.NoError(t, err)
}

type brandingBody struct {
	DisplayName  string  `json:"displayName"`
	PrimaryColor string  `json:"primaryColor"`
	LogoURL      *string `json:"logoUrl"`
}

func getBranding(t *testing.T, h http.Handler, tenant, user string) brandingBody {
	t.Helper()
	rec := get(t, h, "/api/org/branding", tenant, user)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var b brandingBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &b))
	return b
}

func TestBrandingScopedToHeaderTenant(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantA, _ := plantTenant(t, ctx, admin, "brand-a")
	tenantB, _ := plantTenant(t, ctx, admin, "brand-b")
	plantBranding(t, ctx, admin, tenantA, `{"displayName":"Fleet A","primaryColor":"#0B5394","logoUrl":null}`)
	plantBranding(t, ctx, admin, tenantB, `{"displayName":"Fleet B","primaryColor":"#7A2E8D","logoUrl":null}`)
	userA := plantUser(t, ctx, admin, tenantA, auth.RoleDriver)
	userB := plantUser(t, ctx, admin, tenantB, auth.RoleDriver)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	a := getBranding(t, h, tenantA.String(), userA.String())
	require.Equal(t, "Fleet A", a.DisplayName)
	require.Equal(t, "#0B5394", a.PrimaryColor)
	require.Nil(t, a.LogoURL)

	b := getBranding(t, h, tenantB.String(), userB.String())
	require.Equal(t, "Fleet B", b.DisplayName, "tenant B must never see tenant A's branding")
	require.Equal(t, "#7A2E8D", b.PrimaryColor)
}

func TestBrandingDefaultsWhenAbsent(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, name := plantTenant(t, ctx, admin, "brand-default")
	userID := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	b := getBranding(t, h, tenantID.String(), userID.String())
	require.Equal(t, name, b.DisplayName, "absent key falls back to the tenant's registered name")
	require.Equal(t, "#14586E", b.PrimaryColor)
	require.Nil(t, b.LogoURL)
}

func TestBrandingLatestEffectiveWins(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "brand-dated")
	plantBranding(t, ctx, admin, tenantID, `{"displayName":"Old","primaryColor":"#111111","logoUrl":null}`)
	plantBrandingFrom(t, ctx, admin, tenantID, `{"displayName":"Current","primaryColor":"#222222","logoUrl":null}`, "0 seconds")
	plantBrandingFrom(t, ctx, admin, tenantID, `{"displayName":"Future","primaryColor":"#333333","logoUrl":null}`, "1 hour")
	userID := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	b := getBranding(t, h, tenantID.String(), userID.String())
	require.Equal(t, "Current", b.DisplayName)
}

func TestBrandingWithoutTenantIsUnauthorized(t *testing.T) {
	h := httpapi.New(nil, httpapi.HeaderActorResolver{})

	require.Equal(t, http.StatusUnauthorized, get(t, h, "/api/org/branding", "", "").Code)
	require.Equal(t, http.StatusUnauthorized, get(t, h, "/api/org/branding", "not-a-uuid", "").Code)
}

func TestVehiclesWithoutTenantIsUnauthorized(t *testing.T) {
	h := httpapi.New(nil, httpapi.HeaderActorResolver{})

	require.Equal(t, http.StatusUnauthorized, get(t, h, "/api/vehicles", "", "").Code)
	require.Equal(t, http.StatusUnauthorized, get(t, h, "/api/vehicles", "not-a-uuid", "").Code)
}

func TestVehiclesWithNoResolverIsUnavailable(t *testing.T) {
	h := httpapi.New(nil, nil)

	require.Equal(t, http.StatusServiceUnavailable, get(t, h, "/api/vehicles", uuid.NewString(), "").Code)
}

func TestHealthzNeedsNoTenant(t *testing.T) {
	h := httpapi.New(nil, nil)
	require.Equal(t, http.StatusOK, get(t, h, "/healthz", "", "").Code)
}

func TestRefusalsCarryTheEnvelope(t *testing.T) {
	tests := []struct {
		name       string
		resolver   httpapi.ActorResolver
		method     string
		path       string
		wantStatus int
		wantCode   string
	}{
		{"a path outside /api", nil, http.MethodGet, "/nothing-here", http.StatusNotFound, "not_found"},
		{"a wrong method on a real route", nil, http.MethodDelete, "/healthz", http.StatusMethodNotAllowed, "method_not_allowed"},
		{"a request naming no user", httpapi.HeaderActorResolver{}, http.MethodGet, "/api/me", http.StatusUnauthorized, "unauthorized"},
		{"no resolver configured", nil, http.MethodGet, "/api/me", http.StatusServiceUnavailable, "auth_unavailable"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := httpapi.New(nil, tt.resolver)
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, httptest.NewRequest(tt.method, tt.path, nil))

			require.Equal(t, tt.wantStatus, rec.Code, rec.Body.String())
			require.Equal(t, "application/json", rec.Header().Get("Content-Type"))

			var body refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body), rec.Body.String())
			require.Equal(t, tt.wantCode, body.Code)
			require.NotEmpty(t, body.Message)
		})
	}
}

type meBody struct {
	UserID       string   `json:"userId"`
	TenantID     string   `json:"tenantId"`
	DisplayName  string   `json:"displayName"`
	Role         string   `json:"role"`
	Capabilities []string `json:"capabilities"`
	Depots       []string `json:"depots"`
}

func TestMeReportsTheRoleTheDatabaseHolds(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "me")
	userID := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := get(t, h, "/api/me", tenantID.String(), userID.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	var me meBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &me))
	require.Equal(t, userID.String(), me.UserID)
	require.Equal(t, tenantID.String(), me.TenantID)
	require.Equal(t, "CONTROLLER", me.Role)
	require.Contains(t, me.Capabilities, "ManageAssets")
	require.NotContains(t, me.Capabilities, "ManageUsers")
	require.Empty(t, me.Depots)
}

func TestMeReportsTheActorsScope(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "me-scope")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	for role, want := range map[auth.Role]string{
		auth.RoleOrgAdmin:     "TENANT",
		auth.RoleController:   "TENANT",
		auth.RoleDepotManager: "DEPOT",
		auth.RoleTechnician:   "DEPOT",
	} {
		userID := plantUser(t, ctx, admin, tenantID, role)
		rec := get(t, h, "/api/me", tenantID.String(), userID.String())
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var body struct {
			Scope string `json:"scope"`
		}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		require.Equal(t, want, body.Scope, string(role))
	}
}

func TestRequestWithoutAUserIsUnauthorized(t *testing.T) {
	h := httpapi.New(nil, httpapi.HeaderActorResolver{})

	require.Equal(t, http.StatusUnauthorized, get(t, h, "/api/me", uuid.NewString(), "").Code)
	require.Equal(t, http.StatusUnauthorized, get(t, h, "/api/me", uuid.NewString(), "not-a-uuid").Code)
	require.Equal(t, http.StatusUnauthorized, get(t, h, "/api/me", "", uuid.NewString()).Code)
}

func TestUnknownUserIsForbidden(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "unknown-user")

	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := get(t, h, "/api/me", tenantID.String(), uuid.NewString())
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
}

func TestUserFromAnotherTenantIsForbidden(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantA, _ := plantTenant(t, ctx, admin, "cross-a")
	tenantB, _ := plantTenant(t, ctx, admin, "cross-b")
	userInB := plantUser(t, ctx, admin, tenantB, auth.RoleOrgAdmin)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := get(t, h, "/api/me", tenantA.String(), userInB.String())
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
}

type depotUnit struct {
	Depot, Vehicle, Config uuid.UUID
	Fleet                  string
}

func plantDepotWithVehicle(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) depotUnit {
	t.Helper()
	suffix := uuid.NewString()[:8]
	u := depotUnit{Fleet: "DEPOT-" + suffix}
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.depot (tenant_id, name, type) VALUES ($1, $2, 'DEPOT') RETURNING id`,
		tenantID, "depot-"+suffix,
	).Scan(&u.Depot))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.axle_configuration (tenant_id, code, name, axle_count)
		 VALUES ($1, $2, 'depot test rig', 2) RETURNING id`, tenantID, "DEPOTTEST-"+suffix,
	).Scan(&u.Config))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, home_depot_id, unit_kind)
		 VALUES ($1, $2, $3, $4, 'HORSE'::app.unit_kind) RETURNING id`,
		tenantID, u.Fleet, u.Config, u.Depot).Scan(&u.Vehicle))
	return u
}

func joinDepot(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID, userID, depotID uuid.UUID) {
	t.Helper()
	_, err := admin.Exec(ctx,
		`INSERT INTO app.user_depot (tenant_id, user_id, depot_id) VALUES ($1, $2, $3)`,
		tenantID, userID, depotID)
	require.NoError(t, err)
}

func fleetNumbers(t *testing.T, rec *httptest.ResponseRecorder) []string {
	t.Helper()
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var vehicles []struct {
		FleetNumber string `json:"fleetNumber"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &vehicles))
	out := []string{}
	for _, v := range vehicles {
		out = append(out, v.FleetNumber)
	}
	return out
}

func TestFleetListIsCapabilityGated(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "gate")

	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	tests := []struct {
		role auth.Role
		want int
	}{
		{auth.RoleDriver, http.StatusForbidden},
		{auth.RoleTechnician, http.StatusOK},
		{auth.RoleDepotManager, http.StatusOK},
		{auth.RoleController, http.StatusOK},
		{auth.RoleOrgAdmin, http.StatusOK},
	}
	for _, tt := range tests {
		t.Run(string(tt.role), func(t *testing.T) {
			userID := plantUser(t, ctx, admin, tenantID, tt.role)
			rec := get(t, h, "/api/vehicles", tenantID.String(), userID.String())
			require.Equal(t, tt.want, rec.Code, rec.Body.String())
		})
	}
}

func TestPlatformAdminCannotActInATenant(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "platform")

	var userID uuid.UUID
	suffix := uuid.NewString()[:8]
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.app_user (tenant_id, email, display_name, role)
		 VALUES (NULL, $1, $2, 'PLATFORM_ADMIN') RETURNING id`,
		"platform-"+suffix+"@example.invalid", "Platform Admin "+suffix,
	).Scan(&userID))

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	require.Equal(t, http.StatusForbidden,
		get(t, h, "/api/vehicles", tenantID.String(), userID.String()).Code)
}

func TestFleetListIsDepotScopedForDepotRoles(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "scoped")
	elsewhere := plantDepotWithVehicle(t, ctx, admin, tenantID).Fleet

	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	for _, role := range []auth.Role{auth.RoleTechnician, auth.RoleDepotManager} {
		t.Run(string(role), func(t *testing.T) {
			user := plantUser(t, ctx, admin, tenantID, role)
			mine := plantDepotWithVehicle(t, ctx, admin, tenantID)
			joinDepot(t, ctx, admin, tenantID, user, mine.Depot)

			got := fleetNumbers(t, get(t, h, "/api/vehicles", tenantID.String(), user.String()))
			require.Equal(t, []string{mine.Fleet}, got,
				"a depot role sees its own depot's units and no others")
		})
	}

	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	whole := fleetNumbers(t, get(t, h, "/api/vehicles", tenantID.String(), controller.String()))
	require.Contains(t, whole, elsewhere, "a controller reads the whole tenant (FR-AUT-007)")
}

func TestDriverVehiclesAreAssignmentScoped(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, fleet := plantTenantWithVehicle(t, ctx, admin, "assigned")
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	other := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)

	var vehicleID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT id FROM app.vehicle WHERE tenant_id = $1 AND fleet_number = $2`, tenantID, fleet,
	).Scan(&vehicleID))
	plantTrip(t, ctx, admin, tenantID, vehicleID, driver)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	require.Equal(t, []string{fleet},
		fleetNumbers(t, get(t, h, "/api/my/vehicles", tenantID.String(), driver.String())))
	require.Empty(t,
		fleetNumbers(t, get(t, h, "/api/my/vehicles", tenantID.String(), other.String())),
		"a driver on no trip sees nothing, and that is an empty list rather than a refusal")
}

func TestMyTasksNeedsCaptureCapability(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "tasks")
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	technician := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	require.Equal(t, http.StatusOK, get(t, h, "/api/my/tasks", tenantID.String(), driver.String()).Code)
	require.Equal(t, http.StatusForbidden, get(t, h, "/api/my/tasks", tenantID.String(), technician.String()).Code)
}

func TestMyTasksAreActorScoped(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, fleet := plantTenantWithVehicle(t, ctx, admin, "mytasks")
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	other := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)

	var vehicleID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT id FROM app.vehicle WHERE tenant_id = $1 AND fleet_number = $2`, tenantID, fleet,
	).Scan(&vehicleID))

	var mine, theirs uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.inspection_task (tenant_id, vehicle_id, due_at, state, created_at)
		 VALUES ($1, $2, now() - interval '1 day', 'OPEN', now() - interval '2 days') RETURNING id`,
		tenantID, vehicleID,
	).Scan(&mine))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.inspection_task (tenant_id, vehicle_id, due_at, state, created_at)
		 VALUES ($1, $2, now() + interval '1 day', 'OPEN', now() - interval '2 days') RETURNING id`,
		tenantID, vehicleID,
	).Scan(&theirs))
	plantNomination(t, ctx, admin, tenantID, mine, driver)
	plantNomination(t, ctx, admin, tenantID, theirs, other)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := get(t, h, "/api/my/tasks", tenantID.String(), driver.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	var tasks []struct {
		ID          string `json:"id"`
		FleetNumber string `json:"fleetNumber"`
		DueAt       string `json:"dueAt"`
		State       string `json:"state"`
		Overdue     bool   `json:"overdue"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &tasks))
	require.Len(t, tasks, 1, "a driver sees their own task and no one else's")
	require.Equal(t, mine.String(), tasks[0].ID)
	require.Equal(t, fleet, tasks[0].FleetNumber)
	require.Equal(t, "OPEN", tasks[0].State)
	require.True(t, tasks[0].Overdue, "a task past its due date reads overdue")
	_, perr := time.Parse(time.RFC3339, tasks[0].DueAt)
	require.NoError(t, perr, "dueAt is RFC3339")
}

func TestMeCarriesTheTenantTimezone(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	east, _ := plantTenant(t, ctx, admin, "tz-east")
	west, _ := plantTenant(t, ctx, admin, "tz-west")
	for tenantID, zone := range map[uuid.UUID]string{
		east: zoneUTCPlus14,
		west: zoneUTCMinus11,
	} {
		_, err := admin.Exec(ctx,
			`UPDATE app.tenant SET timezone = $2 WHERE id = $1`, tenantID, zone)
		require.NoError(t, err)
	}

	zoneSeen := func(tenantID uuid.UUID) string {
		actor := plantUser(t, ctx, admin, tenantID, auth.RoleOrgAdmin)
		rec := get(t, h, "/api/me", tenantID.String(), actor.String())
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var body struct {
			Timezone string `json:"timezone"`
		}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		return body.Timezone
	}
	require.Equal(t, zoneUTCPlus14, zoneSeen(east))
	require.Equal(t, zoneUTCMinus11, zoneSeen(west))
}

func TestMeCarriesTheTenantDisplayCodePolicy(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	tenantID, _ := plantTenant(t, ctx, admin, "dcp-test")
	_, err := admin.Exec(ctx,
		`UPDATE app.tenant SET display_code_policy = 'GENERATED' WHERE id = $1`, tenantID)
	require.NoError(t, err)

	actor := plantUser(t, ctx, admin, tenantID, auth.RoleOrgAdmin)
	rec := get(t, h, "/api/me", tenantID.String(), actor.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var body struct {
		DisplayCodePolicy string `json:"displayCodePolicy"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Equal(t, "GENERATED", body.DisplayCodePolicy)
}

func TestMeCarriesTheTenantCurrencyAndUnits(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	tenantID, _ := plantTenant(t, ctx, admin, "me-currency")
	_, err := admin.Exec(ctx, `UPDATE app.tenant SET currency = 'USD' WHERE id = $1`, tenantID)
	require.NoError(t, err)

	actor := plantUser(t, ctx, admin, tenantID, auth.RoleOrgAdmin)
	rec := get(t, h, "/api/me", tenantID.String(), actor.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var body struct {
		Currency     string `json:"currency"`
		PressureUnit string `json:"pressureUnit"`
		DistanceUnit string `json:"distanceUnit"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Equal(t, "USD", body.Currency)
	require.Equal(t, "KPA", body.PressureUnit)
	require.Equal(t, "KM", body.DistanceUnit)
}

// The seeded tenant whose figures the database suite pins, so tests only read
// it.
const bacTenant = "11111111-1111-1111-1111-111111111111"

func seedID(key string) uuid.UUID {
	sum := md5.Sum([]byte(key))
	id, err := uuid.FromBytes(sum[:])
	if err != nil {
		panic(err)
	}
	return id
}

func requireSeed(t *testing.T, ctx context.Context, admin *pgx.Conn) {
	t.Helper()
	var n int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.tenant WHERE id = $1`, bacTenant).Scan(&n))
	if n != 1 {
		t.Fatalf("seed fixture not loaded (run make db-reset): the pinned analytics figures live in BAC")
	}
}

type depotFixture struct {
	Tenant, DepotA, DepotB, VehicleA, VehicleB, TyreA, TyreB uuid.UUID
}

func plantDepotFixture(t *testing.T, ctx context.Context, admin *pgx.Conn, label string) depotFixture {
	t.Helper()
	tenantID, _ := plantTenant(t, ctx, admin, label)
	suffix := uuid.NewString()[:8]
	f := depotFixture{Tenant: tenantID}

	for _, d := range []struct {
		id   *uuid.UUID
		name string
	}{{&f.DepotA, "Depot A " + suffix}, {&f.DepotB, "Depot B " + suffix}} {
		require.NoError(t, admin.QueryRow(ctx,
			`INSERT INTO app.depot (tenant_id, name) VALUES ($1, $2) RETURNING id`,
			tenantID, d.name).Scan(d.id))
	}

	var configID, pos uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.axle_configuration (tenant_id, code, name, axle_count)
		 VALUES ($1, $2, 'depot test rig', 1) RETURNING id`,
		tenantID, "DEPOTTEST-"+suffix).Scan(&configID))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.position
		   (tenant_id, configuration_id, code, sequence, axle_number, axle_class, side, slot, is_spare)
		 VALUES ($1, $2, '1', 1, 1, 'STEER'::app.axle_class, 'LEFT'::app.side, 'SINGLE'::app.fitment_slot, false)
		 RETURNING id`,
		tenantID, configID).Scan(&pos))

	for _, sql := range []string{
		`INSERT INTO app.threshold_policy (tenant_id, retread_threshold_mm, warning_threshold_mm, max_retreads, effective_from)
		 VALUES ($1, 4.0, 6.0, 2, '-infinity')`,
		`INSERT INTO app.target_pressure (tenant_id, axle_class, target_kpa, effective_from)
		 VALUES ($1, 'STEER'::app.axle_class, 800, '-infinity')`,
		`INSERT INTO app.exception_rule (tenant_id, code, name, enabled, severity, cleared_by)
		 VALUES ($1, 'FR-EXC-020', 'Tread below removal threshold', true, 'CRITICAL'::app.severity, 'TREAD_READING')`,
	} {
		_, err := admin.Exec(ctx, sql, tenantID)
		require.NoError(t, err)
	}
	for _, cfg := range []struct{ key, value string }{
		{"tread_bands", `[[0,4],[5,7],[8,10],[11,13],[14,null]]`},
		{"forecast_horizon_days", "30"},
		{"inflation_compliance_window_days", "30"},
		{"width_spread_warn_mm", "4"},
		{"dual_mate_warn_mm", "3"},
		{"axle_divergence_warn_mm", "3"},
		{"reading_staleness_days", "28"},
		{"wear_rate_min_distance_km", "1000"},
		{"tread_reading_count", "3"},
		{"tread_capture_granularity_mm", "1.0"},
	} {
		_, err := admin.Exec(ctx,
			`INSERT INTO app.configuration (tenant_id, key, value, effective_from)
			 VALUES ($1, $2, $3::jsonb, '-infinity')`,
			tenantID, cfg.key, cfg.value)
		require.NoError(t, err)
	}

	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	for _, u := range []struct {
		depot   uuid.UUID
		vehicle *uuid.UUID
		tyre    *uuid.UUID
		fleet   string
		casing  string
	}{
		{f.DepotA, &f.VehicleA, &f.TyreA, "DEPOT-A-" + suffix, "100.00"},
		{f.DepotB, &f.VehicleB, &f.TyreB, "DEPOT-B-" + suffix, "200.00"},
	} {
		require.NoError(t, admin.QueryRow(ctx,
			`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, unit_kind, home_depot_id)
			 VALUES ($1, $2, $3, 'HORSE'::app.unit_kind, $4) RETURNING id`,
			tenantID, u.fleet, configID, u.depot).Scan(u.vehicle))
		require.NoError(t, admin.QueryRow(ctx,
			`INSERT INTO app.tyre (tenant_id, display_code, purchase_price, cost_source, new_tread_mm, rand_per_mm, casing_value, state)
			 VALUES ($1, $2, 1000.00, 'INVOICE'::app.cost_source, 14.0, 100.0000, $3::numeric, 'FITTED') RETURNING id`,
			tenantID, "DEPOT-TYRE-"+u.fleet, u.casing).Scan(u.tyre))
		_, err := admin.Exec(ctx,
			`INSERT INTO app.fitment (tenant_id, tyre_id, vehicle_id, position_id, fitted_at, fitted_odometer)
			 VALUES ($1, $2, $3, $4, now() - interval '90 days', 0)`,
			tenantID, *u.tyre, *u.vehicle, pos)
		require.NoError(t, err)

		tx, err := admin.Begin(ctx)
		require.NoError(t, err)
		var inspID, readingID uuid.UUID
		require.NoError(t, tx.QueryRow(ctx,
			`INSERT INTO app.inspection (tenant_id, vehicle_id, user_id, client_uuid, started_at, submitted_at, odometer)
			 VALUES ($1, $2, $3, $4, now() - interval '30 days', now() - interval '30 days', 50000) RETURNING id`,
			tenantID, *u.vehicle, driver, uuid.New()).Scan(&inspID))
		require.NoError(t, tx.QueryRow(ctx,
			`INSERT INTO app.reading (tenant_id, inspection_id, vehicle_id, position_id, tyre_id, pressure_kpa)
			 VALUES ($1, $2, $3, $4, $5, 800) RETURNING id`,
			tenantID, inspID, *u.vehicle, pos, *u.tyre).Scan(&readingID))
		_, err = tx.Exec(ctx,
			`INSERT INTO app.reading_measurement (tenant_id, reading_id, ordinal, position, tread_mm, orientation_known)
			 VALUES ($1, $2, 1, 'OUTER'::app.tread_position, 3.0, true),
			        ($1, $2, 2, 'CENTRE'::app.tread_position, 3.5, true),
			        ($1, $2, 3, 'INNER'::app.tread_position, 4.0, true)`,
			tenantID, readingID)
		require.NoError(t, err)
		require.NoError(t, tx.Commit(ctx))
	}
	evaluateFor(t, ctx, admin, tenantID)
	return f
}

func evaluateFor(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) {
	t.Helper()
	tx, err := admin.Begin(ctx)
	require.NoError(t, err)
	defer tx.Rollback(ctx)
	_, err = tx.Exec(ctx, `SELECT set_config('app.tenant_id', $1, true)`, tenantID.String())
	require.NoError(t, err)
	_, err = tx.Exec(ctx, `SELECT app.evaluate_exceptions()`)
	require.NoError(t, err)
	require.NoError(t, tx.Commit(ctx))
}

func TestPlantDepotFixtureYieldsOneRowPerDepot(t *testing.T) {
	ctx := context.Background()
	_, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "depot-fixture")

	var exceptions, atRisk int
	var atRiskValue string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.v_exception WHERE tenant_id = $1 AND rule_code = 'FR-EXC-020'`, f.Tenant).Scan(&exceptions))
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*), sum(casing_value)::text FROM app.v_tyre_at_risk WHERE tenant_id = $1`, f.Tenant).Scan(&atRisk, &atRiskValue))
	require.Equal(t, 2, exceptions)
	require.Equal(t, 2, atRisk)
	require.Equal(t, "300.00", atRiskValue)

	require.Equal(t, "14fc2c61-398c-3508-084e-d61e615e695e", seedID("controller1").String())
}

func TestATenantThatIsNotActiveIsRefusedWithItsOwnCode(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "inactive")
	userID := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	require.Equal(t, http.StatusOK, get(t, h, "/api/me", tenantID.String(), userID.String()).Code,
		"control: the same user resolves while the tenant is ACTIVE")
	_, err := admin.Exec(ctx, `UPDATE app.tenant SET state = 'SUSPENDED' WHERE id = $1`, tenantID)
	require.NoError(t, err)

	rec := get(t, h, "/api/me", tenantID.String(), userID.String())
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
	var body refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body), rec.Body.String())
	require.Equal(t, "tenant_inactive", body.Code)
	require.Equal(t, "this company's account is not active; contact your fleet office", body.Message)
}

func TestWithActorRefusalLogsTheClientAddress(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenant, _ := plantTenantWithVehicle(t, ctx, admin, "client-log")

	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := get(t, h, "/api/vehicles", tenant.String(), uuid.NewString())

	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
	require.Contains(t, buf.String(), `"client":"192.0.2.1"`)
}

func TestMyTasksNameWhereToCapture(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "capture-where")
	driver := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	nominee := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	plantTrip(t, ctx, admin, f.Tenant, f.Horse, driver)
	free := plantRigUnit(t, ctx, admin, f.Tenant, "TRAILER")
	plantTask := func(unit uuid.UUID) uuid.UUID {
		t.Helper()
		var id uuid.UUID
		require.NoError(t, admin.QueryRow(ctx,
			`INSERT INTO app.inspection_task (tenant_id, vehicle_id, due_at, created_at)
			 VALUES ($1, $2, now() + interval '1 day', now() - interval '2 hours') RETURNING id`,
			f.Tenant, unit).Scan(&id))
		return id
	}
	coupledTask := plantTask(f.Trailer)
	freeTask := plantTask(free)
	plantNomination(t, ctx, admin, f.Tenant, freeTask, nominee)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	mine := func(actor uuid.UUID) map[string]string {
		t.Helper()
		rec := get(t, h, "/api/my/tasks", f.Tenant.String(), actor.String())
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var tasks []struct {
			ID               string `json:"id"`
			CaptureVehicleID string `json:"captureVehicleId"`
		}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &tasks))
		out := map[string]string{}
		for _, task := range tasks {
			out[task.ID] = task.CaptureVehicleID
		}
		return out
	}
	t.Run("a task on a coupled trailer is captured on its horse", func(t *testing.T) {
		require.Equal(t, map[string]string{coupledTask.String(): f.Horse.String()}, mine(driver))
	})
	t.Run("a task on an uncoupled trailer is captured on the trailer", func(t *testing.T) {
		require.Equal(t, map[string]string{freeTask.String(): free.String()}, mine(nominee))
	})
}
