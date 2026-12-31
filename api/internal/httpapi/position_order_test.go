package httpapi_test

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/httpapi"
)

func TestAListOfOneTrucksTyresPutsTheSpareAfterTheLastWheel(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "position-order")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	driver := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	plantSettings(t, ctx, admin, f.Tenant, map[string]string{
		"forecast_band_slack": `[{"min_readings": 2, "slack_pct": 50}]`,
	})

	var positions []uuid.UUID
	for _, p := range []struct {
		code     string
		sequence int
		spare    bool
	}{{"S", 11, true}, {"10", 10, false}, {"9", 9, false}} {
		var id uuid.UUID
		require.NoError(t, admin.QueryRow(ctx,
			`INSERT INTO app.position
			   (tenant_id, configuration_id, code, sequence, axle_number, axle_class, side, slot, is_spare)
			 SELECT v.tenant_id, v.configuration_id, $2, $3, CASE WHEN NOT $4 THEN 3 END,
			        CASE WHEN $4 THEN 'SPARE' ELSE 'DRIVE' END::app.axle_class,
			        CASE WHEN NOT $4 THEN 'RIGHT' END::app.side,
			        CASE WHEN NOT $4 THEN 'SINGLE' END::app.fitment_slot, $4
			   FROM app.vehicle v WHERE v.id = $1
			 RETURNING id`, f.VehicleA, p.code, p.sequence, p.spare).Scan(&id))
		positions = append(positions, id)
	}

	for _, unit := range []struct {
		vehicle     uuid.UUID
		first, last string
	}{{f.VehicleA, "4.0", "3.0"}, {f.VehicleB, "9.0", "5.0"}} {
		var first, last []plantedReading
		for _, position := range positions {
			tyre := plantTyreAt(t, ctx, admin, f.Tenant, "ORDER-"+uuid.NewString()[:8], "FITTED", nil)
			_, err := admin.Exec(ctx,
				`INSERT INTO app.fitment (tenant_id, tyre_id, vehicle_id, position_id, fitted_at, fitted_odometer)
				 VALUES ($1, $2, $3, $4, now() - interval '90 days', 0)`,
				f.Tenant, tyre, unit.vehicle, position)
			require.NoError(t, err)
			first = append(first, plantedReading{position, tyre, [3]string{unit.first, unit.first, unit.first}})
			last = append(last, plantedReading{position, tyre, [3]string{unit.last, unit.last, unit.last}})
		}
		plantSheetAt(t, ctx, admin, f.Tenant, unit.vehicle, driver, time.Now().AddDate(0, 0, -40), 45000, first...)
		plantSheetAt(t, ctx, admin, f.Tenant, unit.vehicle, driver, time.Now().AddDate(0, 0, -10), 55000, last...)
	}
	var sheet uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT id FROM app.inspection WHERE vehicle_id = $1 ORDER BY submitted_at DESC LIMIT 1`, f.VehicleB).Scan(&sheet))

	for _, c := range []struct {
		name, path string
		want       []string
	}{
		{"money at risk", "/api/valuation/at-risk?depot=" + f.DepotA.String(), []string{"1", "9", "10", "S"}},
		{"wear rate", "/api/analytics/wear-rate?depot=" + f.DepotA.String(), []string{"1", "9", "10", "S"}},
		{"removal forecast", "/api/analytics/removal-forecast?includeSpares=true&depot=" + f.DepotB.String(), []string{"9", "10", "S"}},
		{"the readings of an inspection", "/api/vehicles/" + f.VehicleB.String() + "/inspections/" + sheet.String(), []string{"9", "10", "S"}},
	} {
		t.Run(c.name, func(t *testing.T) {
			rec := get(t, h, c.path, f.Tenant.String(), controller.String())
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			type row struct {
				PositionCode string `json:"positionCode"`
			}
			var body struct{ Tyres, Readings []row }
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
			got := []string{}
			for _, r := range append(body.Tyres, body.Readings...) {
				got = append(got, r.PositionCode)
			}
			require.Equal(t, c.want, got)
		})
	}
}

func TestAListOfTrucksPutsPOS2BeforePOS10(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "fleet-order")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	driver := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	plantSettings(t, ctx, admin, f.Tenant, map[string]string{
		"forecast_band_slack": `[{"min_readings": 2, "slack_pct": 50}]`,
	})

	var worn, wearing uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT p.id FROM app.position p JOIN app.vehicle v ON v.configuration_id = p.configuration_id
		  WHERE v.id = $1`, f.VehicleA).Scan(&worn))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.position (tenant_id, configuration_id, code, sequence, axle_number, axle_class, side, slot, is_spare)
		 SELECT tenant_id, configuration_id, '2', 2, 1, 'STEER', 'RIGHT', 'SINGLE', false FROM app.position WHERE id = $1
		 RETURNING id`, worn).Scan(&wearing))

	units := map[string]uuid.UUID{}
	for _, u := range []struct{ fleet, kind string }{{"TRL1", "TRAILER"}, {"POS10", "TRAILER"}, {"POS2", "HORSE"}} {
		var unit uuid.UUID
		require.NoError(t, admin.QueryRow(ctx,
			`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, unit_kind, home_depot_id)
			 SELECT tenant_id, $2, configuration_id, $3::app.unit_kind, home_depot_id FROM app.vehicle WHERE id = $1
			 RETURNING id`, f.VehicleA, u.fleet, u.kind).Scan(&unit))
		units[u.fleet] = unit
	}
	submitted := time.Now().AddDate(0, 0, -10)
	for _, unit := range units {
		var first, last []plantedReading
		for _, p := range []struct {
			position    uuid.UUID
			first, last string
		}{{worn, "4.0", "3.0"}, {wearing, "9.0", "5.0"}} {
			tyre := plantTyreAt(t, ctx, admin, f.Tenant, "FLEET-"+uuid.NewString()[:8], "FITTED", nil)
			_, err := admin.Exec(ctx,
				`INSERT INTO app.fitment (tenant_id, tyre_id, vehicle_id, position_id, fitted_at, fitted_odometer)
				 VALUES ($1, $2, $3, $4, now() - interval '90 days', 0)`, f.Tenant, tyre, unit, p.position)
			require.NoError(t, err)
			first = append(first, plantedReading{p.position, tyre, [3]string{p.first, p.first, p.first}})
			last = append(last, plantedReading{p.position, tyre, [3]string{p.last, p.last, p.last}})
		}
		plantSheetAt(t, ctx, admin, f.Tenant, unit, driver, submitted.AddDate(0, 0, -30), 45000, first...)
		plantSheetAt(t, ctx, admin, f.Tenant, unit, driver, submitted, 55000, last...)
	}
	evaluateFor(t, ctx, admin, f.Tenant)
	plantReport(t, ctx, admin, plantedReport{
		tenant: f.Tenant, motive: units["POS2"], driver: driver,
		trailers: []uuid.UUID{units["TRL1"], units["POS10"]},
		observed: []uuid.UUID{units["TRL1"], units["POS10"], units["POS2"]},
	})
	plantTrip(t, ctx, admin, f.Tenant, units["POS2"], driver)

	tx, err := admin.Begin(ctx)
	require.NoError(t, err)
	defer tx.Rollback(ctx)
	var rigSheet uuid.UUID
	require.NoError(t, tx.QueryRow(ctx,
		`INSERT INTO app.inspection (tenant_id, vehicle_id, user_id, client_uuid, started_at, submitted_at)
		 VALUES ($1, $2, $3, $4, $5, $5) RETURNING id`,
		f.Tenant, units["POS2"], driver, uuid.New(), submitted.AddDate(0, 0, -60)).Scan(&rigSheet))
	for _, trailer := range []string{"TRL1", "POS10"} {
		_, err = tx.Exec(ctx,
			`INSERT INTO app.reading (tenant_id, inspection_id, vehicle_id, position_id) VALUES ($1, $2, $3, $4)`,
			f.Tenant, rigSheet, units[trailer], worn)
		require.NoError(t, err)
	}
	require.NoError(t, tx.Commit(ctx))
	want := []string{"POS2", "POS10", "TRL1"}

	t.Run("NFR-USE-012 a truck list counts as a person does", func(t *testing.T) {
		for _, c := range []struct {
			name, path, field string
			user              uuid.UUID
		}{
			{"money at risk", "/api/valuation/at-risk", "tyres", controller},
			{"the estate", "/api/valuation/estate?level=VEHICLE", "rows", controller},
			{"the list of problems", "/api/exceptions", "exceptions", controller},
			{"tread distribution", "/api/analytics/tread-distribution?level=VEHICLE", "bands", controller},
			{"wear rate", "/api/analytics/wear-rate", "tyres", controller},
			{"removal forecast", "/api/analytics/removal-forecast", "tyres", controller},
			{"units", "/api/vehicles", "", controller},
			{"open fitments", "/api/fitments?open=true", "", controller},
			{"a driver's units", "/api/my/vehicles", "", driver},
			{"the units of an inspection", "/api/vehicles/" + units["POS2"].String() + "/inspections/" + rigSheet.String(), "units", controller},
		} {
			t.Run(c.name, func(t *testing.T) {
				rec := get(t, h, c.path, f.Tenant.String(), c.user.String())
				require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
				list := json.RawMessage(rec.Body.Bytes())
				if c.field != "" {
					var body map[string]json.RawMessage
					require.NoError(t, json.Unmarshal(list, &body))
					list = body[c.field]
				}
				var rows []struct{ FleetNumber, KeyName string }
				require.NoError(t, json.Unmarshal(list, &rows))
				got := []string{}
				for _, r := range rows {
					if fleet := r.FleetNumber + r.KeyName; units[fleet] != uuid.Nil {
						got = append(got, fleet)
					}
				}
				require.Equal(t, want, slices.Compact(got))
			})
		}

		t.Run("the units a driver saw in a rig", func(t *testing.T) {
			reports := listReports(t, h, f.Tenant.String(), controller.String())
			require.Len(t, reports, 1)
			require.Equal(t, want, reports[0].Observed)
		})
	})
}
