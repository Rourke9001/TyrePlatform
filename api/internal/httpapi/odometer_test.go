package httpapi_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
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

// tenantDay is the tenant's today offset by days, as SQL reads it in the
// tenant's zone (rule 6), and the same day as TY037's messages write it.
func tenantDay(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, days int) (iso, words string) {
	t.Helper()
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT d::text, to_char(d, 'DD Mon YYYY')
		   FROM (SELECT app.tenant_today(timezone) + $2::int AS d FROM app.tenant WHERE id = $1) x`,
		tenantID, days).Scan(&iso, &words))
	return iso, words
}

func plantOdometer(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID, unit uuid.UUID, day string, km int64, source string) {
	t.Helper()
	_, err := admin.Exec(ctx,
		`INSERT INTO app.vehicle_odometer_reading (tenant_id, vehicle_id, reading_date, odometer_km, source)
		 VALUES ($1, $2, $3::date, $4, $5::app.reading_source)`, tenantID, unit, day, km, source)
	require.NoError(t, err)
}

func odometerRows(t *testing.T, ctx context.Context, admin *pgx.Conn, unit uuid.UUID) int {
	t.Helper()
	var n int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.vehicle_odometer_reading WHERE vehicle_id = $1`, unit).Scan(&n))
	return n
}

type odometerReading struct {
	ReadingDate string `json:"readingDate"`
	OdometerKm  int64  `json:"odometerKm"`
	Source      string `json:"source"`
}

