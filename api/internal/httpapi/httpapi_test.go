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
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/httpapi"
	"tyreplatform/api/internal/store"
)

// Same contract and rationale as internal/store's testURLs: integration
// tests against a migrated Postgres, skipped when no database is offered.
func testStore(t *testing.T, ctx context.Context) (*store.Store, *pgx.Conn) {
	t.Helper()
	appURL := os.Getenv("TEST_DATABASE_URL")
	adminURL := os.Getenv("TEST_ADMIN_DATABASE_URL")
	if appURL == "" || adminURL == "" {
		t.Skip("TEST_DATABASE_URL / TEST_ADMIN_DATABASE_URL not set; integration test needs a migrated Postgres")
	}

	admin, err := pgx.Connect(ctx, adminURL)
	require.NoError(t, err)
	t.Cleanup(func() { _ = admin.Close(context.Background()) })

	s, err := store.New(ctx, appURL)
	require.NoError(t, err)
	t.Cleanup(s.Close)
	return s, admin
}

// plantTenant creates a throwaway tenant via the admin connection. A test
// plants what it needs so it cannot be perturbed by the fixture; the
// fixture-pinned analytics tests are the deliberate exception and say so
// through requireSeed (TYRE-36).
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
	return tenantID, name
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

// plantTenantInZone is plantTenantWithVehicle for a tenant that is not on the
// runner's clock, the only way to prove a date was computed in the tenant's
// zone rather than coincidentally matching UTC.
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
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	req.Header.Set("X-Tenant-ID", tenant)
	req.Header.Set("X-User-ID", user)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

// patch is post for an edit. The method is the whole of it: chi routes on the
// method, so a request built with the wrong one reaches MethodNotAllowed
// rather than the handler under test.
func patch(t *testing.T, h http.Handler, path, tenant, user, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodPatch, path, strings.NewReader(body))
	req.Header.Set("X-Tenant-ID", tenant)
	req.Header.Set("X-User-ID", user)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

// plantUser adds a user to a planted tenant. The parameter is bound like any
// other; the cast is what tells Postgres the text is a user_role.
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

