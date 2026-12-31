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

type atRiskClass struct {
	TyreCount             int64   `json:"tyreCount"`
	ActualCount           int64   `json:"actualCount"`
	EstimatedOrAuditCount int64   `json:"estimatedOrAuditCount"`
	AuditCount            int64   `json:"auditCount"`
	UnvaluedCount         int64   `json:"unvaluedCount"`
	CasingValueAtRisk     *string `json:"casingValueAtRisk"`
}

type atRiskBody struct {
	Scope    map[string]any `json:"scope"`
	JudgedAt string         `json:"judgedAt"`
	Running  atRiskClass    `json:"running"`
	Spare    atRiskClass    `json:"spare"`
	Tyres    []struct {
		DisplayCode string  `json:"displayCode"`
		IsSpare     bool    `json:"isSpare"`
		CasingValue *string `json:"casingValue"`
		CasingBasis string  `json:"casingBasis"`
		TreadSource string  `json:"treadSource"`
	} `json:"tyres"`
}

func TestValueAtRiskIsGatedOnViewValuation(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "at-risk-gate")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	tests := []struct {
		role auth.Role
		want int
	}{
		{auth.RoleDriver, http.StatusForbidden},
		{auth.RoleTechnician, http.StatusForbidden},
		{auth.RoleController, http.StatusOK},
		{auth.RoleDepotManager, http.StatusOK},
		{auth.RoleOrgAdmin, http.StatusOK},
	}
	for _, tt := range tests {
		t.Run(string(tt.role), func(t *testing.T) {
			userID := plantUser(t, ctx, admin, tenantID, tt.role)
			rec := get(t, h, "/api/valuation/at-risk", tenantID.String(), userID.String())
			require.Equal(t, tt.want, rec.Code, rec.Body.String())
		})
	}
}

func TestValueAtRiskRelaysTheFixtureToTheCent(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	requireSeed(t, ctx, admin)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := get(t, h, "/api/valuation/at-risk", bacTenant, seedID("controller1").String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var body atRiskBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Equal(t, "TODAY", body.JudgedAt)
	require.Equal(t, atRiskClass{TyreCount: 9, ActualCount: 0, EstimatedOrAuditCount: 9, AuditCount: 9, UnvaluedCount: 0, CasingValueAtRisk: ptr("16537.50")}, body.Running)
	require.Equal(t, int64(1), body.Spare.TyreCount)
	require.Equal(t, ptr("1837.50"), body.Spare.CasingValueAtRisk)
	require.Len(t, body.Tyres, 10)
	for _, ty := range body.Tyres {
		require.Equal(t, "AUDIT", ty.CasingBasis)
		require.NotNil(t, ty.CasingValue)
	}
	require.Contains(t, rec.Body.String(), `"casingValueAtRisk":"16537.50"`)
}

func TestValueAtRiskCarriesTreadAge(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	requireSeed(t, ctx, admin)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := get(t, h, "/api/valuation/at-risk", bacTenant, seedID("controller1").String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var body struct {
		Tyres []struct {
			DisplayCode  string  `json:"displayCode"`
			ReadAt       *string `json:"readAt"`
			TreadAgeDays *int    `json:"treadAgeDays"`
		} `json:"tyres"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.NotEmpty(t, body.Tyres)
	for _, ty := range body.Tyres {
		require.NotNil(t, ty.ReadAt, "every fixture tyre at risk was read")
		want := tenantDaysSince(t, ctx, admin, uuid.MustParse(bacTenant), *ty.ReadAt)
		require.GreaterOrEqual(t, want, 2, "the premise: %s was read days back", ty.DisplayCode)
		require.NotNil(t, ty.TreadAgeDays, ty.DisplayCode)
		require.Equal(t, want, *ty.TreadAgeDays, ty.DisplayCode)
	}
}

func TestValueAtRiskPutsTheTyreFurthestBelowTheLimitFirst(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "at-risk-order")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	driver := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)

	order := func(t *testing.T) (units []uuid.UUID) {
		t.Helper()
		rec := get(t, h, "/api/valuation/at-risk", f.Tenant.String(), controller.String())
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var body struct {
			Tyres []struct {
				VehicleID uuid.UUID `json:"vehicleId"`
			} `json:"tyres"`
		}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		for _, ty := range body.Tyres {
			units = append(units, ty.VehicleID)
		}
		return units
	}

	require.Equal(t, []uuid.UUID{f.VehicleA, f.VehicleB}, order(t), "both 1 mm below: by fleet number")

	var position uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT position_id FROM app.fitment WHERE vehicle_id = $1`, f.VehicleB).Scan(&position))
	plantSheetAt(t, ctx, admin, f.Tenant, f.VehicleB, driver, time.Now().AddDate(0, 0, -20), 51000,
		plantedReading{position: position, tyre: f.TyreB, treads: [3]string{"2.0", "3.0", "4.0"}})
	require.Equal(t, []uuid.UUID{f.VehicleB, f.VehicleA}, order(t), "2 mm below, then 1 mm")
}

func TestValueAtRiskSumsAcrossTheActorsDepots(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "at-risk-scope")
	other, _ := plantTenant(t, ctx, admin, "at-risk-other")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	manager := plantUser(t, ctx, admin, f.Tenant, auth.RoleDepotManager)
	joinDepot(t, ctx, admin, f.Tenant, manager, f.DepotA)
	both := plantUser(t, ctx, admin, f.Tenant, auth.RoleDepotManager)
	joinDepot(t, ctx, admin, f.Tenant, both, f.DepotA)
	joinDepot(t, ctx, admin, f.Tenant, both, f.DepotB)
	stranger := plantUser(t, ctx, admin, other, auth.RoleController)

	read := func(path, tenant, user string) atRiskBody {
		rec := get(t, h, path, tenant, user)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var body atRiskBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		return body
	}
	t.Run("a controller reads every depot", func(t *testing.T) {
		b := read("/api/valuation/at-risk", f.Tenant.String(), controller.String())
		require.Equal(t, int64(2), b.Running.TyreCount)
		require.Equal(t, ptr("300.00"), b.Running.CasingValueAtRisk)
		require.Len(t, b.Tyres, 2)
	})
	t.Run("a manager of one depot reads that depot", func(t *testing.T) {
		b := read("/api/valuation/at-risk", f.Tenant.String(), manager.String())
		require.Equal(t, int64(1), b.Running.TyreCount)
		require.Equal(t, ptr("100.00"), b.Running.CasingValueAtRisk)
		require.Equal(t, "DEPOTS", b.Scope["level"])
		require.Len(t, b.Tyres, 1)
	})
	t.Run("a manager of two depots reads their sum", func(t *testing.T) {
		b := read("/api/valuation/at-risk", f.Tenant.String(), both.String())
		require.Equal(t, ptr("300.00"), b.Running.CasingValueAtRisk)
		require.EqualValues(t, 2, b.Scope["depotCount"])
	})
	t.Run("a controller names one depot", func(t *testing.T) {
		b := read("/api/valuation/at-risk?depot="+f.DepotB.String(), f.Tenant.String(), controller.String())
		require.Equal(t, ptr("200.00"), b.Running.CasingValueAtRisk)
	})
	t.Run("a manager who names another depot reads nothing", func(t *testing.T) {
		b := read("/api/valuation/at-risk?depot="+f.DepotB.String(), f.Tenant.String(), manager.String())
		require.Equal(t, int64(0), b.Running.TyreCount)
		require.Nil(t, b.Running.CasingValueAtRisk)
	})
	t.Run("another tenant reads nothing", func(t *testing.T) {
		b := read("/api/valuation/at-risk", other.String(), stranger.String())
		require.Equal(t, int64(0), b.Running.TyreCount)
		require.Empty(t, b.Tyres)
	})
}

