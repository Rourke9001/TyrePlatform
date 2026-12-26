package httpapi_test

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/httpapi"
)

var analyticsRoutes = []string{
	"/api/analytics/tread-distribution",
	"/api/analytics/irregular-wear",
	"/api/analytics/inflation-compliance",
	"/api/analytics/wear-rate",
	"/api/analytics/removal-forecast",
	"/api/spares",
}

func TestAnalyticsRoutesAreGatedOnViewFleet(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "analytics-gate")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	technician := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)
	for _, route := range analyticsRoutes {
		t.Run(route, func(t *testing.T) {
			require.Equal(t, http.StatusForbidden, get(t, h, route, tenantID.String(), driver.String()).Code)
			require.Equal(t, http.StatusUnauthorized, get(t, h, route, "", "").Code)
			rec := get(t, h, route, tenantID.String(), technician.String())
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		})
	}
}

func TestAnalyticsListsAreEmptyForATenantWithNoTyres(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	requireSeed(t, ctx, admin)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	other, _ := plantTenant(t, ctx, admin, "analytics-other")
	stranger := plantUser(t, ctx, admin, other, auth.RoleController)
	lists := map[string]string{
		"/api/analytics/tread-distribution":   "bands",
		"/api/analytics/irregular-wear":       "tyres",
		"/api/analytics/inflation-compliance": "bands",
		"/api/analytics/wear-rate":            "tyres",
		"/api/analytics/removal-forecast":     "tyres",
		"/api/spares":                         "spares",
	}
	for _, route := range analyticsRoutes {
		t.Run(route, func(t *testing.T) {
			rec := get(t, h, route, other.String(), stranger.String())
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			var body map[string]json.RawMessage
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
			require.JSONEq(t, `[]`, string(body[lists[route]]))
		})
	}
}

type bandRow struct {
	KeyName          *string  `json:"keyName"`
	BandOrdinal      int      `json:"bandOrdinal"`
	LowerMm          float64  `json:"lowerMm"`
	UpperExclusiveMm *float64 `json:"upperExclusiveMm"`
	TyreCount        int64    `json:"tyreCount"`
	PctOfGroup       float64  `json:"pctOfGroup"`
}

