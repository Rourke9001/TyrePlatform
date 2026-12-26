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
)

type dashboard struct {
	AsAt         string         `json:"asAt"`
	MoneyVisible bool           `json:"moneyVisible"`
	Scope        map[string]any `json:"scope"`
	ValueAtRisk  struct {
		JudgedAt string      `json:"judgedAt"`
		Running  atRiskClass `json:"running"`
		Spare    atRiskClass `json:"spare"`
	} `json:"valueAtRisk"`
	Estate struct {
		estateRow
		JudgedAt string `json:"judgedAt"`
	} `json:"estate"`
	Exceptions struct {
		JudgedAt   string           `json:"judgedAt"`
		Open       int64            `json:"open"`
		Urgent     int64            `json:"urgent"`
		Total      int64            `json:"total"`
		BySeverity map[string]int64 `json:"bySeverity"`
		ByRule     []struct {
			RuleCode string `json:"ruleCode"`
			Open     int64  `json:"open"`
		} `json:"byRule"`
		RulesConfigured int64 `json:"rulesConfigured"`
	} `json:"exceptions"`
	BelowThreshold struct {
		JudgedAt string `json:"judgedAt"`
		Running  int64  `json:"running"`
		Spare    int64  `json:"spare"`
	} `json:"belowThreshold"`
	Units struct {
		JudgedAt     string `json:"judgedAt"`
		Total        int64  `json:"total"`
		Scheduled    int64  `json:"scheduled"`
		Covered      int64  `json:"covered"`
		Unscheduled  int64  `json:"unscheduled"`
		Stale        int64  `json:"stale"`
		StaleUnknown int64  `json:"staleUnknown"`
	} `json:"units"`
	OverdueTasks              int64 `json:"overdueTasks"`
	PendingCompositionReports int64 `json:"pendingCompositionReports"`
	InflationCompliance       struct {
		JudgedAt    string  `json:"judgedAt"`
		WindowDays  *int    `json:"windowDays"`
		Unavailable *string `json:"unavailable"`
		Bands       []any   `json:"bands"`
	} `json:"inflationCompliance"`
	TreadDistribution []bandRow `json:"treadDistribution"`
	TreadJudgedAt     string    `json:"treadJudgedAt"`
	RemovalForecast   struct {
		HorizonDays *int    `json:"horizonDays"`
		From        string  `json:"from"`
		Unavailable *string `json:"unavailable"`
		DueCount    *int64  `json:"dueCount"`
	} `json:"removalForecast"`
	IrregularWear struct {
		JudgedAt     string   `json:"judgedAt"`
		RuleCode     string   `json:"ruleCode"`
		SpreadWarnMm *float64 `json:"spreadWarnMm"`
		Running      int64    `json:"running"`
		Spare        int64    `json:"spare"`
	} `json:"irregularWear"`
}

func readDashboard(t *testing.T, h http.Handler, path, tenant, user string) dashboard {
	t.Helper()
	rec := get(t, h, path, tenant, user)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var d dashboard
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &d))
	return d
}

func TestDashboardIsGatedOnViewFleet(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "dashboard-gate")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	t.Run("a driver is refused", func(t *testing.T) {
		driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
		require.Equal(t, http.StatusForbidden, get(t, h, "/api/dashboard", tenantID.String(), driver.String()).Code)
	})
	t.Run("nobody signed in is refused", func(t *testing.T) {
		require.Equal(t, http.StatusUnauthorized, get(t, h, "/api/dashboard", "", "").Code)
	})
	t.Run("a technician of a bare tenant reads no figure and no money", func(t *testing.T) {
		technician := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)
		d := readDashboard(t, h, "/api/dashboard", tenantID.String(), technician.String())
		require.False(t, d.MoneyVisible)
		require.Equal(t, int64(0), d.Exceptions.Open)
		require.Nil(t, d.ValueAtRisk.Running.CasingValueAtRisk)
		require.Equal(t, ptr("NO_HORIZON"), d.RemovalForecast.Unavailable)
		require.Nil(t, d.IrregularWear.SpreadWarnMm)
		_, err := time.Parse(time.RFC3339Nano, d.AsAt)
		require.NoError(t, err)
	})
}