// plantCaptureFixture plants everything the capture endpoint needs to answer
// except the acting user: one axle configuration shared by a motive unit and
// its trailer (a LEFT/RIGHT running pair off one axle, plus a spare), a
// combination coupling both vehicles with effective_to NULL, the six
// app.configuration keys the response's config block reads, a
// threshold_policy row, a target_pressure row for the running positions'
// axle class, and two backdated inspections on the motive unit's LEFT
// position so previousGoverningMm and the cohort wear rate are real numbers
// rather than nulls that would satisfy the test's presence-only assertions
// vacuously.
//
// It deliberately plants no trip. FR-AUT-005's trip names a specific user,
// and the only user this fixture could name is one it invents, which would
// satisfy nothing the caller's actor actually is, since the caller plants
// its own actors afterwards via plantUser. Callers that need the trip call
// plantTrip once they hold the driver's id.
func plantCaptureFixture(t *testing.T, ctx context.Context, admin *pgx.Conn, label string) (uuid.UUID, uuid.UUID, uuid.UUID) {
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

	// The spare pins "a spare was given a pressure target": it must resolve
	// no target even though the target_pressure row below carries no size_id
	// and would otherwise match anything of the same axle class.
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

	// FR-INS-062: the composition the driver confirms. effective_to NULL is
	// what makes this the CURRENT combination app.v_capture_vehicle resolves
	// through. No configuration_id: CFL-006/CHG-029 (000011) made the
	// combination's shape derived from its members rather than stored.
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

	// The six keys every cfg[...] assertion in the test reads, plus
	// duplicate_inspection_min_hours, which FR-INS-038's 409 needs,
	// submitted_at_future_skew_minutes, which TYRE-166's future-side bound
	// reads on every submit, capture_spares, which cfg["captureSpares"]
	// (TYRE-155) reads, and odometer_rate_window_days, which the capture
	// read's FR-INS-020 rate reads (app.odometer_bounds): a tenant without it
	// is served no rate and no projection, since the SQL has no default (rule
	// 5). Dated -infinity, a fresh tenant's first row (000069), since
	// app.config_for resolves with a strict '<' against the handler's now().
	for _, cfg := range []struct{ key, value string }{
		{"tread_reading_count", "3"},
		{"width_spread_warn_mm", "2.0"},
		{"odometer_max_daily_km", "1000"},
		{"wear_rate_alert_multiple", "1.5"},
		{"tread_capture_granularity_mm", "1.0"},
		{"duplicate_inspection_min_hours", "4"},
		{"submitted_at_future_skew_minutes", "5"},
		{"capture_spares", "true"},
		{"odometer_rate_window_days", "90"},
	} {
		_, err = admin.Exec(ctx,
			`INSERT INTO app.configuration (tenant_id, key, value, effective_from)
			 VALUES ($1, $2, $3::jsonb, '-infinity')`,
			tenantID, cfg.key, cfg.value)
		require.NoError(t, err)
	}

	// The tenant-wide default row app.removal_threshold_mm_for resolves: no
	// operating_group_id, no axle_class, and the -infinity baseline a first
	// row may carry (SRS §5.1, errata E1).
	_, err = admin.Exec(ctx,
		`INSERT INTO app.threshold_policy (tenant_id, retread_threshold_mm, max_retreads, effective_from)
		 VALUES ($1, 4.0, 2, '-infinity')`,
		tenantID)
	require.NoError(t, err)

	// No size_id: applies to every STEER position regardless of what, if
	// anything, is fitted there. warn/critical tolerances take the table's
	// 10/20% defaults (D4).
	_, err = admin.Exec(ctx,
		`INSERT INTO app.target_pressure (tenant_id, axle_class, target_kpa, effective_from)
		 VALUES ($1, 'STEER'::app.axle_class, 800, '-infinity')`,
		tenantID)
	require.NoError(t, err)

	// A tyre with real money on it, fitted to the LEFT running position, with
	// two backdated inspections so previousGoverningMm and the cohort wear
	// rate are real numbers rather than nulls that would satisfy a
	// presence-only assertion vacuously. This proves the monetary-field ban
	// is an actual projection, not a vacuous absence. Attributed to a throwaway driver
	// that is never used to authenticate anything.
	historyDriver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)

	var tyreID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.tyre (tenant_id, display_code, purchase_price, new_tread_mm, rand_per_mm, casing_value, state)
		 VALUES ($1, $2, 3000.00, 14.0, 250.0000, 800.00, 'FITTED') RETURNING id`,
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
		// TYRE-145: app.inspection_is_sealed() keys on the inspection's own
		// created_at against transaction_timestamp(), so an inspection and
		// its reading planted as separate autocommit statements on this
		// *pgx.Conn land in different transactions and the reading insert is
		// refused TY020. One explicit transaction is what submit_inspection
		// itself gives every real capture.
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

	return tenantID, motiveID, trailerID
}

// plantTrip opens userID's trip on the motive motiveID from an hour ago, so
// the driver holds the unit, and the units its open rig tows, across any
// capture window a test submits (FR-VEH-007 and FR-AUT-005 as amended).
// Deliberately not folded into plantCaptureFixture, for the reason its
// docstring gives.
func plantTrip(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID, motiveID, userID uuid.UUID) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.trip (tenant_id, vehicle_id, user_id, started_at)
		 VALUES ($1, $2, $3, now() - interval '1 hour') RETURNING id`,
		tenantID, motiveID, userID).Scan(&id))
	return id
}

// plantNomination names userID for taskID from an hour ago, so the nominee
// holds the task across any instant a test reads it (FR-INS-051 as
// amended).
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
	// CONTROLLER because /api/vehicles requires ViewFleet, which a DRIVER
	// does not hold, it carries CaptureInspection alone.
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