func latestOdometer(t *testing.T, h http.Handler, tenantID, user, unit uuid.UUID) *odometerReading {
	t.Helper()
	rec := get(t, h, "/api/vehicles/"+unit.String(), tenantID.String(), user.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var body struct {
		LatestOdometer *odometerReading `json:"latestOdometer"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	return body.LatestOdometer
}

func odometerBody(day string, km int64) string {
	return fmt.Sprintf(`{"readingDate":%q,"odometerKm":%d}`, day, km)
}

// The unit read carries the latest reading as capture picks it: the latest
// day, and on a day two sources share, the higher km (FR-IMP-015).
func TestUnitReadCarriesTheLatestOdometer(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "odo-latest")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	horse := plantRigUnit(t, ctx, admin, tenantID, "HORSE")

	require.Nil(t, latestOdometer(t, h, tenantID, controller, horse))

	d40, _ := tenantDay(t, ctx, admin, tenantID, -40)
	d10, _ := tenantDay(t, ctx, admin, tenantID, -10)
	plantOdometer(t, ctx, admin, tenantID, horse, d40, 290000, "LOGBOOK")
	plantOdometer(t, ctx, admin, tenantID, horse, d10, 300000, "LOGBOOK")
	plantOdometer(t, ctx, admin, tenantID, horse, d10, 300400, "FUEL_RECORD")

	require.Equal(t, &odometerReading{ReadingDate: d10, OdometerKm: 300400, Source: "FUEL_RECORD"},
		latestOdometer(t, h, tenantID, controller, horse))
}

func TestCheckAndRecordOdometerReading(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "odo-record")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	horse := plantRigUnit(t, ctx, admin, tenantID, "HORSE")
	d10, _ := tenantDay(t, ctx, admin, tenantID, -10)
	d5, _ := tenantDay(t, ctx, admin, tenantID, -5)
	plantOdometer(t, ctx, admin, tenantID, horse, d10, 100000, "LOGBOOK")
	base := "/api/vehicles/" + horse.String() + "/odometer-readings"

	rec := post(t, h, base+"/check", tenantID.String(), controller.String(), odometerBody(d5, 104000))
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var check struct {
		Previous *odometerReading `json:"previous"`
		KmPerDay *int64           `json:"kmPerDay"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &check))
	require.Equal(t, &odometerReading{ReadingDate: d10, OdometerKm: 100000, Source: "LOGBOOK"}, check.Previous)
	require.NotNil(t, check.KmPerDay)
	require.Equal(t, int64(800), *check.KmPerDay)
	require.Equal(t, 1, odometerRows(t, ctx, admin, horse), "the check wrote a reading")

	rec = post(t, h, base, tenantID.String(), controller.String(), odometerBody(d5, 104000))
	require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())
	require.Empty(t, rec.Body.String())
	var source string
	var imported bool
	var createdBy uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT source::text, imported, created_by FROM app.vehicle_odometer_reading
		  WHERE vehicle_id = $1 AND reading_date = $2::date`, horse, d5).Scan(&source, &imported, &createdBy))
	require.Equal(t, "MANUAL", source)
	require.False(t, imported)
	require.Equal(t, controller, createdBy)

	require.Equal(t, &odometerReading{ReadingDate: d5, OdometerKm: 104000, Source: "MANUAL"},
		latestOdometer(t, h, tenantID, controller, horse))
}

func TestOdometerReadingBodyIsValidated(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "odo-body")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	horse := plantRigUnit(t, ctx, admin, tenantID, "HORSE")
	today, _ := tenantDay(t, ctx, admin, tenantID, 0)

	cases := []struct {
		name, body string
		status     int
		code, msg  string
	}{
		{"empty", `{}`, http.StatusUnprocessableEntity, "invalid_submission", "readingDate is required"},
		{"not a day", `{"readingDate":"2026-02-30","odometerKm":1}`, http.StatusUnprocessableEntity,
			"invalid_submission", "readingDate must be a date as YYYY-MM-DD"},
		{"no km", fmt.Sprintf(`{"readingDate":%q}`, today), http.StatusUnprocessableEntity,
			"invalid_submission", "odometerKm is required"},
		{"negative", fmt.Sprintf(`{"readingDate":%q,"odometerKm":-1}`, today), http.StatusUnprocessableEntity,
			"invalid_submission", "odometerKm must be a whole number of kilometres, zero or more"},
		{"fraction", fmt.Sprintf(`{"readingDate":%q,"odometerKm":1.5}`, today), http.StatusBadRequest,
			"malformed_json", ""},
		{"string", fmt.Sprintf(`{"readingDate":%q,"odometerKm":"412833"}`, today), http.StatusBadRequest,
			"malformed_json", ""},
	}
	for _, path := range []string{"/odometer-readings/check", "/odometer-readings"} {
		for _, c := range cases {
			t.Run(path+" "+c.name, func(t *testing.T) {
				rec := post(t, h, "/api/vehicles/"+horse.String()+path, tenantID.String(), controller.String(), c.body)
				require.Equal(t, c.status, rec.Code, rec.Body.String())
				var ref refusalBody
				require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
				require.Equal(t, c.code, ref.Code)
				if c.msg != "" {
					require.Equal(t, c.msg, ref.Message)
				}
			})
		}
	}
	require.Zero(t, odometerRows(t, ctx, admin, horse))
}

// TY037's sentences are written in SQL and reach the wire as they are.
func TestOdometerReadingRefusals(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "odo-refuse")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	horse := plantRigUnit(t, ctx, admin, tenantID, "HORSE")
	trailer := plantRigUnit(t, ctx, admin, tenantID, "TRAILER")
	d10, d10words := tenantDay(t, ctx, admin, tenantID, -10)
	today, _ := tenantDay(t, ctx, admin, tenantID, 0)
	plantOdometer(t, ctx, admin, tenantID, horse, d10, 100000, "LOGBOOK")

	cases := []struct {
		name string
		unit uuid.UUID
		day  string
		msg  string
	}{
		{"trailer", trailer, today, "This unit has no odometer to record."},
		{"same day", horse, d10, "This unit already has 100,000 km on " + d10words + ", from a logbook."},
	}
	for _, path := range []string{"/odometer-readings/check", "/odometer-readings"} {
		for _, c := range cases {
			t.Run(path+" "+c.name, func(t *testing.T) {
				rec := post(t, h, "/api/vehicles/"+c.unit.String()+path, tenantID.String(), controller.String(),
					odometerBody(c.day, 100000))
				require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
				var ref refusalBody
				require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
				require.Equal(t, refusalBody{Code: "TY037", Message: c.msg}, ref)
			})
		}
	}
	require.Equal(t, 1, odometerRows(t, ctx, admin, horse))
	require.Zero(t, odometerRows(t, ctx, admin, trailer))
}

// ManageAssets gates both routes, and a unit outside the actor's depots or
// fleet reads as unknown (FR-AUT-008, ADR-0011).
func TestOdometerReadingIsCapabilityGatedAndScoped(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "odo-scope")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	technician := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	mineDepot, _ := plantDepotWithVehicle(t, ctx, admin, tenantID)
	joinDepot(t, ctx, admin, tenantID, manager, mineDepot)
	_, elsewhereFleet := plantDepotWithVehicle(t, ctx, admin, tenantID)
	var elsewhere uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT id FROM app.vehicle WHERE tenant_id = $1 AND fleet_number = $2`, tenantID, elsewhereFleet).Scan(&elsewhere))
	otherTenant, _ := plantTenant(t, ctx, admin, "odo-scope-other")
	otherHorse := plantRigUnit(t, ctx, admin, otherTenant, "HORSE")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	today, _ := tenantDay(t, ctx, admin, tenantID, 0)

	cases := []struct {
		name      string
		user      uuid.UUID
		unit      uuid.UUID
		status    int
		code, msg string
	}{
		{"technician", technician, elsewhere, http.StatusForbidden, "forbidden", "this action is not permitted for this role"},
		{"driver", driver, elsewhere, http.StatusForbidden, "forbidden", "this action is not permitted for this role"},
		{"other depot", manager, elsewhere, http.StatusNotFound, "not_found", "no such unit in this fleet"},
		{"other fleet", controller, otherHorse, http.StatusNotFound, "not_found", "no such unit in this fleet"},
	}
	for _, path := range []string{"/odometer-readings/check", "/odometer-readings"} {
		for _, c := range cases {
			t.Run(path+" "+c.name, func(t *testing.T) {
				rec := post(t, h, "/api/vehicles/"+c.unit.String()+path, tenantID.String(), c.user.String(),
					odometerBody(today, 1000))
				require.Equal(t, c.status, rec.Code, rec.Body.String())
				var ref refusalBody
				require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
				require.Equal(t, refusalBody{Code: c.code, Message: c.msg}, ref)
			})
		}
	}
	require.Zero(t, odometerRows(t, ctx, admin, elsewhere))
	require.Zero(t, odometerRows(t, ctx, admin, otherHorse))

	// control: the controller reaches the out-of-depot unit
	rec := post(t, h, "/api/vehicles/"+elsewhere.String()+"/odometer-readings", tenantID.String(), controller.String(),
		odometerBody(today, 1000))
	require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())
}