func TestTreadDistributionRelaysTheView(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	requireSeed(t, ctx, admin)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	var body struct {
		Bands []bandRow `json:"bands"`
	}
	rec := get(t, h, "/api/analytics/tread-distribution", bacTenant, seedID("controller1").String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Len(t, body.Bands, 5)
	require.NotContains(t, rec.Body.String(), "bandLabel")

	rows, err := admin.Query(ctx, `
		SELECT band_ordinal, lower_mm::float8, upper_exclusive_mm::float8, tyre_count, pct_of_group::float8
		  FROM app.v_tread_distribution
		 WHERE tenant_id = $1 AND level = 'TENANT' AND position_class = 'ALL'
		 ORDER BY band_ordinal`, bacTenant)
	require.NoError(t, err)
	defer rows.Close()
	var want []bandRow
	for rows.Next() {
		var r bandRow
		require.NoError(t, rows.Scan(&r.BandOrdinal, &r.LowerMm, &r.UpperExclusiveMm, &r.TyreCount, &r.PctOfGroup))
		want = append(want, r)
	}
	require.NoError(t, rows.Err())
	require.Equal(t, want, body.Bands)
}

func TestTreadDistributionIsForTheReadersDepots(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	f := plantDepotFixture(t, ctx, admin, "bands-scope")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	technician := plantUser(t, ctx, admin, f.Tenant, auth.RoleTechnician)
	joinDepot(t, ctx, admin, f.Tenant, technician, f.DepotA)
	bands := func(t *testing.T, query string, user uuid.UUID) []bandRow {
		t.Helper()
		rec := get(t, h, "/api/analytics/tread-distribution"+query, f.Tenant.String(), user.String())
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var body struct {
			Bands []bandRow `json:"bands"`
		}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		return body.Bands
	}

	t.Run("a controller reads both depots as one", func(t *testing.T) {
		both := bands(t, "", controller)
		require.Len(t, both, 5)
		require.Equal(t, int64(2), both[0].TyreCount)
		require.Equal(t, 100.0, both[0].PctOfGroup)
	})
	t.Run("a technician reads their own depot", func(t *testing.T) {
		own := bands(t, "", technician)
		require.Len(t, own, 5)
		require.Equal(t, int64(1), own[0].TyreCount)
		require.Equal(t, 100.0, own[0].PctOfGroup)
	})
	t.Run("a controller who asks for one depot reads that depot", func(t *testing.T) {
		one := bands(t, "?depot="+f.DepotA.String(), controller)
		require.Len(t, one, 5)
		require.Equal(t, int64(1), one[0].TyreCount)
		require.Equal(t, 100.0, one[0].PctOfGroup)
	})
	t.Run("each depot has its own bands", func(t *testing.T) {
		require.Len(t, bands(t, "?level=DEPOT", controller), 10)
	})
}

func TestTreadDistributionDividesByThePopulationNotTheBands(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	f := plantDepotFixture(t, ctx, admin, "bands-gap")
	_, err := admin.Exec(ctx,
		`INSERT INTO app.configuration (tenant_id, key, value, effective_from)
		 VALUES ($1, 'tread_bands', '[[4,7],[7,null]]'::jsonb, now())`, f.Tenant)
	require.NoError(t, err)
	plantBandedTyre(t, ctx, admin, f)
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	technician := plantUser(t, ctx, admin, f.Tenant, auth.RoleTechnician)
	joinDepot(t, ctx, admin, f.Tenant, technician, f.DepotA)

	var body struct {
		Bands []bandRow `json:"bands"`
	}
	rec := get(t, h, "/api/analytics/tread-distribution", f.Tenant.String(), controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Equal(t, int64(1), body.Bands[0].TyreCount)
	require.Equal(t, 33.33, body.Bands[0].PctOfGroup)

	rows, err := admin.Query(ctx, `
		SELECT pct_of_group::float8
		  FROM app.v_tread_distribution
		 WHERE tenant_id = $1 AND level = 'TENANT' AND position_class = 'ALL'
		 ORDER BY band_ordinal`, f.Tenant)
	require.NoError(t, err)
	defer rows.Close()
	var want []float64
	for rows.Next() {
		var pct float64
		require.NoError(t, rows.Scan(&pct))
		want = append(want, pct)
	}
	require.NoError(t, rows.Err())
	require.Len(t, body.Bands, len(want))
	for i, band := range body.Bands {
		require.Equal(t, want[i], band.PctOfGroup, "band %d", i)
	}

	rec = get(t, h, "/api/analytics/tread-distribution", f.Tenant.String(), technician.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Equal(t, int64(1), body.Bands[0].TyreCount)
	require.Equal(t, 50.0, body.Bands[0].PctOfGroup)
}

func plantBandedTyre(t *testing.T, ctx context.Context, admin *pgx.Conn, f depotFixture) {
	t.Helper()
	suffix := uuid.NewString()[:8]
	var configID, posID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT v.configuration_id, p.id
		   FROM app.vehicle v JOIN app.position p ON p.configuration_id = v.configuration_id
		  WHERE v.id = $1`, f.VehicleA).Scan(&configID, &posID))

	var vehicleID, tyreID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, unit_kind, home_depot_id)
		 VALUES ($1, $2, $3, 'HORSE'::app.unit_kind, $4) RETURNING id`,
		f.Tenant, "GAP-"+suffix, configID, f.DepotA).Scan(&vehicleID))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.tyre (tenant_id, display_code, purchase_price, cost_source, new_tread_mm, rand_per_mm, casing_value, state)
		 VALUES ($1, $2, 1000.00, 'INVOICE'::app.cost_source, 14.0, 100.0000, 100.00, 'FITTED') RETURNING id`,
		f.Tenant, "GAP-TYRE-"+suffix).Scan(&tyreID))
	_, err := admin.Exec(ctx,
		`INSERT INTO app.fitment (tenant_id, tyre_id, vehicle_id, position_id, fitted_at, fitted_odometer)
		 VALUES ($1, $2, $3, $4, now() - interval '90 days', 0)`,
		f.Tenant, tyreID, vehicleID, posID)
	require.NoError(t, err)

	driver := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	tx, err := admin.Begin(ctx)
	require.NoError(t, err)
	var inspID, readingID uuid.UUID
	require.NoError(t, tx.QueryRow(ctx,
		`INSERT INTO app.inspection (tenant_id, vehicle_id, user_id, client_uuid, started_at, submitted_at, odometer)
		 VALUES ($1, $2, $3, $4, now() - interval '30 days', now() - interval '30 days', 50000) RETURNING id`,
		f.Tenant, vehicleID, driver, uuid.New()).Scan(&inspID))
	require.NoError(t, tx.QueryRow(ctx,
		`INSERT INTO app.reading (tenant_id, inspection_id, vehicle_id, position_id, tyre_id, pressure_kpa)
		 VALUES ($1, $2, $3, $4, $5, 800) RETURNING id`,
		f.Tenant, inspID, vehicleID, posID, tyreID).Scan(&readingID))
	_, err = tx.Exec(ctx,
		`INSERT INTO app.reading_measurement (tenant_id, reading_id, ordinal, position, tread_mm, orientation_known)
		 VALUES ($1, $2, 1, 'OUTER'::app.tread_position, 5.0, true),
		        ($1, $2, 2, 'CENTRE'::app.tread_position, 5.1, true),
		        ($1, $2, 3, 'INNER'::app.tread_position, 5.2, true)`,
		f.Tenant, readingID)
	require.NoError(t, err)
	require.NoError(t, tx.Commit(ctx))
}

func TestIrregularWearAppliesTheConfiguredSpread(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	requireSeed(t, ctx, admin)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	var body struct {
		SpreadWarnMm *float64 `json:"spreadWarnMm"`
		RankScope    string   `json:"rankScope"`
		Tyres        []struct {
			IsSpare       bool      `json:"isSpare"`
			WidthSpreadMm float64   `json:"widthSpreadMm"`
			Measurements  []float64 `json:"measurements"`
			Rank          int       `json:"rank"`
		} `json:"tyres"`
	}
	rec := get(t, h, "/api/analytics/irregular-wear", bacTenant, seedID("controller1").String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Equal(t, 4.0, *body.SpreadWarnMm)
	require.Equal(t, "TENANT", body.RankScope)
	var running int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.v_irregular_wear_ranking WHERE tenant_id = $1 AND NOT is_spare AND width_spread_mm >= 4`, bacTenant).Scan(&running))
	require.Positive(t, running)
	require.Len(t, body.Tyres, running)
	for _, ty := range body.Tyres {
		require.False(t, ty.IsSpare)
		require.GreaterOrEqual(t, ty.WidthSpreadMm, 4.0)
		require.Len(t, ty.Measurements, 3)
	}
	rec = get(t, h, "/api/analytics/irregular-wear?includeSpares=true", bacTenant, seedID("controller1").String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	var all int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.v_irregular_wear_ranking WHERE tenant_id = $1 AND width_spread_mm >= 4`, bacTenant).Scan(&all))
	require.Greater(t, all, running)
	require.Len(t, body.Tyres, all)
}

func TestWearRateRelaysEveryFittedTyre(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	requireSeed(t, ctx, admin)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	var body struct {
		Tyres []struct {
			DisplayCode         string   `json:"displayCode"`
			WearRateStatus      string   `json:"wearRateStatus"`
			WearRateMmPer1000Km *float64 `json:"wearRateMmPer1000Km"`
			DistanceKm          *int64   `json:"distanceKm"`
		} `json:"tyres"`
	}
	rec := get(t, h, "/api/analytics/wear-rate", bacTenant, seedID("controller1").String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	var n int
	require.NoError(t, admin.QueryRow(ctx, `SELECT count(*) FROM app.v_tyre_wear_rate WHERE tenant_id = $1`, bacTenant).Scan(&n))
	require.Len(t, body.Tyres, n)
	measured := 0
	for _, ty := range body.Tyres {
		if ty.WearRateStatus == "MEASURED" {
			measured++
			require.NotNil(t, ty.WearRateMmPer1000Km)
			require.NotNil(t, ty.DistanceKm)
		}
	}
	require.Positive(t, measured)
}

func TestRemovalForecastPinsTheHorizonAtADate(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	requireSeed(t, ctx, admin)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	type forecast struct {
		HorizonDays *int    `json:"horizonDays"`
		From        string  `json:"from"`
		Unavailable *string `json:"unavailable"`
		Tyres       []struct {
			ForecastStatus      string  `json:"forecastStatus"`
			EarliestRemovalDate *string `json:"earliestRemovalDate"`
			IsSpare             bool    `json:"isSpare"`
		} `json:"tyres"`
	}
	read := func(t *testing.T, query, tenant, user string) forecast {
		t.Helper()
		rec := get(t, h, "/api/analytics/removal-forecast"+query, tenant, user)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var body forecast
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		return body
	}
	nomsa := seedID("controller1").String()

	t.Run("the tenant's own horizon", func(t *testing.T) {
		body := read(t, "?from=2026-08-01", bacTenant, nomsa)
		require.NotNil(t, body.HorizonDays)
		require.Equal(t, 30, *body.HorizonDays)
		require.Equal(t, "2026-08-01", body.From)
		require.Nil(t, body.Unavailable)
		require.Len(t, body.Tyres, 6)
		for _, ty := range body.Tyres {
			require.Equal(t, "FORECAST", ty.ForecastStatus)
			require.False(t, ty.IsSpare)
			require.NotNil(t, ty.EarliestRemovalDate)
			require.LessOrEqual(t, *ty.EarliestRemovalDate, "2026-08-31")
		}
	})
	t.Run("a shorter horizon", func(t *testing.T) {
		require.Len(t, read(t, "?from=2026-08-01&horizonDays=7", bacTenant, nomsa).Tyres, 2)
	})
	t.Run("the largest horizon", func(t *testing.T) {
		body := read(t, "?from=2026-08-01&horizonDays=2147483647", bacTenant, nomsa)
		require.NotNil(t, body.HorizonDays)
		require.Equal(t, 2147483647, *body.HorizonDays)
		require.GreaterOrEqual(t, len(body.Tyres), 6)
	})
	for _, n := range []string{"2147483648", "3000000000"} {
		t.Run("a horizon of "+n+" is refused", func(t *testing.T) {
			rec := get(t, h, "/api/analytics/removal-forecast?from=2026-08-01&horizonDays="+n, bacTenant, nomsa)
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			require.Equal(t, refusalBody{Code: "invalid_submission",
				Message: "horizonDays must be a whole number of at most 2147483647"}, decodeRefusal(t, rec.Body.Bytes()))
		})
	}
	t.Run("a tenant that set no horizon has no forecast", func(t *testing.T) {
		bare, _ := plantTenant(t, ctx, admin, "forecast-bare")
		user := plantUser(t, ctx, admin, bare, auth.RoleController)
		body := read(t, "", bare.String(), user.String())
		require.Nil(t, body.HorizonDays)
		require.Equal(t, ptr("NO_HORIZON"), body.Unavailable)
		require.Empty(t, body.Tyres)
	})
}

func TestRemovalForecastStartsOnTheTenantsDay(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	differs := 0
	for _, zone := range []string{zoneUTCPlus14, zoneUTCMinus11} {
		tenantID, _ := plantTenantInZone(t, ctx, admin, "forecast-day", zone)
		user := plantUser(t, ctx, admin, tenantID, auth.RoleController)
		today, _ := tenantDay(t, ctx, admin, tenantID, 0)
		if today != time.Now().UTC().Format(time.DateOnly) {
			differs++
		}
		rec := get(t, h, "/api/analytics/removal-forecast", tenantID.String(), user.String())
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var body struct {
			From string `json:"from"`
		}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		require.Equal(t, today, body.From, zone)
	}
	require.Positive(t, differs, "at any hour one of the two fleets is on another day than UTC")
}

func TestInflationComplianceWindowAndScope(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	requireSeed(t, ctx, admin)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	var body struct {
		From        *string `json:"from"`
		To          *string `json:"to"`
		WindowDays  *int    `json:"windowDays"`
		Unavailable *string `json:"unavailable"`
		Bands       []struct {
			BandOrdinal  int    `json:"bandOrdinal"`
			BandKey      string `json:"bandKey"`
			ReadingCount int64  `json:"readingCount"`
		} `json:"bands"`
	}
	nomsa := seedID("controller1").String()

	rec := get(t, h, "/api/analytics/inflation-compliance?from=2026-07-01&to=2026-08-01", bacTenant, nomsa)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Len(t, body.Bands, 5)
	var wantTotal int64
	for _, b := range body.Bands {
		wantTotal += b.ReadingCount
	}
	var readings int64
	tx, err := admin.Begin(ctx)
	require.NoError(t, err)
	_, err = tx.Exec(ctx, `SELECT set_config('app.tenant_id', $1, true)`, bacTenant)
	require.NoError(t, err)
	require.NoError(t, tx.QueryRow(ctx,
		`SELECT sum(reading_count) FROM app.inflation_compliance(DATE '2026-07-01', DATE '2026-08-01')`).Scan(&readings))
	require.NoError(t, tx.Rollback(ctx))
	require.Positive(t, readings)
	require.Equal(t, readings, wantTotal)

	rec = get(t, h, "/api/analytics/inflation-compliance", bacTenant, nomsa)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Equal(t, 30, *body.WindowDays)
	bac := uuid.MustParse(bacTenant)
	from, _ := tenantDay(t, ctx, admin, bac, -29)
	to, _ := tenantDay(t, ctx, admin, bac, 1)
	require.Equal(t, &from, body.From, "30 of the tenant's own days, today among them")
	require.Equal(t, &to, body.To, "the end is the day after the tenant's own today, and is not in the window")
	require.Len(t, body.Bands, 5)

	f2 := plantDepotFixture(t, ctx, admin, "inflation-depot-filter")
	owner := plantUser(t, ctx, admin, f2.Tenant, auth.RoleController)
	rec = get(t, h, "/api/analytics/inflation-compliance?depot="+f2.DepotA.String(), f2.Tenant.String(), owner.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Equal(t, "TENANT_ONLY", *body.Unavailable)
	require.Empty(t, body.Bands)

	rec = get(t, h, "/api/analytics/inflation-compliance?from=2026-07-01", bacTenant, nomsa)
	require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())

	bare, _ := plantTenant(t, ctx, admin, "inflation-bare")
	user := plantUser(t, ctx, admin, bare, auth.RoleController)
	rec = get(t, h, "/api/analytics/inflation-compliance", bare.String(), user.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Equal(t, "NO_WINDOW", *body.Unavailable)
	require.Empty(t, body.Bands)

	f := plantDepotFixture(t, ctx, admin, "inflation-scope")
	technician := plantUser(t, ctx, admin, f.Tenant, auth.RoleTechnician)
	joinDepot(t, ctx, admin, f.Tenant, technician, f.DepotA)
	rec = get(t, h, "/api/analytics/inflation-compliance?from=2026-07-01&to=2026-08-01", f.Tenant.String(), technician.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Equal(t, "TENANT_ONLY", *body.Unavailable)
	require.Empty(t, body.Bands)
}

func TestSparesRelayTheFixtureSpare(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	requireSeed(t, ctx, admin)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	var body struct {
		JudgedAt string `json:"judgedAt"`
		Spares   []struct {
			DisplayCode       string   `json:"displayCode"`
			AgeDays           int      `json:"ageDays"`
			MeasuredSource    *string  `json:"measuredSource"`
			LastMeasuredAt    *string  `json:"lastMeasuredAt"`
			CurrentTreadMm    *float64 `json:"currentTreadMm"`
			DaysSinceMeasured *int     `json:"daysSinceMeasured"`
		} `json:"spares"`
	}
	rec := get(t, h, "/api/spares", bacTenant, seedID("controller1").String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Equal(t, "TENANT_TODAY", body.JudgedAt)
	require.Len(t, body.Spares, 1)
	sp := body.Spares[0]
	require.Equal(t, "2102BACS", sp.DisplayCode)
	require.Equal(t, "READING", *sp.MeasuredSource)
	require.Equal(t, 2.0, *sp.CurrentTreadMm)
	require.True(t, len(*sp.LastMeasuredAt) >= 10 && (*sp.LastMeasuredAt)[:10] == "2026-07-23", *sp.LastMeasuredAt)
	require.GreaterOrEqual(t, sp.AgeDays, 0)
}

func TestSparesShowATechnicianOnlyTheirDepotsSpare(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "spares-scope")
	suffix := uuid.NewString()[:8]
	var spare uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.position (tenant_id, configuration_id, code, sequence, axle_class, is_spare)
		 SELECT $1, v.configuration_id, 'SP', 2, 'SPARE'::app.axle_class, true
		   FROM app.vehicle v WHERE v.id = $2
		 RETURNING id`, f.Tenant, f.VehicleA).Scan(&spare))
	for _, u := range []struct {
		code    string
		vehicle uuid.UUID
	}{{"SPARE-A-" + suffix, f.VehicleA}, {"SPARE-B-" + suffix, f.VehicleB}} {
		var tyre uuid.UUID
		require.NoError(t, admin.QueryRow(ctx,
			`INSERT INTO app.tyre (tenant_id, display_code, new_tread_mm, state, received_date)
			 VALUES ($1, $2, 14.0, 'FITTED', current_date - 30) RETURNING id`,
			f.Tenant, u.code).Scan(&tyre))
		_, err := admin.Exec(ctx,
			`INSERT INTO app.fitment (tenant_id, tyre_id, vehicle_id, position_id, fitted_at, fitted_odometer)
			 VALUES ($1, $2, $3, $4, now() - interval '10 days', 0)`,
			f.Tenant, tyre, u.vehicle, spare)
		require.NoError(t, err)
	}
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	technician := plantUser(t, ctx, admin, f.Tenant, auth.RoleTechnician)
	joinDepot(t, ctx, admin, f.Tenant, technician, f.DepotA)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	codes := func(actor uuid.UUID) []string {
		t.Helper()
		rec := get(t, h, "/api/spares", f.Tenant.String(), actor.String())
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var body struct {
			Spares []struct {
				DisplayCode string `json:"displayCode"`
			} `json:"spares"`
		}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		out := []string{}
		for _, sp := range body.Spares {
			out = append(out, sp.DisplayCode)
		}
		return out
	}
	require.ElementsMatch(t, []string{"SPARE-A-" + suffix, "SPARE-B-" + suffix}, codes(controller),
		"the control: the fleet holds both spares")
	require.Equal(t, []string{"SPARE-A-" + suffix}, codes(technician))
}

func TestAFlagThatIsNeitherTrueNorFalseIsRefused(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "flags")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	for _, tc := range []struct{ path, flag string }{
		{"/api/analytics/irregular-wear", "includeSpares"},
		{"/api/analytics/removal-forecast", "includeSpares"},
		{"/api/tyres", "awaitingCost"},
		{"/api/tyres", "codesToMark"},
	} {
		t.Run(tc.path+" "+tc.flag, func(t *testing.T) {
			rec := get(t, h, tc.path+"?"+tc.flag+"=1", tenantID.String(), controller.String())
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			require.Equal(t, refusalBody{Code: "invalid_submission", Message: tc.flag + " must be one of true, false"},
				decodeRefusal(t, rec.Body.Bytes()))
			rec = get(t, h, tc.path+"?"+tc.flag+"=false", tenantID.String(), controller.String())
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		})
	}
}