// TYRE-72 D3/U13: the fleet list carries unitKind and status so the rig form
// can filter motive units from towed and hide retired ones. Both source
// relations already project the columns (app.v_depot_vehicle is SELECT v.*,
// 000014), so the plain CONTROLLER scope (app.vehicle, ScopeTenant) is
// enough to prove the shape. The driver's GET /api/my/vehicles is asserted
// unchanged in the same test, the shared shape is not widened for one
// consumer (spec U13, docs/superpowers/specs/2026-09-03-b6-rig-setup-design.md).
func TestListVehiclesCarriesUnitKindAndStatus(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, fleetPlain := plantTenantWithVehicle(t, ctx, admin, "unitkind")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	var plainID, configID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT id, configuration_id FROM app.vehicle WHERE tenant_id = $1 AND fleet_number = $2`,
		tenantID, fleetPlain).Scan(&plainID, &configID))

	// A second unit of a different kind, so the wire carries two distinct
	// values rather than one repeated (U13: the rig form filters motive
	// units from towed by this field).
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

	// GET /api/my/vehicles keeps vehicleJSON's own shape: exactly id,
	// fleetNumber, registration, no new keys. Compared as a key set, not
	// against a fixed struct, so field order carries no meaning here.
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	plantTrip(t, ctx, admin, tenantID, plainID, driver)

	rec = get(t, h, "/api/my/vehicles", tenantID.String(), driver.String())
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

// plantBranding plants a tenant's first branding row, the -infinity baseline
// (000069).
func plantBranding(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, value string) {
	t.Helper()
	_, err := admin.Exec(ctx,
		`INSERT INTO app.configuration (tenant_id, key, value, effective_from)
		 VALUES ($1, 'branding', $2::jsonb, '-infinity')`,
		tenantID, value,
	)
	require.NoError(t, err)
}

// plantBrandingFrom plants a later branding row at now() plus offset, which
// 000069 requires to be zero or more.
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
	// DRIVER is deliberate: branding asserts no capability, and the narrowest
	// role proves that.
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

// FR-CFG-051: configuration applies prospectively only, so the governing
// value is the newest effective_from that is not in the future.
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

// The refusal paths never reach the database, so a nil store keeps these
// runnable without one. They must not silently skip in environments where
// only the unit tests run.
func TestVehiclesWithoutTenantIsUnauthorized(t *testing.T) {
	h := httpapi.New(nil, httpapi.HeaderActorResolver{})

	require.Equal(t, http.StatusUnauthorized, get(t, h, "/api/vehicles", "", "").Code)
	require.Equal(t, http.StatusUnauthorized, get(t, h, "/api/vehicles", "not-a-uuid", "").Code)
}

// No resolver configured is a deployment that cannot name anyone yet: 503,
// never a 401 that sends drivers to a sign-in that cannot help (ADR-0016).
func TestVehiclesWithNoResolverIsUnavailable(t *testing.T) {
	h := httpapi.New(nil, nil)

	require.Equal(t, http.StatusServiceUnavailable, get(t, h, "/api/vehicles", uuid.NewString(), "").Code)
}

func TestHealthzNeedsNoTenant(t *testing.T) {
	h := httpapi.New(nil, nil)
	require.Equal(t, http.StatusOK, get(t, h, "/healthz", "", "").Code)
}

// The refusal envelope as a client meets it (ADR-0012). chi answers an
// unrouted path and a wrong method itself, in text/plain, unless the router
// registers handlers. That is a contract every later endpoint inherits, and
// it must not ship with two exceptions to it.
func TestRefusalsCarryTheEnvelope(t *testing.T) {
	tests := []struct {
		name       string
		resolver   httpapi.ActorResolver
		method     string
		path       string
		wantStatus int
		wantCode   string
	}{
		// Outside /api deliberately: requireActor is mounted on that group and
		// answers before an unrouted path ever reaches chi's NotFound.
		{"an unrouted path", nil, http.MethodGet, "/nothing-here", http.StatusNotFound, "not_found"},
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

// U87: the page asks the server whether its reader sees the tenant or only
// their depots, rather than copying auth.go's scope table into TypeScript.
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

// A syntactically valid identity for a user this tenant cannot see is a
// refusal, not an error and not an empty success.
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

// plantDepotWithVehicle plants a depot and a vehicle homed at it, with no
// membership. Callers join the actor separately, so a test can also plant a
// depot the actor is deliberately not a member of.
//
// The axle-configuration code is unique per call (app.axle_configuration
// carries UNIQUE (tenant_id, code, version)): a test that plants more than
// one depot in the same tenant collides on a shared 'DEPOTTEST' code.
func plantDepotWithVehicle(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) (uuid.UUID, string) {
	t.Helper()
	suffix := uuid.NewString()[:8]

	var depotID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.depot (tenant_id, name, type) VALUES ($1, $2, 'DEPOT') RETURNING id`,
		tenantID, "depot-"+suffix,
	).Scan(&depotID))

	var configID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.axle_configuration (tenant_id, code, name, axle_count)
		 VALUES ($1, $2, 'depot test rig', 2) RETURNING id`, tenantID, "DEPOTTEST-"+suffix,
	).Scan(&configID))

	fleet := "DEPOT-" + suffix
	_, err := admin.Exec(ctx,
		`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, home_depot_id, unit_kind)
		 VALUES ($1, $2, $3, $4, 'HORSE'::app.unit_kind)`,
		tenantID, fleet, configID, depotID)
	require.NoError(t, err)
	return depotID, fleet
}

func joinDepot(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID, userID, depotID uuid.UUID) {
	t.Helper()
	_, err := admin.Exec(ctx,
		`INSERT INTO app.user_depot (tenant_id, user_id, depot_id) VALUES ($1, $2, $3)`,
		tenantID, userID, depotID)
	require.NoError(t, err)
}

func plantDepotVehicle(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID, userID uuid.UUID) string {
	t.Helper()
	depotID, fleet := plantDepotWithVehicle(t, ctx, admin, tenantID)
	joinDepot(t, ctx, admin, tenantID, userID, depotID)
	return fleet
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

// FR-AUT-005 as a route rather than a filter: the fleet list is not a driver's
// to read at all, and ADR-0006 names these per-role tests as the only thing
// standing between a handler that skips the scope view and a quiet
// intra-tenant overexposure.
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

// ADR-0011: PLATFORM_ADMIN rows carry a NULL tenant_id, so the actor lookup
// inside a tenant-bound transaction cannot see them. The refusal is layer 2,
// unresolvable actor, the capability gate is never reached, and the client
// cannot tell this apart from a user that does not exist.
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

// FR-AUT-006/008: the depot roles read the fleet through the depot predicate.
// The negative case is a vehicle homed at a *different* depot, not one homed
// nowhere, a NULL home_depot_id is excluded by any depot join at all, so it
// cannot tell a working predicate from a broken one.
func TestFleetListIsDepotScopedForDepotRoles(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "scoped")
	_, elsewhere := plantDepotWithVehicle(t, ctx, admin, tenantID)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	for _, role := range []auth.Role{auth.RoleTechnician, auth.RoleDepotManager} {
		t.Run(string(role), func(t *testing.T) {
			user := plantUser(t, ctx, admin, tenantID, role)
			mine := plantDepotVehicle(t, ctx, admin, tenantID, user)

			got := fleetNumbers(t, get(t, h, "/api/vehicles", tenantID.String(), user.String()))
			require.Equal(t, []string{mine}, got,
				"a depot role sees its own depot's units and no others")
		})
	}

	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	whole := fleetNumbers(t, get(t, h, "/api/vehicles", tenantID.String(), controller.String()))
	require.Contains(t, whole, elsewhere, "a controller reads the whole tenant (FR-AUT-007)")
}

// A driver out of scope gets an empty list, not a refusal: they are entitled
// to ask what they hold, and the answer is legitimately nothing.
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

// FR-DSH-012. The scope view is the only thing keeping one driver's work list
// from being everyone's, so this asserts rows and not merely a status: a
// handler reading app.inspection_task directly answers 200 with the whole
// tenant's tasks, which no status-code assertion can see.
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

	// Two tasks on one unit no trip covers, each with its own nominee, so the
	// unit filter alone cannot tell them apart.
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

// Rule 6's display half starts here: until /api/me carries it, the web app
// cannot know it is a Johannesburg tenant and every date it renders is the
// browser's guess. Two tenants in different zones, both planted before either
// read: a lone tenant cannot tell a scoped read of app.tenant from an
// unscoped one, but no single arbitrary row can satisfy two actors expecting
// two different zones (rule 1's read half).
func TestMeCarriesTheTenantTimezone(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	east, _ := plantTenant(t, ctx, admin, "tz-east")
	west, _ := plantTenant(t, ctx, admin, "tz-west")
	for tenantID, zone := range map[uuid.UUID]string{
		east: "Pacific/Kiritimati",
		west: "Pacific/Midway",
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
	require.Equal(t, "Pacific/Kiritimati", zoneSeen(east))
	require.Equal(t, "Pacific/Midway", zoneSeen(west))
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

// FR-CFG-021, FR-CFG-022: the client labels money and units from the
// tenant. USD is not the column's default, so a handler that hard-codes ZAR
// fails here; the units cannot vary (tenant_metric_units, 000059).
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

// bacTenant is the acceptance fixture (CLAUDE.md, "Not an audit"): the
// analytics tests read it for the figures the suite pins and never write
// into it. Anything a test needs to plant goes in a throwaway tenant.
const bacTenant = "11111111-1111-1111-1111-111111111111"

// seedID reproduces the seed generators' md5('<key>')::uuid, so a test names
// a fixture row by the key gen_seed_fixture.py wrote rather than by a hex
// literal nobody can check.
func seedID(key string) uuid.UUID {
	sum := md5.Sum([]byte(key))
	id, err := uuid.FromBytes(sum[:])
	if err != nil {
		panic(err)
	}
	return id
}

// requireSeed fails, never skips, when the fixture is absent: a pinned
// figure that skips is a gate that cannot fail (TYRE-36).
func requireSeed(t *testing.T, ctx context.Context, admin *pgx.Conn) {
	t.Helper()
	var n int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.tenant WHERE id = $1`, bacTenant).Scan(&n))
	if n != 1 {
		t.Fatalf("seed fixture not loaded (run make db-reset): the pinned analytics figures live in BAC")
	}
}

