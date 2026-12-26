package httpapi_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"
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
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	require.Equal(t, http.StatusForbidden, get(t, h, "/api/dashboard", tenantID.String(), driver.String()).Code)
	require.Equal(t, http.StatusUnauthorized, get(t, h, "/api/dashboard", "", "").Code)
	technician := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)
	d := readDashboard(t, h, "/api/dashboard", tenantID.String(), technician.String())
	require.False(t, d.MoneyVisible)
	require.Equal(t, int64(0), d.Exceptions.Open)
	require.Nil(t, d.ValueAtRisk.Running.CasingValueAtRisk)
	require.Equal(t, "NO_HORIZON", *d.RemovalForecast.Unavailable)
	require.Nil(t, d.IrregularWear.SpreadWarnMm)
	_, err := time.Parse(time.RFC3339Nano, d.AsAt)
	require.NoError(t, err)
}

func TestDashboardRelaysEveryPinnedFigure(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	requireSeed(t, ctx, admin)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	d := readDashboard(t, h, "/api/dashboard", bacTenant, seedID("controller1").String())

	require.True(t, d.MoneyVisible)
	require.Equal(t, "TENANT", d.Scope["level"])

	require.Equal(t, "TODAY", d.ValueAtRisk.JudgedAt)
	require.Equal(t, ptr("16537.50"), d.ValueAtRisk.Running.CasingValueAtRisk)
	require.Equal(t, int64(9), d.ValueAtRisk.Running.AuditCount)
	require.Equal(t, ptr("1837.50"), d.ValueAtRisk.Spare.CasingValueAtRisk)

	require.Equal(t, "ALL", d.Estate.LocationClass)
	require.Equal(t, int64(27), d.Estate.TyreCount)
	require.Equal(t, ptr("70183.50"), d.Estate.TotalValue)
	require.Equal(t, int64(27), d.Estate.CasingAuditCount)
	require.Equal(t, int64(0), d.Estate.CasingEstimatedCount)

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

	require.Equal(t, "TODAY", d.BelowThreshold.JudgedAt)
	require.Equal(t, int64(9), d.BelowThreshold.Running)
	require.Equal(t, int64(1), d.BelowThreshold.Spare)

	require.Equal(t, "TENANT_TODAY", d.Units.JudgedAt)
	require.Equal(t, int64(3), d.Units.Total)
	require.Equal(t, int64(0), d.Units.Scheduled)
	require.Equal(t, int64(3), d.Units.Unscheduled)

	require.Equal(t, int64(0), d.OverdueTasks)
	require.Equal(t, int64(0), d.PendingCompositionReports)

	require.Equal(t, 30, *d.InflationCompliance.WindowDays)
	require.Nil(t, d.InflationCompliance.Unavailable)
	require.Len(t, d.InflationCompliance.Bands, 5)

	require.Len(t, d.TreadDistribution, 5)

	require.Equal(t, 30, *d.RemovalForecast.HorizonDays)
	require.Nil(t, d.RemovalForecast.Unavailable)
	require.NotNil(t, d.RemovalForecast.DueCount)

	require.Equal(t, 4.0, *d.IrregularWear.SpreadWarnMm)
	var irrRunning, irrSpare int64
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FILTER (WHERE NOT is_spare), count(*) FILTER (WHERE is_spare)
		   FROM app.v_irregular_wear_ranking WHERE tenant_id = $1 AND width_spread_mm >= 4`, bacTenant).Scan(&irrRunning, &irrSpare))
	require.Equal(t, irrRunning, d.IrregularWear.Running)
	require.Equal(t, irrSpare, d.IrregularWear.Spare)

	d = readDashboard(t, h, "/api/dashboard?from=2026-07-01&to=2026-08-01", bacTenant, seedID("controller1").String())
	require.Nil(t, d.InflationCompliance.WindowDays)
	require.Len(t, d.InflationCompliance.Bands, 5)
	require.Equal(t, int64(19), d.Exceptions.Open)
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
	assignDepot(t, ctx, admin, f.Tenant, technician, f.DepotA)
	manager := plantUser(t, ctx, admin, f.Tenant, auth.RoleDepotManager)
	assignDepot(t, ctx, admin, f.Tenant, manager, f.DepotA)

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
	assignDepot(t, ctx, admin, f.Tenant, technician, f.DepotA)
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

func TestDashboardCountsReportedDifferences(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "dashboard-differences")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	driver := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)

	motive, _, configID := plantMotive(t, ctx, admin, f.Tenant)
	trailer, _ := plantTrailer(t, ctx, admin, f.Tenant, configID)
	plantReport(t, ctx, admin, f.Tenant, motive, driver, []uuid.UUID{motive}, trailer)
	warning := plantTyreReport(t, ctx, admin, f, driver)

	tn, ctl := f.Tenant.String(), controller.String()
	require.Equal(t, int64(2), readDashboard(t, h, "/api/dashboard", tn, ctl).PendingCompositionReports)
	require.Equal(t, int64(1),
		readDashboard(t, h, "/api/dashboard?depot="+f.DepotA.String(), tn, ctl).PendingCompositionReports)

	rec := post(t, h, "/api/tyre-differences/"+warning.String()+"/dismiss", tn, ctl, `{"note":"checked"}`)
	require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())
	require.Equal(t, int64(1), readDashboard(t, h, "/api/dashboard", tn, ctl).PendingCompositionReports)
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
	require.Eventually(t, func() bool {
		var waiting bool
		err := between.QueryRow(ctx,
			`SELECT EXISTS (SELECT 1 FROM pg_locks l WHERE NOT l.granted AND pg_backend_pid() = ANY (pg_blocking_pids(l.pid))
			                   AND l.relation = 'app.inspection_task'::regclass)`).Scan(&waiting)
		return err == nil && waiting
	}, 10*time.Second, 20*time.Millisecond, "the dashboard never reached the task tile")
	require.NoError(t, between.Commit(ctx))

	rec := <-done
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var d dashboard
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &d))
	require.Equal(t, int64(2), d.Units.Total)
	require.Equal(t, int64(0), d.OverdueTasks, "a tile showed a write that landed after the first tile was read")
	require.Equal(t, int64(1), read().OverdueTasks, "the control: the next dashboard shows the write")
}