// The bound is the tenant's today (rule 6). Kiritimati is ahead of UTC and
// Pago Pago behind it, so a UTC bound fails one of the two at every hour.
func TestOdometerReadingIsBoundByTheTenantsCalendar(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	ahead, _ := plantTenantInZone(t, ctx, admin, "odo-kiritimati", "Pacific/Kiritimati")
	aheadUser := plantUser(t, ctx, admin, ahead, auth.RoleController)
	aheadHorse := plantRigUnit(t, ctx, admin, ahead, "HORSE")
	aheadToday, _ := tenantDay(t, ctx, admin, ahead, 0)
	rec := post(t, h, "/api/vehicles/"+aheadHorse.String()+"/odometer-readings", ahead.String(), aheadUser.String(),
		odometerBody(aheadToday, 1000))
	require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())

	behind, _ := plantTenantInZone(t, ctx, admin, "odo-pago-pago", "Pacific/Pago_Pago")
	behindUser := plantUser(t, ctx, admin, behind, auth.RoleController)
	behindHorse := plantRigUnit(t, ctx, admin, behind, "HORSE")
	_, behindTodayWords := tenantDay(t, ctx, admin, behind, 0)
	behindTomorrow, _ := tenantDay(t, ctx, admin, behind, 1)
	rec = post(t, h, "/api/vehicles/"+behindHorse.String()+"/odometer-readings", behind.String(), behindUser.String(),
		odometerBody(behindTomorrow, 1000))
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, refusalBody{Code: "TY037", Message: "A reading cannot be dated after today, " + behindTodayWords + "."}, ref)
}