// depotFixture is the two-depot control the depot-scope tests need (spec
// U25, U33): two depots, one unit in each with one running tyre at 3.0 mm
// against a 4.0 mm threshold, so every analytics relation yields one row per
// depot and a depot-scoped actor's figure is visibly half the tenant's.
// Casing values differ (100.00 and 200.00) so a sum across depots is a
// number no single depot produces.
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

	// The policy, the pressure target and the configuration are the tenant's
	// -infinity baselines (SRS §5.1, errata E1; 000069), so every resolver's
	// strict "effective_from < at" holds at the planted inspections'
	// submitted_at as well as at now(). The catalogue row is what makes v_exception emit
	// anything (000045 joins app.exception_rule AND enabled).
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
		// app.submit_inspection refuses TY005 without the count (000060), and
		// the exception pass tests submit on this fixture (TYRE-243).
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
		// INVOICE cost so the tread value is ACTUAL; the casing value on the
		// tyre itself resolves as AUDIT (000036), the basis BAC's own tyres
		// carry, so the at-risk counts land in estimated_or_audit_count.
		require.NoError(t, admin.QueryRow(ctx,
			`INSERT INTO app.tyre (tenant_id, display_code, purchase_price, cost_source, new_tread_mm, rand_per_mm, casing_value, state)
			 VALUES ($1, $2, 1000.00, 'INVOICE'::app.cost_source, 14.0, 100.0000, $3::numeric, 'FITTED') RETURNING id`,
			tenantID, "DEPOT-TYRE-"+u.fleet, u.casing).Scan(u.tyre))
		_, err := admin.Exec(ctx,
			`INSERT INTO app.fitment (tenant_id, tyre_id, vehicle_id, position_id, fitted_at, fitted_odometer)
			 VALUES ($1, $2, $3, $4, now() - interval '90 days', 0)`,
			tenantID, *u.tyre, *u.vehicle, pos)
		require.NoError(t, err)

		// One transaction per inspection: reading_sealed (000040, TY020)
		// refuses a reading whose inspection committed earlier. Three
		// measurements in one statement, ordinals 1..3 (000046 judges the
		// set per statement). 3.0 mm governs, below the 4.0 mm threshold.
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
	// Each unit now carries one FR-EXC-020 record, as after the first pass
	// in a deployed fleet (TYRE-243 D10).
	evaluateFor(t, ctx, admin, tenantID)
	return f
}