func ptr(s string) *string { return &s }

type estateRow struct {
	Level                string  `json:"level"`
	KeyName              *string `json:"keyName"`
	LocationClass        string  `json:"locationClass"`
	TyreCount            int64   `json:"tyreCount"`
	ActualCount          int64   `json:"actualCount"`
	EstimatedCount       int64   `json:"estimatedCount"`
	UnvaluedCount        int64   `json:"unvaluedCount"`
	CasingUnvaluedCount  int64   `json:"casingUnvaluedCount"`
	CasingActualCount    int64   `json:"casingActualCount"`
	CasingEstimatedCount int64   `json:"casingEstimatedCount"`
	CasingAuditCount     int64   `json:"casingAuditCount"`
	TreadValue           *string `json:"treadValue"`
	CasingValue          *string `json:"casingValue"`
	TotalValue           *string `json:"totalValue"`
}

type estateBody struct {
	Scope    map[string]any `json:"scope"`
	AsAt     string         `json:"asAt"`
	JudgedAt string         `json:"judgedAt"`
	Rows     []estateRow    `json:"rows"`
}

func TestEstateIsGatedOnViewValuation(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "estate-gate")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	for _, tt := range []struct {
		role auth.Role
		want int
	}{{auth.RoleTechnician, http.StatusForbidden}, {auth.RoleDepotManager, http.StatusOK}, {auth.RoleController, http.StatusOK}} {
		t.Run(string(tt.role), func(t *testing.T) {
			userID := plantUser(t, ctx, admin, tenantID, tt.role)
			rec := get(t, h, "/api/valuation/estate", tenantID.String(), userID.String())
			require.Equal(t, tt.want, rec.Code, rec.Body.String())
		})
	}
}

func TestEstateRefusesALevelOrADateItCannotAnswer(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "estate-refusals")
	user := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	const notADate = "asAt must be a date as YYYY-MM-DD"
	const notALevel = "level must be one of TENANT, VEHICLE, DEPOT, SIZE, BRAND, PATTERN"
	for _, tt := range []struct{ name, query, wantMessage string }{
		{"a level that does not exist", "level=CONTINENT", notALevel},
		{"a level the view has and no route serves", "level=OPERATING_GROUP", notALevel},
		{"a word for a date", "asAt=yesterday", notADate},
		{"the year 0, which Postgres refuses", "asAt=0000-01-01", notADate},
	} {
		t.Run(tt.name, func(t *testing.T) {
			rec := get(t, h, "/api/valuation/estate?"+tt.query, tenantID.String(), user.String())
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			require.Equal(t, refusalBody{Code: "invalid_submission", Message: tt.wantMessage}, decodeRefusal(t, rec.Body.Bytes()))
		})
	}
}