// odometerRace holds session B's write to a unit's odometer history open,
// runs writer A against the same unit, and returns A's outcome once B has
// committed. A must be seen waiting on B first: each odometer writer reads
// only committed rows, so unless writers on one unit queue, A passes its
// checks beside B's uncommitted reading and both land (BR-INS-002, TYRE-505).
// bThen, when given, is B's next statement, run once A waits.
func odometerRace(t *testing.T, ctx context.Context, s *store.Store, admin *pgx.Conn, key store.ActorKey,
	b, bThen func(tx pgx.Tx) error, a func() error) error {
	t.Helper()
	release := make(chan struct{})
	released := false
	free := func() {
		if !released {
			released = true
			close(release)
		}
	}
	t.Cleanup(free)

	bPid, bDone := make(chan uint32, 1), make(chan error, 1)
	go func() {
		bDone <- s.InActorTx(ctx, key, func(tx pgx.Tx, _ auth.Actor) error {
			var p uint32
			if err := tx.QueryRow(ctx, `SELECT pg_backend_pid()`).Scan(&p); err != nil {
				return err
			}
			if err := b(tx); err != nil {
				return err
			}
			bPid <- p
			<-release
			if bThen != nil {
				return bThen(tx)
			}
			return nil
		})
	}()
	var pid uint32
	select {
	case pid = <-bPid:
	case err := <-bDone:
		t.Fatalf("session B did not write: %v", err)
	}

	aDone := make(chan error, 1)
	go func() { aDone <- a() }()
	deadline := time.Now().Add(15 * time.Second)
	for {
		select {
		case err := <-aDone:
			t.Fatalf("writer A finished while B's reading was uncommitted: %v", err)
		default:
		}
		var waiting int
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT count(*) FROM pg_stat_activity WHERE $1::int = ANY (pg_blocking_pids(pid))`, pid).Scan(&waiting))
		if waiting > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("writer A never waited on session B")
		}
		time.Sleep(20 * time.Millisecond)
	}
	free()
	require.NoError(t, <-bDone)
	return <-aDone
}

// Every writer of a unit's odometer history waits out another writer of the
// same unit, and then meets the reading it committed (BR-INS-002, U295,
// TYRE-505). B records 58,000 km ten days back; each writer A offers
// 55,000 km on a later day, which is below it. Run unqueued, A's reading
// lands and the history decreases for good (DR-018).
func TestOdometerWritersOnOneUnitRunOneAtATime(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	bWrites := func(unit uuid.UUID, day string) func(tx pgx.Tx) error {
		return func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx,
				`INSERT INTO app.vehicle_odometer_reading (tenant_id, vehicle_id, reading_date, odometer_km, source)
				 VALUES (app.current_tenant_id(), $1, $2::date, 58000, 'LOGBOOK')`, unit, day)
			return err
		}
	}
	insertAs := func(exec func(context.Context, string, ...any) (pgconn.CommandTag, error), tenantID, unit uuid.UUID, day string) error {
		_, err := exec(ctx,
			`INSERT INTO app.vehicle_odometer_reading (tenant_id, vehicle_id, reading_date, odometer_km, source)
			 VALUES ($1, $2, $3::date, 55000, 'FUEL_RECORD')`, tenantID, unit, day)
		return err
	}
	requireCode := func(t *testing.T, err error, code string) {
		t.Helper()
		var pgErr *pgconn.PgError
		require.ErrorAs(t, err, &pgErr)
		require.Equal(t, code, pgErr.Code, pgErr.Message)
	}

	cases := []struct {
		name string
		// a is writer A; it returns what the case asserts on.
		a func(t *testing.T, tenantID, unit uuid.UUID, key store.ActorKey, d5 string) func() error
		// check asserts A's outcome.
		check func(t *testing.T, err error)
	}{
		{"a raw insert as the app login", func(t *testing.T, tenantID, unit uuid.UUID, key store.ActorKey, d5 string) func() error {
			return func() error {
				return s.InActorTx(ctx, key, func(tx pgx.Tx, _ auth.Actor) error {
					return insertAs(tx.Exec, tenantID, unit, d5)
				})
			}
		}, func(t *testing.T, err error) { requireCode(t, err, "TY001") }},
		{"a raw insert as the owner", func(t *testing.T, tenantID, unit uuid.UUID, _ store.ActorKey, d5 string) func() error {
			owner, err := pgx.Connect(ctx, os.Getenv("TEST_ADMIN_DATABASE_URL"))
			require.NoError(t, err)
			t.Cleanup(func() { _ = owner.Close(context.Background()) })
			return func() error { return insertAs(owner.Exec, tenantID, unit, d5) }
		}, func(t *testing.T, err error) { requireCode(t, err, "TY001") }},
		{"the import", func(t *testing.T, tenantID, unit uuid.UUID, key store.ActorKey, d5 string) func() error {
			var fleet string
			require.NoError(t, admin.QueryRow(ctx, `SELECT fleet_number FROM app.vehicle WHERE id = $1`, unit).Scan(&fleet))
			_, err := admin.Exec(ctx,
				`UPDATE app.tenant SET history_horizon = app.tenant_today(timezone) - 1 WHERE id = $1`, tenantID)
			require.NoError(t, err)
			file := "fleet_number,inspection_date,odometer_km\n" + fleet + "," + d5 + ",55000\n"
			return func() error {
				return s.InActorTx(ctx, key, func(tx pgx.Tx, _ auth.Actor) error {
					_, err := tx.Exec(ctx, `SELECT app.odometer_import_commit($1)`, file)
					return err
				})
			}
		}, func(t *testing.T, err error) { requireCode(t, err, "TY001") }},
		{"a submit", func(t *testing.T, tenantID, unit uuid.UUID, key store.ActorKey, _ string) func() error {
			var body map[string]any
			require.NoError(t, json.Unmarshal([]byte(captureFixture(t, ctx, admin, tenantID, unit)), &body))
			body["odometer_km"] = 55000
			raw, err := json.Marshal(body)
			require.NoError(t, err)
			return func() error {
				return s.InActorTx(ctx, key, func(tx pgx.Tx, _ auth.Actor) error {
					var id uuid.UUID
					var created bool
					if err := tx.QueryRow(ctx, `SELECT inspection_id, created FROM app.submit_inspection($1::jsonb)`,
						string(raw)).Scan(&id, &created); err != nil {
						return err
					}
					var warned int
					if err := tx.QueryRow(ctx,
						`SELECT count(*) FROM app.inspection_warning
						  WHERE inspection_id = $1 AND warning_code = 'DR-020' AND entered_value = '55000'`, id).
						Scan(&warned); err != nil {
						return err
					}
					if warned != 1 {
						return fmt.Errorf("the refused odometer left %d DR-020 warnings, not 1", warned)
					}
					return nil
				})
			}
		}, func(t *testing.T, err error) { require.NoError(t, err) }},
		{"a manual entry by a tenant-wide actor", func(t *testing.T, tenantID, unit uuid.UUID, key store.ActorKey, d5 string) func() error {
			return func() error {
				rec := post(t, h, "/api/vehicles/"+unit.String()+"/odometer-readings", tenantID.String(),
					key.UserID.String(), odometerBody(d5, 55000))
				if rec.Code != http.StatusUnprocessableEntity {
					return fmt.Errorf("answered %d: %s", rec.Code, rec.Body.String())
				}
				return nil
			}
		}, func(t *testing.T, err error) { require.NoError(t, err) }},
		{"a manual entry by a depot actor", func(t *testing.T, tenantID, unit uuid.UUID, _ store.ActorKey, d5 string) func() error {
			var depot uuid.UUID
			require.NoError(t, admin.QueryRow(ctx,
				`INSERT INTO app.depot (tenant_id, name, type) VALUES ($1, $2, 'DEPOT') RETURNING id`,
				tenantID, "depot-"+uuid.NewString()[:8]).Scan(&depot))
			_, err := admin.Exec(ctx, `UPDATE app.vehicle SET home_depot_id = $2 WHERE id = $1`, unit, depot)
			require.NoError(t, err)
			manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
			joinDepot(t, ctx, admin, tenantID, manager, depot)
			return func() error {
				rec := post(t, h, "/api/vehicles/"+unit.String()+"/odometer-readings", tenantID.String(),
					manager.String(), odometerBody(d5, 55000))
				if rec.Code != http.StatusUnprocessableEntity {
					return fmt.Errorf("answered %d: %s", rec.Code, rec.Body.String())
				}
				return nil
			}
		}, func(t *testing.T, err error) { require.NoError(t, err) }},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			tenantID, horse, _ := plantCaptureFixture(t, ctx, admin, "odo-race")
			controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
			key := store.ActorKey{TenantID: tenantID, UserID: controller}
			d20, _ := tenantDay(t, ctx, admin, tenantID, -20)
			d10, _ := tenantDay(t, ctx, admin, tenantID, -10)
			d5, _ := tenantDay(t, ctx, admin, tenantID, -5)
			plantOdometer(t, ctx, admin, tenantID, horse, d20, 50000, "LOGBOOK")
			a := c.a(t, tenantID, horse, key, d5)

			c.check(t, odometerRace(t, ctx, s, admin, key, bWrites(horse, d10), nil, a))

			var falls int
			require.NoError(t, admin.QueryRow(ctx,
				`SELECT count(*) FROM app.vehicle_odometer_reading a
				   JOIN app.vehicle_odometer_reading b ON b.vehicle_id = a.vehicle_id
				                                     AND b.reading_date > a.reading_date
				                                     AND b.odometer_km < a.odometer_km
				  WHERE a.vehicle_id = $1`, horse).Scan(&falls))
			require.Zero(t, falls, "the unit's odometer history decreases")
			require.Equal(t, 2, odometerRows(t, ctx, admin, horse))
		})
	}
}

// A manual entry holds its unit as every odometer writer's trigger does
// (000080), never FOR SHARE: a request that held a share lock and then wrote
// would wait on another holding the same, and the two would deadlock into a
// 503. B holds the unit FOR SHARE, as any in-flight write on the unit may,
// and writes a reading once the depot manager's entry waits on it.
func TestOdometerManualEntryNeverUpgradesAShareLock(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	tenantID, _ := plantTenant(t, ctx, admin, "odo-share")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	depot, fleet := plantDepotWithVehicle(t, ctx, admin, tenantID)
	joinDepot(t, ctx, admin, tenantID, manager, depot)
	var unit uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT id FROM app.vehicle WHERE tenant_id = $1 AND fleet_number = $2`, tenantID, fleet).Scan(&unit))
	d10, d10words := tenantDay(t, ctx, admin, tenantID, -10)
	d5, _ := tenantDay(t, ctx, admin, tenantID, -5)

	var answer *httptest.ResponseRecorder
	err := odometerRace(t, ctx, s, admin, store.ActorKey{TenantID: tenantID, UserID: controller},
		func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `SELECT 1 FROM app.vehicle WHERE id = $1 FOR SHARE`, unit)
			return err
		},
		func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx,
				`INSERT INTO app.vehicle_odometer_reading (tenant_id, vehicle_id, reading_date, odometer_km, source)
				 VALUES (app.current_tenant_id(), $1, $2::date, 58000, 'LOGBOOK')`, unit, d10)
			return err
		},
		func() error {
			answer = post(t, h, "/api/vehicles/"+unit.String()+"/odometer-readings", tenantID.String(),
				manager.String(), odometerBody(d5, 55000))
			return nil
		})
	require.NoError(t, err)
	require.Equal(t, http.StatusUnprocessableEntity, answer.Code, answer.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(answer.Body.Bytes(), &ref))
	require.Equal(t, refusalBody{Code: "TY037",
		Message: "That is below the reading before it: 58,000 km on " + d10words + ", from a logbook."}, ref)
	require.Equal(t, 1, odometerRows(t, ctx, admin, unit))
}