// evaluateFor runs the exception pass for one tenant in one admin
// transaction, as the after-event pass does: the tenant bound and no actor,
// so its writes read as the system's (TYRE-243 D3).
func evaluateFor(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) {
	t.Helper()
	tx, err := admin.Begin(ctx)
	require.NoError(t, err)
	defer tx.Rollback(ctx) //nolint:errcheck // rollback after commit is a no-op
	_, err = tx.Exec(ctx, `SELECT set_config('app.tenant_id', $1, true)`, tenantID.String())
	require.NoError(t, err)
	_, err = tx.Exec(ctx, `SELECT app.evaluate_exceptions()`)
	require.NoError(t, err)
	require.NoError(t, tx.Commit(ctx))
}

// assignDepot gives userID FR-AUT-006's depot scope: app.v_actor_depot reads
// app.user_depot, so a depot-scoped role with no row here sees nothing.
func assignDepot(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID, userID, depotID uuid.UUID) {
	t.Helper()
	_, err := admin.Exec(ctx,
		`INSERT INTO app.user_depot (tenant_id, user_id, depot_id) VALUES ($1, $2, $3)`,
		tenantID, userID, depotID)
	require.NoError(t, err)
}

// The fixture must produce exactly what the depot-scope tests count on;
// proven through the views the endpoints relay, as postgres, filtered by
// tenant, so a planter drift is found here rather than read as an endpoint
// bug.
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