func TestEstateRelaysAppendixEToTheCent(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	requireSeed(t, ctx, admin)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	nomsa := seedID("controller1").String()

	read := func(path string) estateBody {
		rec := get(t, h, path, bacTenant, nomsa)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var body estateBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		return body
	}
	all := func(rows []estateRow, key *string) estateRow {
		for _, r := range rows {
			if r.LocationClass == "ALL" && (key == nil && r.KeyName == nil || key != nil && r.KeyName != nil && *key == *r.KeyName) {
				return r
			}
		}
		t.Fatalf("no ALL row for key %v", key)
		return estateRow{}
	}

	t.Run("the fleet today", func(t *testing.T) {
		body := read("/api/valuation/estate")
		require.Equal(t, "TODAY", body.JudgedAt)
		tenant := all(body.Rows, nil)
		require.Equal(t, "TENANT", tenant.Level)
		require.Equal(t, int64(27), tenant.TyreCount)
		require.Equal(t, ptr("20571.00"), tenant.TreadValue)
		require.Equal(t, ptr("49612.50"), tenant.CasingValue)
		require.Equal(t, ptr("70183.50"), tenant.TotalValue)
		require.Equal(t, [3]int64{0, 0, 27}, [3]int64{tenant.CasingActualCount, tenant.CasingEstimatedCount, tenant.CasingAuditCount})
	})
	t.Run("each vehicle today", func(t *testing.T) {
		body := read("/api/valuation/estate?level=VEHICLE")
		require.Equal(t, ptr("11108.34"), all(body.Rows, ptr("HORSE")).TreadValue)
		require.Equal(t, ptr("8228.40"), all(body.Rows, ptr("LINK12")).TreadValue)
		require.Equal(t, ptr("1234.26"), all(body.Rows, ptr("LINK6")).TreadValue)
	})
	t.Run("the fleet on a day when one tyre has no tread value", func(t *testing.T) {
		body := read("/api/valuation/estate?asAt=2026-07-01")
		require.Equal(t, "2026-07-01", body.AsAt)
		july := all(body.Rows, nil)
		require.Equal(t, int64(1), july.UnvaluedCount)
		require.Equal(t, ptr("25096.63"), july.TreadValue)
	})
	t.Run("the fleet on a day when only casings have a value", func(t *testing.T) {
		body := read("/api/valuation/estate?asAt=2026-06-01")
		june := all(body.Rows, nil)
		require.Equal(t, int64(27), june.UnvaluedCount)
		require.Nil(t, june.TreadValue)
		require.Equal(t, ptr("49612.50"), june.CasingValue)
		require.Equal(t, ptr("49612.50"), june.TotalValue)
	})
}

func TestEstateOfAnEmptyFleetIsOneRowOfNoTyres(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	tenantID, _ := plantTenant(t, ctx, admin, "estate-empty")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	for level, want := range map[string][]estateRow{
		"TENANT":  {{Level: "TENANT", LocationClass: "ALL"}},
		"VEHICLE": {},
	} {
		rec := get(t, h, "/api/valuation/estate?level="+level, tenantID.String(), controller.String())
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var body estateBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		require.Equal(t, want, body.Rows, level)
	}
}

func TestEstateIsDepotScopedByDepotId(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "estate-scope")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	manager := plantUser(t, ctx, admin, f.Tenant, auth.RoleDepotManager)
	joinDepot(t, ctx, admin, f.Tenant, manager, f.DepotA)

	read := func(path, user string) estateBody {
		rec := get(t, h, path, f.Tenant.String(), user)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var body estateBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		return body
	}
	tenantAll := read("/api/valuation/estate", controller.String()).Rows
	require.Equal(t, int64(2), tenantAll[0].TyreCount)
	require.Equal(t, ptr("300.00"), tenantAll[0].CasingValue)

	mine := read("/api/valuation/estate", manager.String()).Rows
	require.Equal(t, int64(1), mine[0].TyreCount)
	require.Equal(t, ptr("100.00"), mine[0].CasingValue)

	sizes := read("/api/valuation/estate?level=SIZE", manager.String()).Rows
	require.Equal(t, int64(1), sizes[0].TyreCount)

	named := read("/api/valuation/estate?depot="+f.DepotB.String(), controller.String()).Rows
	require.Equal(t, ptr("200.00"), named[0].CasingValue)

	outside := read("/api/valuation/estate?depot="+f.DepotB.String(), manager.String()).Rows
	require.Len(t, outside, 1)
	require.Equal(t, "ALL", outside[0].LocationClass)
	require.Equal(t, int64(0), outside[0].TyreCount)
	require.Nil(t, outside[0].CasingValue)
	require.Nil(t, outside[0].TreadValue)
	require.Nil(t, outside[0].TotalValue)
}