// Two manual entries for one unit and day: the second waits out the first
// and is refused in TY037's words, naming the reading the first recorded,
// never as the key's bare 409 (TYRE-322 R1b). A tenant-wide actor's entry
// holds the unit before its check, as a depot actor's does.
func TestOdometerManualEntriesOnOneDayQueue(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	tenantID, _ := plantTenant(t, ctx, admin, "odo-same-day")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	horse := plantRigUnit(t, ctx, admin, tenantID, "HORSE")
	d5, d5words := tenantDay(t, ctx, admin, tenantID, -5)

	var answer *httptest.ResponseRecorder
	err := odometerRace(t, ctx, s, admin, store.ActorKey{TenantID: tenantID, UserID: controller},
		func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `SELECT app.record_odometer_reading($1, $2::date, 55000)`, horse, d5)
			return err
		}, nil,
		func() error {
			answer = post(t, h, "/api/vehicles/"+horse.String()+"/odometer-readings", tenantID.String(),
				controller.String(), odometerBody(d5, 55000))
			return nil
		})
	require.NoError(t, err)
	require.Equal(t, http.StatusUnprocessableEntity, answer.Code, answer.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(answer.Body.Bytes(), &ref))
	require.Equal(t, refusalBody{Code: "TY037",
		Message: "This unit already has 55,000 km on " + d5words + ", entered by hand."}, ref)
	require.Equal(t, 1, odometerRows(t, ctx, admin, horse))
}