func TestDashboardRelaysEveryPinnedFigure(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	requireSeed(t, ctx, admin)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	d := readDashboard(t, h, "/api/dashboard", bacTenant, seedID("controller1").String())

	thirtyDays := 30

	t.Run("the reader sees the whole fleet and its money", func(t *testing.T) {
		require.True(t, d.MoneyVisible)
		require.Equal(t, "TENANT", d.Scope["level"])
	})

	t.Run("value at risk", func(t *testing.T) {
		require.Equal(t, "TODAY", d.ValueAtRisk.JudgedAt)
		require.Equal(t, ptr("16537.50"), d.ValueAtRisk.Running.CasingValueAtRisk)
		require.Equal(t, int64(9), d.ValueAtRisk.Running.AuditCount)
		require.Equal(t, ptr("1837.50"), d.ValueAtRisk.Spare.CasingValueAtRisk)
	})

	t.Run("the estate", func(t *testing.T) {
		require.Equal(t, "ALL", d.Estate.LocationClass)
		require.Equal(t, int64(27), d.Estate.TyreCount)
		require.Equal(t, ptr("70183.50"), d.Estate.TotalValue)
		require.Equal(t, int64(27), d.Estate.CasingAuditCount)
		require.Equal(t, int64(0), d.Estate.CasingEstimatedCount)
	})

	t.Run("exceptions", func(t *testing.T) {
		require.Equal(t, "SUBMITTED_AT", d.Exceptions.JudgedAt)
		require.Equal(t, int64(19), d.Exceptions.Open)
		require.Equal(t, int64(11), d.Exceptions.Urgent)
		require.Equal(t, int64(19), d.Exceptions.Total)
		require.Equal(t, int64(11), d.Exceptions.BySeverity["CRITICAL"])
		byRule := map[string]int64{}
		for _, r := range d.Exceptions.ByRule {
			byRule[r.RuleCode] = r.Open
		}
		require.Equal(t, int64(9), byRule["FR-EXC-020"])
		require.Equal(t, int64(6), byRule["FR-EXC-035"])
		var rules int64
		require.NoError(t, admin.QueryRow(ctx, `SELECT count(*) FROM app.exception_rule WHERE tenant_id = $1 AND enabled`, bacTenant).Scan(&rules))
		require.Equal(t, rules, d.Exceptions.RulesConfigured)
	})

	t.Run("tyres below the threshold", func(t *testing.T) {
		require.Equal(t, "TODAY", d.BelowThreshold.JudgedAt)
		require.Equal(t, int64(9), d.BelowThreshold.Running)
		require.Equal(t, int64(1), d.BelowThreshold.Spare)
	})

	t.Run("units", func(t *testing.T) {
		require.Equal(t, "TENANT_TODAY", d.Units.JudgedAt)
		require.Equal(t, int64(3), d.Units.Total)
		require.Equal(t, int64(0), d.Units.Scheduled)
		require.Equal(t, int64(3), d.Units.Unscheduled)
	})

	t.Run("work that is waiting", func(t *testing.T) {
		require.Equal(t, int64(0), d.OverdueTasks)
		require.Equal(t, int64(0), d.PendingCompositionReports)
	})

	t.Run("inflation compliance", func(t *testing.T) {
		require.Equal(t, &thirtyDays, d.InflationCompliance.WindowDays)
		require.Nil(t, d.InflationCompliance.Unavailable)
		require.Len(t, d.InflationCompliance.Bands, 5)
	})

	t.Run("tread bands", func(t *testing.T) {
		require.Len(t, d.TreadDistribution, 5)
	})

	t.Run("the removal forecast", func(t *testing.T) {
		require.Equal(t, &thirtyDays, d.RemovalForecast.HorizonDays)
		require.Nil(t, d.RemovalForecast.Unavailable)
		require.NotNil(t, d.RemovalForecast.DueCount)
	})

	t.Run("irregular wear", func(t *testing.T) {
		require.NotNil(t, d.IrregularWear.SpreadWarnMm)
		require.Equal(t, 4.0, *d.IrregularWear.SpreadWarnMm)
		var irrRunning, irrSpare int64
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT count(*) FILTER (WHERE NOT is_spare), count(*) FILTER (WHERE is_spare)
			   FROM app.v_irregular_wear_ranking WHERE tenant_id = $1 AND width_spread_mm >= 4`, bacTenant).Scan(&irrRunning, &irrSpare))
		require.Equal(t, irrRunning, d.IrregularWear.Running)
		require.Equal(t, irrSpare, d.IrregularWear.Spare)
	})

	t.Run("a period changes inflation compliance and no other tile", func(t *testing.T) {
		period := readDashboard(t, h, "/api/dashboard?from=2026-07-01&to=2026-08-01", bacTenant, seedID("controller1").String())
		require.Nil(t, period.InflationCompliance.WindowDays)
		require.Len(t, period.InflationCompliance.Bands, 5)

		period.InflationCompliance, period.AsAt = d.InflationCompliance, d.AsAt
		require.Equal(t, d, period)
	})
}

func TestDashboardSaysWhenEachPanelWasJudged(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "dashboard-judged")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)

	d := readDashboard(t, h, "/api/dashboard", f.Tenant.String(), controller.String())
	require.Equal(t, "TODAY", d.Estate.JudgedAt)
	require.Equal(t, "TODAY", d.TreadJudgedAt)
	require.Equal(t, "PERIOD", d.InflationCompliance.JudgedAt)
	require.Equal(t, "LATEST_READING", d.IrregularWear.JudgedAt)
	require.Equal(t, "FR-EXC-035", d.IrregularWear.RuleCode)
}

func TestDashboardDepotActorsSeeTheirDepotsAndNoMoneyWithoutViewValuation(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "dashboard-scope")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	technician := plantUser(t, ctx, admin, f.Tenant, auth.RoleTechnician)
	joinDepot(t, ctx, admin, f.Tenant, technician, f.DepotA)
	manager := plantUser(t, ctx, admin, f.Tenant, auth.RoleDepotManager)
	joinDepot(t, ctx, admin, f.Tenant, manager, f.DepotA)

	whole := readDashboard(t, h, "/api/dashboard", f.Tenant.String(), controller.String())
	require.Equal(t, int64(2), whole.ValueAtRisk.Running.TyreCount)
	require.Equal(t, ptr("300.00"), whole.ValueAtRisk.Running.CasingValueAtRisk)
	require.Equal(t, int64(2), whole.Exceptions.Open)
	require.Equal(t, int64(2), whole.Units.Total)
	require.Equal(t, int64(2), whole.TreadDistribution[0].TyreCount)
	require.Nil(t, whole.InflationCompliance.Unavailable)

	tech := readDashboard(t, h, "/api/dashboard", f.Tenant.String(), technician.String())
	require.False(t, tech.MoneyVisible)
	require.Equal(t, "DEPOTS", tech.Scope["level"])
	require.Equal(t, int64(1), tech.ValueAtRisk.Running.TyreCount)
	require.Nil(t, tech.ValueAtRisk.Running.CasingValueAtRisk)
	require.Nil(t, tech.Estate.TotalValue)
	require.Equal(t, int64(1), tech.Estate.TyreCount)
	require.Equal(t, int64(1), tech.Exceptions.Open)
	require.Equal(t, int64(1), tech.BelowThreshold.Running)
	require.Equal(t, int64(1), tech.Units.Total)
	require.Equal(t, int64(1), tech.TreadDistribution[0].TyreCount)
	require.Equal(t, "TENANT_ONLY", *tech.InflationCompliance.Unavailable)

	mgr := readDashboard(t, h, "/api/dashboard", f.Tenant.String(), manager.String())
	require.True(t, mgr.MoneyVisible)
	require.Equal(t, ptr("100.00"), mgr.ValueAtRisk.Running.CasingValueAtRisk)
	require.Equal(t, ptr("100.00"), mgr.Estate.CasingValue)

	one := readDashboard(t, h, "/api/dashboard?depot="+f.DepotB.String(), f.Tenant.String(), controller.String())
	require.Equal(t, "DEPOT", one.Scope["level"])
	require.Equal(t, ptr("200.00"), one.ValueAtRisk.Running.CasingValueAtRisk)
	require.Equal(t, int64(1), one.Exceptions.Open)
	require.Equal(t, "TENANT_ONLY", *one.InflationCompliance.Unavailable)
	require.Empty(t, one.InflationCompliance.Bands)
}

func TestDashboardTechnicianNamingAnotherDepotReadsNothing(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "dashboard-other-depot")
	technician := plantUser(t, ctx, admin, f.Tenant, auth.RoleTechnician)
	joinDepot(t, ctx, admin, f.Tenant, technician, f.DepotA)
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	depotB := "/api/dashboard?depot=" + f.DepotB.String()

	c := readDashboard(t, h, depotB, f.Tenant.String(), controller.String())
	require.Equal(t, int64(1), c.ValueAtRisk.Running.TyreCount, "the control: depot B has a tyre at risk")
	require.Equal(t, int64(1), c.Exceptions.Open)
	require.Equal(t, int64(1), c.BelowThreshold.Running)
	require.Equal(t, int64(1), c.Units.Total)
	require.Equal(t, int64(1), c.Estate.TyreCount)

	d := readDashboard(t, h, depotB, f.Tenant.String(), technician.String())
	require.Equal(t, int64(0), d.Units.Total, "a technician of depot A read depot B's units")
	require.Equal(t, int64(0), d.BelowThreshold.Running)
	require.Equal(t, int64(0), d.Exceptions.Open)
	require.Equal(t, int64(0), d.ValueAtRisk.Running.TyreCount)
	require.Equal(t, int64(0), d.Estate.TyreCount)
	for _, b := range d.TreadDistribution {
		require.Equal(t, int64(0), b.TyreCount, "band %d", b.BandOrdinal)
	}

	own := readDashboard(t, h, "/api/dashboard", f.Tenant.String(), technician.String())
	require.Equal(t, int64(1), own.Units.Total, "the control: the technician reads their own depot")
}

func TestTheEstateOfADepotWithNoTyreIsATotalOfZero(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "dashboard-empty-depot")
	empty, _ := plantDepotOfType(t, ctx, admin, f.Tenant, "DEPOT")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	d := readDashboard(t, h, "/api/dashboard?depot="+empty.String(), f.Tenant.String(), controller.String())
	require.Equal(t, "ALL", d.Estate.LocationClass)
	require.Equal(t, int64(0), d.Estate.TyreCount)
}

func TestDashboardCountsReportedDifferences(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "dashboard-differences")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	driver := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)

	motive, _, configID := plantMotive(t, ctx, admin, f.Tenant)
	trailer, _ := plantTrailer(t, ctx, admin, f.Tenant, configID)
	plantReport(t, ctx, admin, plantedReport{
		tenant: f.Tenant, motive: motive, driver: driver, trailers: []uuid.UUID{trailer}, observed: []uuid.UUID{motive},
	})
	warning := plantTyreReport(t, ctx, admin, f, driver)

	tn, ctl := f.Tenant.String(), controller.String()
	require.Equal(t, int64(2), readDashboard(t, h, "/api/dashboard", tn, ctl).PendingCompositionReports)
	require.Equal(t, int64(1),
		readDashboard(t, h, "/api/dashboard?depot="+f.DepotA.String(), tn, ctl).PendingCompositionReports)

	rec := post(t, h, "/api/tyre-differences/"+warning.String()+"/dismiss", tn, ctl, `{"note":"checked"}`)
	require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())
	require.Equal(t, int64(1), readDashboard(t, h, "/api/dashboard", tn, ctl).PendingCompositionReports)
}

func plantTilesFixture(t *testing.T, ctx context.Context, admin *pgx.Conn, label string) depotFixture {
	t.Helper()
	f := plantDepotFixture(t, ctx, admin, label)
	driver := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	var spare, running uuid.UUID
	for _, p := range []struct {
		id  *uuid.UUID
		sql string
	}{
		{&running, `INSERT INTO app.position (tenant_id, configuration_id, code, sequence, axle_number, axle_class, side, slot, is_spare)
		            SELECT tenant_id, configuration_id, '2', 2, 1, 'STEER'::app.axle_class, 'RIGHT'::app.side, 'SINGLE'::app.fitment_slot, false
		              FROM app.vehicle WHERE id = $1 RETURNING id`},
		{&spare, `INSERT INTO app.position (tenant_id, configuration_id, code, sequence, axle_class, is_spare)
		          SELECT tenant_id, configuration_id, 'SP1', 3, 'SPARE'::app.axle_class, true
		            FROM app.vehicle WHERE id = $1 RETURNING id`},
	} {
		require.NoError(t, admin.QueryRow(ctx, p.sql, f.VehicleA).Scan(p.id))
	}
	_, err := admin.Exec(ctx,
		`INSERT INTO app.configuration (tenant_id, key, value, effective_from)
		 VALUES ($1, 'forecast_band_slack', '[{"min_readings": 2, "slack_pct": 50}]'::jsonb, '-infinity')`, f.Tenant)
	require.NoError(t, err)
	daysAgo := func(n int) time.Time { return time.Now().AddDate(0, 0, -n) }
	for _, unit := range []struct{ vehicle, depot uuid.UUID }{{f.VehicleA, f.DepotA}, {f.VehicleB, f.DepotB}} {
		wearing := plantTyre(t, ctx, admin, f.Tenant, "TILE-W-"+uuid.NewString()[:8], nil)
		worn := plantTyre(t, ctx, admin, f.Tenant, "TILE-S-"+uuid.NewString()[:8], nil)
		_, err := admin.Exec(ctx,
			`INSERT INTO app.fitment (tenant_id, tyre_id, vehicle_id, position_id, fitted_at, fitted_odometer)
			 VALUES ($1, $2, $3, $4, now() - interval '90 days', 0), ($1, $5, $3, $6, now() - interval '90 days', 0)`,
			f.Tenant, wearing, unit.vehicle, running, worn, spare)
		require.NoError(t, err)
		_, err = admin.Exec(ctx, `UPDATE app.tyre SET state = 'FITTED' WHERE id IN ($1, $2)`, wearing, worn)
		require.NoError(t, err)
		plantSheetAt(t, ctx, admin, f.Tenant, unit.vehicle, driver, daysAgo(40), 45000,
			plantedReading{running, wearing, [3]string{"9.0", "13.5", "13.5"}},
			plantedReading{spare, worn, [3]string{"4.0", "9.0", "9.0"}})
		plantSheetAt(t, ctx, admin, f.Tenant, unit.vehicle, driver, daysAgo(10), 55000,
			plantedReading{running, wearing, [3]string{"5.0", "9.5", "9.5"}},
			plantedReading{spare, worn, [3]string{"3.0", "8.0", "8.0"}})
		plantOpenTask(t, ctx, admin, f.Tenant, unit.vehicle, "2020-01-01T00:00:00Z")

		motive, _, configID := plantMotive(t, ctx, admin, f.Tenant, unit.depot)
		trailer, _ := plantTrailer(t, ctx, admin, f.Tenant, configID, unit.depot)
		plantReport(t, ctx, admin, plantedReport{
			tenant: f.Tenant, motive: motive, driver: driver, trailers: []uuid.UUID{trailer}, observed: []uuid.UUID{motive},
		})
	}
	plantTyreReport(t, ctx, admin, f, driver)
	evaluateFor(t, ctx, admin, f.Tenant)
	return f
}

type listedTyre struct {
	IsSpare bool `json:"isSpare"`
}

func TestDashboardTilesCountWhatTheirListsShow(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantTilesFixture(t, ctx, admin, "dashboard-lists")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	manager := plantUser(t, ctx, admin, f.Tenant, auth.RoleDepotManager)
	joinDepot(t, ctx, admin, f.Tenant, manager, f.DepotA)

	read := func(t *testing.T, path string, out any) {
		t.Helper()
		rec := get(t, h, path, f.Tenant.String(), manager.String())
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), out))
	}
	tyres := func(t *testing.T, path string, spare bool) int64 {
		t.Helper()
		var body struct {
			Tyres []listedTyre `json:"tyres"`
		}
		read(t, path, &body)
		var n int64
		for _, tyre := range body.Tyres {
			if tyre.IsSpare == spare {
				n++
			}
		}
		return n
	}
	exceptions := func(t *testing.T, path string, counts func(open, urgent bool) bool) int64 {
		t.Helper()
		var body struct {
			Exceptions []struct {
				Open   bool `json:"open"`
				Urgent bool `json:"urgent"`
			} `json:"exceptions"`
		}
		read(t, path, &body)
		var n int64
		for _, e := range body.Exceptions {
			if counts(e.Open, e.Urgent) {
				n++
			}
		}
		return n
	}
	units := func(t *testing.T) []struct {
		ID string `json:"id"`
	} {
		t.Helper()
		var rows []struct {
			ID string `json:"id"`
		}
		read(t, "/api/vehicles", &rows)
		return rows
	}
	bands := func(rows []bandRow) int64 {
		var n int64
		for _, b := range rows {
			n += b.TyreCount
		}
		return n
	}

	whole := readDashboard(t, h, "/api/dashboard", f.Tenant.String(), controller.String())
	own := readDashboard(t, h, "/api/dashboard", f.Tenant.String(), manager.String())
	for _, tc := range []struct {
		name string
		tile func(t *testing.T, d dashboard) int64
		list func(t *testing.T) int64
	}{
		{"open exceptions", func(_ *testing.T, d dashboard) int64 { return d.Exceptions.Open }, func(t *testing.T) int64 {
			return exceptions(t, "/api/exceptions", func(open, _ bool) bool { return open })
		}},
		{"urgent exceptions", func(_ *testing.T, d dashboard) int64 { return d.Exceptions.Urgent }, func(t *testing.T) int64 {
			return exceptions(t, "/api/exceptions", func(_, urgent bool) bool { return urgent })
		}},
		{"every exception", func(_ *testing.T, d dashboard) int64 { return d.Exceptions.Total }, func(t *testing.T) int64 {
			return exceptions(t, "/api/exceptions?state=all", func(_, _ bool) bool { return true })
		}},
		{"running tyres below the threshold", func(_ *testing.T, d dashboard) int64 { return d.BelowThreshold.Running }, func(t *testing.T) int64 {
			return tyres(t, "/api/valuation/at-risk", false)
		}},
		{"spares below the threshold", func(_ *testing.T, d dashboard) int64 { return d.BelowThreshold.Spare }, func(t *testing.T) int64 {
			return tyres(t, "/api/valuation/at-risk", true)
		}},
		{"running tyres of value at risk", func(_ *testing.T, d dashboard) int64 { return d.ValueAtRisk.Running.TyreCount }, func(t *testing.T) int64 {
			return tyres(t, "/api/valuation/at-risk", false)
		}},
		{"spares of value at risk", func(_ *testing.T, d dashboard) int64 { return d.ValueAtRisk.Spare.TyreCount }, func(t *testing.T) int64 {
			return tyres(t, "/api/valuation/at-risk", true)
		}},
		{"units", func(_ *testing.T, d dashboard) int64 { return d.Units.Total }, func(t *testing.T) int64 {
			return int64(len(units(t)))
		}},
		{"overdue inspections", func(_ *testing.T, d dashboard) int64 { return d.OverdueTasks }, func(t *testing.T) int64 {
			var n int64
			for _, unit := range units(t) {
				var tasks []struct {
					Overdue bool `json:"overdue"`
				}
				read(t, "/api/vehicles/"+unit.ID+"/inspection-tasks", &tasks)
				for _, task := range tasks {
					if task.Overdue {
						n++
					}
				}
			}
			return n
		}},
		{"reported differences", func(_ *testing.T, d dashboard) int64 { return d.PendingCompositionReports }, func(t *testing.T) int64 {
			var rigs, tyres []json.RawMessage
			read(t, "/api/combinations/observations", &rigs)
			read(t, "/api/tyre-differences", &tyres)
			return int64(len(rigs) + len(tyres))
		}},
		{"tread bands", func(_ *testing.T, d dashboard) int64 { return bands(d.TreadDistribution) }, func(t *testing.T) int64 {
			var body struct {
				Bands []bandRow `json:"bands"`
			}
			read(t, "/api/analytics/tread-distribution", &body)
			return bands(body.Bands)
		}},
		{"removals due", func(t *testing.T, d dashboard) int64 {
			require.NotNil(t, d.RemovalForecast.DueCount)
			return *d.RemovalForecast.DueCount
		}, func(t *testing.T) int64 {
			return tyres(t, "/api/analytics/removal-forecast", false)
		}},
		{"running tyres with irregular wear", func(_ *testing.T, d dashboard) int64 { return d.IrregularWear.Running }, func(t *testing.T) int64 {
			return tyres(t, "/api/analytics/irregular-wear?includeSpares=true", false)
		}},
		{"spares with irregular wear", func(_ *testing.T, d dashboard) int64 { return d.IrregularWear.Spare }, func(t *testing.T) int64 {
			return tyres(t, "/api/analytics/irregular-wear?includeSpares=true", true)
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			require.Equal(t, tc.list(t), tc.tile(t, own))
			require.Positive(t, tc.tile(t, own), "a count of nothing proves nothing")
			require.Less(t, tc.tile(t, own), tc.tile(t, whole), "the other depot's rows are in the whole fleet's count only")
		})
	}
}

func TestDashboardReadsEveryTileAtOneInstant(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "dashboard-instant")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	read := func() dashboard {
		return readDashboard(t, h, "/api/dashboard", f.Tenant.String(), controller.String())
	}

	between, err := admin.Begin(ctx)
	require.NoError(t, err)
	t.Cleanup(func() { _ = between.Rollback(context.Background()) })
	_, err = between.Exec(ctx, `LOCK TABLE app.inspection_task IN ACCESS EXCLUSIVE MODE`)
	require.NoError(t, err)
	_, err = between.Exec(ctx,
		`INSERT INTO app.inspection_task (tenant_id, vehicle_id, due_at, state, created_at)
		 VALUES ($1, $2, now() - interval '1 day', 'OPEN', now() - interval '2 days')`, f.Tenant, f.VehicleA)
	require.NoError(t, err)

	done := make(chan *httptest.ResponseRecorder, 1)
	go func() { done <- get(t, h, "/api/dashboard", f.Tenant.String(), controller.String()) }()
	awaitWaiterOn(t, ctx, admin, between)
	require.NoError(t, between.Commit(ctx))

	rec := <-done
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var d dashboard
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &d))
	require.Equal(t, int64(2), d.Units.Total)
	require.Equal(t, int64(0), d.OverdueTasks, "a tile showed a write that landed after the first tile was read")
	require.Equal(t, int64(1), read().OverdueTasks, "the control: the next dashboard shows the write")
}
