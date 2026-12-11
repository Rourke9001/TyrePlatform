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