// FR-TEN-009's explanatory message, on its own code so the outbox can hold
// a capture through a suspension instead of failing it (TYRE-376, spec
// section 4).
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

// FR-AUD-004: a refusal withActor makes is logged with the client address
// like one requireActor makes (spec section 1, Logging a refusal).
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

// Where a task is captured (spec, The driver's phone): a coupled trailer's
// task through its motive when the driver can capture the motive, since a
// solo trailer capture would lose the rig; otherwise on its own unit.
func TestMyTasksNameWhereToCapture(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horseID, trailerID := plantCaptureFixture(t, ctx, admin, "capture-where")
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	nominee := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	plantTrip(t, ctx, admin, tenantID, horseID, driver)
	free := plantRigUnit(t, ctx, admin, tenantID, "TRAILER")
	plantTask := func(unit uuid.UUID) uuid.UUID {
		t.Helper()
		var id uuid.UUID
		require.NoError(t, admin.QueryRow(ctx,
			`INSERT INTO app.inspection_task (tenant_id, vehicle_id, due_at, created_at)
			 VALUES ($1, $2, now() + interval '1 day', now() - interval '2 hours') RETURNING id`,
			tenantID, unit).Scan(&id))
		return id
	}
	coupledTask := plantTask(trailerID)
	freeTask := plantTask(free)
	plantNomination(t, ctx, admin, tenantID, freeTask, nominee)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	mine := func(actor uuid.UUID) map[string]string {
		t.Helper()
		rec := get(t, h, "/api/my/tasks", tenantID.String(), actor.String())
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
	require.Equal(t, map[string]string{coupledTask.String(): horseID.String()}, mine(driver))
	require.Equal(t, map[string]string{freeTask.String(): free.String()}, mine(nominee))
}
