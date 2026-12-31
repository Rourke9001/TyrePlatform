package httpapi_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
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

type unitFixture struct {
	Tenant, Horse, Trailer, LeftPos, RightPos, SparePos uuid.UUID
}

func plantUnitFixture(t *testing.T, ctx context.Context, admin *pgx.Conn, label string) unitFixture {
	t.Helper()
	tenantID, _ := plantTenant(t, ctx, admin, label)
	f := unitFixture{Tenant: tenantID}
	suffix := uuid.NewString()[:8]

	var configID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.axle_configuration (tenant_id, code, name, axle_count)
		 VALUES ($1, $2, 'unit test rig', 1) RETURNING id`,
		tenantID, "UNITTEST-"+suffix,
	).Scan(&configID))

	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.position
		   (tenant_id, configuration_id, code, sequence, axle_number, axle_class, side, slot, is_spare)
		 VALUES ($1, $2, '1L', 1, 1, 'STEER'::app.axle_class, 'LEFT'::app.side, 'SINGLE'::app.fitment_slot, false)
		 RETURNING id`,
		tenantID, configID,
	).Scan(&f.LeftPos))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.position
		   (tenant_id, configuration_id, code, sequence, axle_number, axle_class, side, slot, is_spare)
		 VALUES ($1, $2, '1R', 2, 1, 'STEER'::app.axle_class, 'RIGHT'::app.side, 'SINGLE'::app.fitment_slot, false)
		 RETURNING id`,
		tenantID, configID,
	).Scan(&f.RightPos))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.position (tenant_id, configuration_id, code, sequence, axle_class, is_spare)
		 VALUES ($1, $2, 'SP1', 3, 'SPARE'::app.axle_class, true) RETURNING id`,
		tenantID, configID,
	).Scan(&f.SparePos))

	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, unit_kind)
		 VALUES ($1, $2, $3, 'HORSE'::app.unit_kind) RETURNING id`,
		tenantID, "UNIT-MINE-"+suffix, configID,
	).Scan(&f.Horse))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, unit_kind)
		 VALUES ($1, $2, $3, 'TRAILER'::app.unit_kind) RETURNING id`,
		tenantID, "UNIT-OTHER-"+suffix, configID,
	).Scan(&f.Trailer))
	return f
}

func plantRemovalReasons(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, reasons ...string) {
	t.Helper()
	raw, err := json.Marshal(reasons)
	require.NoError(t, err)
	_, err = admin.Exec(ctx,
		`INSERT INTO app.configuration (tenant_id, key, value, effective_from)
		 VALUES ($1, 'removal_reasons', $2::jsonb, '-infinity')`,
		tenantID, string(raw))
	require.NoError(t, err)
}

func int64Ptr(v int64) *int64 { return &v }

func fitTyreViaActor(t *testing.T, ctx context.Context, s *store.Store, tenantID, actorID, tyreID, vehicleID, positionID uuid.UUID, treadMm, orientation string, odometer *int64) uuid.UUID {
	t.Helper()
	return fitTyreAtViaActor(t, ctx, s, tenantID, actorID, tyreID, vehicleID, positionID, treadMm, orientation, odometer, nil, "")
}

func fitTyreAtViaActor(t *testing.T, ctx context.Context, s *store.Store, tenantID, actorID, tyreID, vehicleID, positionID uuid.UUID, treadMm, orientation string, odometer *int64, occurredAt *time.Time, reason string) uuid.UUID {
	t.Helper()
	var fitmentID uuid.UUID
	require.NoError(t, s.InActorTx(ctx, store.ActorKey{TenantID: tenantID, UserID: actorID}, func(tx pgx.Tx, _ auth.Actor) error {
		return tx.QueryRow(ctx,
			`SELECT fitment_id FROM app.fit_tyre($1, $2, $3, $4::numeric, $5::app.mount_orientation, $6, $7, $8)`,
			tyreID, vehicleID, positionID, treadMm, orientation, odometer, occurredAt, reason,
		).Scan(&fitmentID)
	}))
	return fitmentID
}

func removeTyreViaActor(t *testing.T, ctx context.Context, s *store.Store, tenantID, actorID, fitmentID uuid.UUID, reason, treadMm string, odometer *int64) {
	t.Helper()
	require.NoError(t, s.InActorTx(ctx, store.ActorKey{TenantID: tenantID, UserID: actorID}, func(tx pgx.Tx, _ auth.Actor) error {
		_, err := tx.Exec(ctx,
			`SELECT app.remove_tyre($1, $2, $3::numeric, $4)`,
			fitmentID, reason, treadMm, odometer)
		return err
	}))
}

func tenantDaysAgo(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, days int) time.Time {
	t.Helper()
	var at time.Time
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT (app.tenant_today(timezone) - $2::int)::timestamp AT TIME ZONE timezone
		   FROM app.tenant WHERE id = $1`,
		tenantID, days,
	).Scan(&at))
	return at
}

func tenantDateAgo(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, days int) string {
	t.Helper()
	var day string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT (app.tenant_today(timezone) - $2::int)::text FROM app.tenant WHERE id = $1`,
		tenantID, days,
	).Scan(&day))
	return day
}

func tenantDaysSince(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, at string) int {
	t.Helper()
	var days int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT (app.tenant_today(timezone) - app.tenant_today(timezone, $2::timestamptz))::int
		   FROM app.tenant WHERE id = $1`,
		tenantID, at,
	).Scan(&days))
	return days
}

type unitPositionBody struct {
	ID         string  `json:"id"`
	Code       string  `json:"code"`
	Sequence   int     `json:"sequence"`
	AxleNumber *int    `json:"axleNumber"`
	AxleClass  string  `json:"axleClass"`
	Side       *string `json:"side"`
	Slot       *string `json:"slot"`
	IsSpare    bool    `json:"isSpare"`
	Fitment    *struct {
		FitmentID        string  `json:"fitmentId"`
		TyreID           string  `json:"tyreId"`
		DisplayCode      string  `json:"displayCode"`
		FittedAt         string  `json:"fittedAt"`
		FittedOdometer   *int64  `json:"fittedOdometer"`
		FittedTreadMm    *string `json:"fittedTreadMm"`
		MountOrientation string  `json:"mountOrientation"`
		TyreStatus       string  `json:"tyreStatus"`
		RetreadCount     int     `json:"retreadCount"`
		SizeName         *string `json:"sizeName"`
		LastTreadMm      *string `json:"lastTreadMm"`
		LastTreadSource  *string `json:"lastTreadSource"`
		LastTreadAgeDays *int    `json:"lastTreadAgeDays"`
		LastReading      *struct {
			InspectionID string  `json:"inspectionId"`
			ReadingID    string  `json:"readingId"`
			SubmittedAt  string  `json:"submittedAt"`
			Severity     *string `json:"severity"`
			Findings     []struct {
				RuleCode     string   `json:"ruleCode"`
				RuleName     string   `json:"ruleName"`
				Severity     string   `json:"severity"`
				MeasureMm    *float64 `json:"measureMm"`
				MeasurePct   *float64 `json:"measurePct"`
				ClosedByHand bool     `json:"closedByHand"`
			} `json:"findings"`
			TreadsMm         []float64 `json:"treadsMm"`
			TreadAnatomy     []string  `json:"treadAnatomy"`
			OrientationKnown *bool     `json:"orientationKnown"`
			GoverningIndex   *int      `json:"governingIndex"`
		} `json:"lastReading"`
	} `json:"fitment"`
}

type unitBody struct {
	ID                  string             `json:"id"`
	FleetNumber         string             `json:"fleetNumber"`
	Registration        *string            `json:"registration"`
	Description         *string            `json:"description"`
	BodyType            *string            `json:"bodyType"`
	UnitDescriptor      *string            `json:"unitDescriptor"`
	HomeDepotID         *string            `json:"homeDepotId"`
	OperatingGroupID    *string            `json:"operatingGroupId"`
	OperatingGroupName  *string            `json:"operatingGroupName"`
	TyresFitted         *int64             `json:"tyresFitted"`
	PositionsExpected   *int64             `json:"positionsExpected"`
	UnitKind            *string            `json:"unitKind"`
	Status              string             `json:"status"`
	ConfigurationID     string             `json:"configurationId"`
	ConfigurationName   string             `json:"configurationName"`
	Tags                []string           `json:"tags"`
	HasHistory          bool               `json:"hasHistory"`
	RemovalReasons      []string           `json:"removalReasons"`
	RemovalReasonLabels map[string]string  `json:"removalReasonLabels"`
	HasOdometer         bool               `json:"hasOdometer"`
	Positions           []unitPositionBody `json:"positions"`
}

func TestGetUnitCarriesItsOwnFitmentsAndWhetherItHasAnOdometer(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "unit-fitments")
	plantRemovalReasons(t, ctx, admin, f.Tenant, "WORN", "DAMAGED")
	_, err := admin.Exec(ctx,
		`INSERT INTO app.configuration (tenant_id, key, value, effective_from)
		 VALUES ($1, 'removal_reason_labels', '{"WORN": "Worn out"}'::jsonb, '-infinity')`,
		f.Tenant)
	require.NoError(t, err)
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)

	mineTyre := plantTyre(t, ctx, admin, f.Tenant, "UNIT-TYRE-MINE", nil)
	otherTyre := plantTyre(t, ctx, admin, f.Tenant, "UNIT-TYRE-OTHER", nil)
	fitTyreViaActor(t, ctx, s, f.Tenant, controller, mineTyre, f.Horse, f.LeftPos, "9.5", "MARK_OUTBOARD", int64Ptr(40000))
	fitTyreViaActor(t, ctx, s, f.Tenant, controller, otherTyre, f.Trailer, f.LeftPos, "8.0", "MARK_INBOARD", nil)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	t.Run("a horse", func(t *testing.T) {
		rec := get(t, h, "/api/vehicles/"+f.Horse.String(), f.Tenant.String(), controller.String())
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

		var body unitBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))

		require.Equal(t, f.Horse.String(), body.ID)
		require.True(t, body.HasHistory, "a fitment exists for this unit")
		require.True(t, body.HasOdometer, "unit_kind HORSE has an odometer (000025)")
		require.ElementsMatch(t, []string{"WORN", "DAMAGED"}, body.RemovalReasons)
		require.Equal(t, map[string]string{"WORN": "Worn out"}, body.RemovalReasonLabels,
			"the reason words are tenant configuration, sent as configured (FR-FIT-008)")
		require.Len(t, body.Positions, 3, "left, right and spare")

		var sawLeft, sawRight, sawSpare bool
		for _, p := range body.Positions {
			switch p.Code {
			case "1L":
				sawLeft = true
				require.NotNil(t, p.Fitment, "mine's leftPos carries its own fitment")
				require.Equal(t, mineTyre.String(), p.Fitment.TyreID)
				require.Equal(t, "UNIT-TYRE-MINE", p.Fitment.DisplayCode)
				require.Equal(t, "MARK_OUTBOARD", p.Fitment.MountOrientation)
				require.NotEqual(t, otherTyre.String(), p.Fitment.TyreID,
					"other's fitment at the same position id must not leak into mine's read")
			case "1R":
				sawRight = true
				require.Nil(t, p.Fitment, "an empty position carries a null fitment")
			case "SP1":
				sawSpare = true
				require.Nil(t, p.Fitment)
				require.True(t, p.IsSpare)
				require.Nil(t, p.AxleNumber)
				require.Nil(t, p.Side)
			}
		}
		require.True(t, sawLeft && sawRight && sawSpare, "all three positions were seen")
	})

	t.Run("a trailer", func(t *testing.T) {
		otherRec := get(t, h, "/api/vehicles/"+f.Trailer.String(), f.Tenant.String(), controller.String())
		require.Equal(t, http.StatusOK, otherRec.Code, otherRec.Body.String())
		var otherBody unitBody
		require.NoError(t, json.Unmarshal(otherRec.Body.Bytes(), &otherBody))
		require.False(t, otherBody.HasOdometer, "unit_kind TRAILER has no odometer (000025)'s false branch")
		require.True(t, otherBody.HasHistory, "other's own fitment above is history too")
	})
}

type plantedReading struct {
	position, tyre uuid.UUID
	treads         [3]string
}

func plantSheetAt(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID, vehicleID, driverID uuid.UUID, at time.Time, odometer int64, readings ...plantedReading) {
	t.Helper()
	tx, err := admin.Begin(ctx)
	require.NoError(t, err)
	var inspID uuid.UUID
	require.NoError(t, tx.QueryRow(ctx,
		`INSERT INTO app.inspection (tenant_id, vehicle_id, user_id, client_uuid, started_at, submitted_at, odometer)
		 VALUES ($1, $2, $3, $4, $5, $5, $6) RETURNING id`,
		tenantID, vehicleID, driverID, uuid.New(), at, odometer).Scan(&inspID))
	for _, r := range readings {
		var readingID uuid.UUID
		require.NoError(t, tx.QueryRow(ctx,
			`INSERT INTO app.reading (tenant_id, inspection_id, vehicle_id, position_id, tyre_id, pressure_kpa)
			 VALUES ($1, $2, $3, $4, $5, 800) RETURNING id`,
			tenantID, inspID, vehicleID, r.position, r.tyre).Scan(&readingID))
		_, err = tx.Exec(ctx,
			`INSERT INTO app.reading_measurement (tenant_id, reading_id, ordinal, position, tread_mm, orientation_known)
			 VALUES ($1, $2, 1, 'OUTER'::app.tread_position, $3::numeric, true),
			        ($1, $2, 2, 'CENTRE'::app.tread_position, $4::numeric, true),
			        ($1, $2, 3, 'INNER'::app.tread_position, $5::numeric, true)`,
			tenantID, readingID, r.treads[0], r.treads[1], r.treads[2])
		require.NoError(t, err)
	}
	require.NoError(t, tx.Commit(ctx))
}

func TestGetUnitLastTreadIsTheLatestReadingSinceTheFit(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "unit-last-tread")
	plantRemovalReasons(t, ctx, admin, f.Tenant, "WORN")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	driver := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	key := store.ActorKey{TenantID: f.Tenant, UserID: controller}

	var base time.Time
	require.NoError(t, admin.QueryRow(ctx, `SELECT now() - interval '2 hours'`).Scan(&base))
	at := func(minutes int) time.Time { return base.Add(time.Duration(minutes) * time.Minute) }

	tyreA := plantTyre(t, ctx, admin, f.Tenant, "LAST-TREAD-A", nil)
	tyreB := plantTyre(t, ctx, admin, f.Tenant, "LAST-TREAD-B", nil)
	fitA := fitTyreAtViaActor(t, ctx, s, f.Tenant, controller, tyreA, f.Horse, f.LeftPos, "12.0", "MARK_OUTBOARD", int64Ptr(40000), new(at(0)), "")
	fitTyreAtViaActor(t, ctx, s, f.Tenant, controller, tyreB, f.Horse, f.RightPos, "13.0", "MARK_OUTBOARD", int64Ptr(40000), new(at(0)), "")

	plantSheetAt(t, ctx, admin, f.Tenant, f.Horse, driver, at(10), 40100,
		plantedReading{f.LeftPos, tyreA, [3]string{"9.0", "9.5", "10.0"}},
		plantedReading{f.RightPos, tyreB, [3]string{"12.0", "12.5", "13.0"}})

	require.NoError(t, s.InActorTx(ctx, key, func(tx pgx.Tx, _ auth.Actor) error {
		_, err := tx.Exec(ctx, `SELECT app.remove_tyre($1, 'WORN', 9.0, 40200, $2)`, fitA, at(20))
		return err
	}))
	require.NoError(t, s.InActorTx(ctx, key, func(tx pgx.Tx, _ auth.Actor) error {
		_, err := tx.Exec(ctx, `SELECT app.return_tyre_to_stock($1, NULL, $2)`, tyreA, at(30))
		return err
	}))
	fitTyreAtViaActor(t, ctx, s, f.Tenant, controller, tyreA, f.Horse, f.LeftPos, "14.0", "MARK_OUTBOARD", int64Ptr(40200), new(at(40)), "")

	plantSheetAt(t, ctx, admin, f.Tenant, f.Horse, driver, at(50), 40300,
		plantedReading{f.RightPos, tyreB, [3]string{"11.0", "11.5", "12.0"}})

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := get(t, h, "/api/vehicles/"+f.Horse.String(), f.Tenant.String(), controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var body unitBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))

	byCode := map[string]unitPositionBody{}
	for _, p := range body.Positions {
		byCode[p.Code] = p
	}

	left := byCode["1L"].Fitment
	require.NotNil(t, left)
	require.NotNil(t, left.LastTreadMm)
	require.NotNil(t, left.LastTreadSource)
	require.Equal(t, "14.0", *left.LastTreadMm, "no reading since the refit, so the refit's tread stands")
	require.Equal(t, "AUDIT", *left.LastTreadSource)
	require.Nil(t, left.LastReading, "a fitment tread has no width-wise set")

	right := byCode["1R"].Fitment
	require.NotNil(t, right)
	require.NotNil(t, right.LastTreadMm)
	require.NotNil(t, right.LastTreadSource)
	require.Equal(t, "11.0", *right.LastTreadMm, "the newer of two readings since the fit")
	require.Equal(t, "READING", *right.LastTreadSource)
	require.NotNil(t, right.LastReading)
	require.Equal(t, []float64{11.0, 11.5, 12.0}, right.LastReading.TreadsMm)
	require.Equal(t, []string{"OUTER", "CENTRE", "INNER"}, right.LastReading.TreadAnatomy)
	require.NotNil(t, right.LastReading.OrientationKnown)
	require.True(t, *right.LastReading.OrientationKnown)
	require.NotNil(t, right.LastReading.GoverningIndex)
	require.Equal(t, 0, *right.LastReading.GoverningIndex)
	_, err := uuid.Parse(right.LastReading.InspectionID)
	require.NoError(t, err)
	_, err = uuid.Parse(right.LastReading.ReadingID)
	require.NoError(t, err)

	require.Nil(t, byCode["SP1"].Fitment)
}

func TestGetUnitLastReadingCarriesWhatTheRulesSayAboutIt(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	type truck struct {
		unitFixture
		tyre   uuid.UUID
		reads  func(t *testing.T, daysAgo int, mm string)
		skips  func(t *testing.T, daysAgo int)
		refits func(t *testing.T, daysAgo int, position uuid.UUID)
		as     func(t *testing.T, sql string, args ...any)
	}
	tests := []struct {
		name string
		when func(t *testing.T, k truck)
		want string
	}{
		{"the latest inspection read it", func(t *testing.T, k truck) {
			k.reads(t, 6, "12.0")
		}, "none"},
		{"a later inspection skipped it", func(t *testing.T, k truck) {
			k.reads(t, 6, "12.0")
			k.skips(t, 2)
		}, "none"},
		{"its problem was closed by hand, then a later inspection skipped it", func(t *testing.T, k truck) {
			k.reads(t, 6, "3.0")
			k.as(t, `SELECT app.close_exception(id, 'Seen by the workshop') FROM app.exception WHERE tyre_id = $1`, k.tyre)
			k.skips(t, 2)
		}, "CRITICAL FR-EXC-020 by hand"},
		{"it arrived after a later inspection", func(t *testing.T, k truck) {
			k.skips(t, 2)
			k.reads(t, 6, "3.0")
		}, "CRITICAL FR-EXC-020"},
		{"another inspection was voided and took its problem away", func(t *testing.T, k truck) {
			k.reads(t, 6, "3.0")
			k.reads(t, 4, "3.0")
			k.skips(t, 2)
			k.as(t, `SELECT app.void_inspection(inspection_id, 'Wrong unit') FROM app.exception WHERE tyre_id = $1`, k.tyre)
		}, "CRITICAL FR-EXC-020"},
		{"its problem was cleared by a reading that was voided after a third inspection skipped it", func(t *testing.T, k truck) {
			k.reads(t, 6, "3.0")
			k.reads(t, 4, "12.0")
			k.skips(t, 2)
			k.as(t, `SELECT app.void_inspection(resolving_inspection_id, 'Wrong unit') FROM app.exception WHERE tyre_id = $1`, k.tyre)
		}, "CRITICAL FR-EXC-020"},
		{"it was taken on a running wheel, and the tyre is the spare now", func(t *testing.T, k truck) {
			k.reads(t, 6, "3.0")
			k.refits(t, 8, k.SparePos)
		}, "CRITICAL FR-EXC-038"},
		{"it came off and went back, recorded late, which closed its problem", func(t *testing.T, k truck) {
			k.reads(t, 6, "3.0")
			k.refits(t, 8, k.LeftPos)
			k.skips(t, 2)
		}, "CRITICAL FR-EXC-020"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			k := truck{unitFixture: plantUnitFixture(t, ctx, admin, "unit-findings")}
			plantRemovalReasons(t, ctx, admin, k.Tenant, "WORN")
			for _, sql := range []string{
				`INSERT INTO app.threshold_policy (tenant_id, retread_threshold_mm, warning_threshold_mm, max_retreads, effective_from)
				 VALUES ($1, 4.0, 6.0, 2, '-infinity')`,
				`INSERT INTO app.exception_rule (tenant_id, code, name, enabled, severity, cleared_by)
				 VALUES ($1, 'FR-EXC-020', 'Tread below removal threshold', true, 'CRITICAL'::app.severity, 'TREAD_READING'),
				        ($1, 'FR-EXC-038', 'Spare below removal threshold', true, 'CRITICAL'::app.severity, 'TREAD_READING')`,
			} {
				_, err := admin.Exec(ctx, sql, k.Tenant)
				require.NoError(t, err)
			}
			controller := plantUser(t, ctx, admin, k.Tenant, auth.RoleController)
			driver := plantUser(t, ctx, admin, k.Tenant, auth.RoleDriver)
			k.tyre = plantTyre(t, ctx, admin, k.Tenant, "FOUND", nil)
			other := plantTyre(t, ctx, admin, k.Tenant, "FOUND-OTHER", nil)
			fitted := new(tenantDaysAgo(t, ctx, admin, k.Tenant, 10))
			fitment := fitTyreAtViaActor(t, ctx, s, k.Tenant, controller, k.tyre, k.Horse, k.LeftPos, "14.0", "MARK_OUTBOARD", int64Ptr(40000), fitted, "Recorded late")
			fitTyreAtViaActor(t, ctx, s, k.Tenant, controller, other, k.Horse, k.RightPos, "14.0", "MARK_OUTBOARD", int64Ptr(40000), fitted, "Recorded late")

			sheet := func(t *testing.T, daysAgo int, r plantedReading) {
				t.Helper()
				plantSheetAt(t, ctx, admin, k.Tenant, k.Horse, driver,
					tenantDaysAgo(t, ctx, admin, k.Tenant, daysAgo).Add(12*time.Hour), 40100, r)
				evaluateFor(t, ctx, admin, k.Tenant)
			}
			k.reads = func(t *testing.T, daysAgo int, mm string) {
				t.Helper()
				sheet(t, daysAgo, plantedReading{k.LeftPos, k.tyre, [3]string{mm, mm, mm}})
			}
			k.skips = func(t *testing.T, daysAgo int) {
				t.Helper()
				sheet(t, daysAgo, plantedReading{k.RightPos, other, [3]string{"12.0", "12.0", "12.0"}})
			}
			k.as = func(t *testing.T, sql string, args ...any) {
				t.Helper()
				require.NoError(t, s.InActorTx(ctx, store.ActorKey{TenantID: k.Tenant, UserID: controller}, func(tx pgx.Tx, _ auth.Actor) error {
					tag, err := tx.Exec(ctx, sql, args...)
					require.EqualValues(t, 1, tag.RowsAffected())
					return err
				}))
				evaluateFor(t, ctx, admin, k.Tenant)
			}
			k.refits = func(t *testing.T, daysAgo int, position uuid.UUID) {
				t.Helper()
				off := tenantDaysAgo(t, ctx, admin, k.Tenant, daysAgo)
				k.as(t, `SELECT app.remove_tyre($1, 'WORN', 3.0, 40000, $2, 'Recorded late')`, fitment, off)
				k.as(t, `SELECT app.return_tyre_to_stock($1, NULL, $2, 'Recorded late')`, k.tyre, off.Add(time.Hour))
				fitTyreAtViaActor(t, ctx, s, k.Tenant, controller, k.tyre, k.Horse, position, "3.0", "MARK_OUTBOARD",
					int64Ptr(40000), new(off.Add(2*time.Hour)), "Recorded late")
			}
			tt.when(t, k)

			rec := get(t, h, "/api/vehicles/"+k.Horse.String(), k.Tenant.String(), controller.String())
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			var body unitBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
			found := false
			for _, p := range body.Positions {
				if p.Fitment == nil || p.Fitment.TyreID != k.tyre.String() {
					continue
				}
				found = true
				require.NotNil(t, p.Fitment.LastReading)
				require.Equal(t, tenantDaysAgo(t, ctx, admin, k.Tenant, 6).Add(12*time.Hour).UTC().Format(time.RFC3339),
					p.Fitment.LastReading.SubmittedAt)
				got := "none"
				if p.Fitment.LastReading.Severity != nil {
					got = *p.Fitment.LastReading.Severity
				}
				require.NotNil(t, p.Fitment.LastReading.Findings)
				for _, f := range p.Fitment.LastReading.Findings {
					require.Equal(t, map[string]string{
						"FR-EXC-020": "Tread below removal threshold",
						"FR-EXC-038": "Spare below removal threshold",
					}[f.RuleCode], f.RuleName)
					require.Equal(t, "CRITICAL", f.Severity)
					require.Equal(t, new(3.0), f.MeasureMm)
					require.Nil(t, f.MeasurePct)
					got += " " + f.RuleCode
					if f.ClosedByHand {
						got += " by hand"
					}
				}
				require.Equal(t, tt.want, got)
			}
			require.True(t, found, "the tyre is on the unit")
		})
	}
}

func TestGetUnitIsTenantScoped(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantA, fleetA := plantTenantWithVehicle(t, ctx, admin, "unit-scope-a")
	userA := plantUser(t, ctx, admin, tenantA, auth.RoleController)
	tenantB, _ := plantTenant(t, ctx, admin, "unit-scope-b")
	userB := plantUser(t, ctx, admin, tenantB, auth.RoleController)

	var vehicleA uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT id FROM app.vehicle WHERE tenant_id = $1 AND fleet_number = $2`, tenantA, fleetA,
	).Scan(&vehicleA))

	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	own := get(t, h, "/api/vehicles/"+vehicleA.String(), tenantA.String(), userA.String())
	require.Equal(t, http.StatusOK, own.Code, own.Body.String())

	rec := get(t, h, "/api/vehicles/"+vehicleA.String(), tenantB.String(), userB.String())
	require.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
	require.Equal(t, "not_found", errorCode(t, rec))
}

type fitmentHistoryBody struct {
	FitmentID        string  `json:"fitmentId"`
	TyreID           string  `json:"tyreId"`
	DisplayCode      string  `json:"displayCode"`
	PositionCode     string  `json:"positionCode"`
	FittedAt         string  `json:"fittedAt"`
	RemovedAt        *string `json:"removedAt"`
	FittedOdometer   *int64  `json:"fittedOdometer"`
	RemovedOdometer  *int64  `json:"removedOdometer"`
	RemovalReason    *string `json:"removalReason"`
	DistanceKm       *int64  `json:"distanceKm"`
	DistanceSource   string  `json:"distanceSource"`
	MountOrientation string  `json:"mountOrientation"`
	FittedAgeDays    int     `json:"fittedAgeDays"`
	RemovedAgeDays   *int    `json:"removedAgeDays"`
}

func TestGetUnitLastTreadCarriesItsAge(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "unit-tread-age")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	driver := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)

	read := plantTyre(t, ctx, admin, f.Tenant, "AGE-READ", nil)
	fitted := plantTyre(t, ctx, admin, f.Tenant, "AGE-FITTED", nil)
	fitTyreAtViaActor(t, ctx, s, f.Tenant, controller, read, f.Horse, f.LeftPos, "12.0", "MARK_OUTBOARD",
		int64Ptr(40000), new(tenantDaysAgo(t, ctx, admin, f.Tenant, 5)), "backdated for fixture repeatability")
	fitTyreAtViaActor(t, ctx, s, f.Tenant, controller, fitted, f.Horse, f.RightPos, "13.0", "MARK_OUTBOARD",
		int64Ptr(40000), new(tenantDaysAgo(t, ctx, admin, f.Tenant, 5)), "backdated for fixture repeatability")
	plantSheetAt(t, ctx, admin, f.Tenant, f.Horse, driver,
		tenantDaysAgo(t, ctx, admin, f.Tenant, 3).Add(12*time.Hour), 40100,
		plantedReading{f.LeftPos, read, [3]string{"9.0", "9.5", "10.0"}})

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := get(t, h, "/api/vehicles/"+f.Horse.String(), f.Tenant.String(), controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var body unitBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	ages := map[string]*int{}
	for _, p := range body.Positions {
		if p.Fitment != nil {
			ages[p.Code] = p.Fitment.LastTreadAgeDays
		}
	}
	require.NotNil(t, ages["1L"])
	require.Equal(t, 3, *ages["1L"], "the reading's age")
	require.NotNil(t, ages["1R"])
	require.Equal(t, 5, *ages["1R"], "with no reading since the fit, the fit's age")
}

func TestUnitFitmentsCarryTreadAges(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "fitment-tread-age")
	plantRemovalReasons(t, ctx, admin, f.Tenant, "WORN")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)

	tyre := plantTyre(t, ctx, admin, f.Tenant, "AGE-HISTORY", nil)
	fit := fitTyreAtViaActor(t, ctx, s, f.Tenant, controller, tyre, f.Horse, f.LeftPos, "14.5", "MARK_OUTBOARD",
		int64Ptr(30000), new(tenantDaysAgo(t, ctx, admin, f.Tenant, 6)), "backdated for fixture repeatability")
	removedAt := tenantDaysAgo(t, ctx, admin, f.Tenant, 2)
	require.NoError(t, s.InActorTx(ctx, store.ActorKey{TenantID: f.Tenant, UserID: controller}, func(tx pgx.Tx, _ auth.Actor) error {
		_, err := tx.Exec(ctx, `SELECT app.remove_tyre($1, 'WORN', 9.0, 30500, $2, 'backdated for fixture repeatability')`,
			fit, removedAt)
		return err
	}))

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := get(t, h, "/api/vehicles/"+f.Horse.String()+"/fitments", f.Tenant.String(), controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var rows []fitmentHistoryBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &rows))
	require.Len(t, rows, 1)
	require.Equal(t, 6, rows[0].FittedAgeDays)
	require.NotNil(t, rows[0].RemovedAgeDays)
	require.Equal(t, 2, *rows[0].RemovedAgeDays)
}

func TestUnitFitmentHistoryCarriesProvenanceWithDistance(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "fitment-history")
	plantRemovalReasons(t, ctx, admin, f.Tenant, "WORN", "DAMAGED")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	measuredTyre := plantTyre(t, ctx, admin, f.Tenant, "HIST-MEASURED", nil)
	measuredFit := fitTyreViaActor(t, ctx, s, f.Tenant, controller, measuredTyre, f.Horse, f.LeftPos, "10.0", "MARK_OUTBOARD", int64Ptr(10000))
	removeTyreViaActor(t, ctx, s, f.Tenant, controller, measuredFit, "WORN", "4.0", int64Ptr(10500))

	measuredRec := get(t, h, "/api/vehicles/"+f.Horse.String()+"/fitments", f.Tenant.String(), controller.String())
	require.Equal(t, http.StatusOK, measuredRec.Code, measuredRec.Body.String())
	var measuredRows []fitmentHistoryBody
	require.NoError(t, json.Unmarshal(measuredRec.Body.Bytes(), &measuredRows))
	require.Len(t, measuredRows, 1)
	require.NotNil(t, measuredRows[0].RemovedAt)
	require.Equal(t, "MEASURED", measuredRows[0].DistanceSource)
	require.NotNil(t, measuredRows[0].DistanceKm)
	require.Equal(t, int64(500), *measuredRows[0].DistanceKm)

	unavailableTyre := plantTyre(t, ctx, admin, f.Tenant, "HIST-UNAVAILABLE", nil)
	unavailableFit := fitTyreViaActor(t, ctx, s, f.Tenant, controller, unavailableTyre, f.Trailer, f.RightPos, "10.0", "MARK_OUTBOARD", nil)
	removeTyreViaActor(t, ctx, s, f.Tenant, controller, unavailableFit, "DAMAGED", "6.0", nil)

	unavailableRec := get(t, h, "/api/vehicles/"+f.Trailer.String()+"/fitments", f.Tenant.String(), controller.String())
	require.Equal(t, http.StatusOK, unavailableRec.Code, unavailableRec.Body.String())
	var unavailableRows []fitmentHistoryBody
	require.NoError(t, json.Unmarshal(unavailableRec.Body.Bytes(), &unavailableRows))
	require.Len(t, unavailableRows, 1)
	require.NotNil(t, unavailableRows[0].RemovedAt)
	require.Equal(t, "UNAVAILABLE", unavailableRows[0].DistanceSource)
	require.Nil(t, unavailableRows[0].DistanceKm)
}

type fleetFitmentBody struct {
	FitmentID    string `json:"fitmentId"`
	VehicleID    string `json:"vehicleId"`
	FleetNumber  string `json:"fleetNumber"`
	PositionCode string `json:"positionCode"`
	TyreID       string `json:"tyreId"`
	DisplayCode  string `json:"displayCode"`
	FittedAt     string `json:"fittedAt"`
	DaysFitted   int    `json:"daysFitted"`
	Sequence     int    `json:"sequence"`
}

func TestOpenFitmentsOrderAUnitsPositionsBySequence(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "open-fitments-order")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	var configID, unitID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.axle_configuration (tenant_id, code, name, axle_count)
		 VALUES ($1, $2, 'order test rig', 2) RETURNING id`,
		tenantID, "ORDER-"+uuid.NewString()[:8]).Scan(&configID))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, unit_kind)
		 VALUES ($1, $2, $3, 'TRAILER'::app.unit_kind) RETURNING id`,
		tenantID, "ORDER-"+uuid.NewString()[:8], configID).Scan(&unitID))
	for _, p := range []struct {
		code     string
		sequence int
		axle     int
		side     string
	}{{"2", 3, 2, "LEFT"}, {"10", 1, 1, "LEFT"}, {"3", 2, 1, "RIGHT"}} {
		var posID uuid.UUID
		require.NoError(t, admin.QueryRow(ctx,
			`INSERT INTO app.position
			   (tenant_id, configuration_id, code, sequence, axle_number, axle_class, side, slot, is_spare)
			 VALUES ($1, $2, $3, $4, $5, 'TRAILER'::app.axle_class, $6::app.side, 'SINGLE'::app.fitment_slot, false)
			 RETURNING id`,
			tenantID, configID, p.code, p.sequence, p.axle, p.side).Scan(&posID))
		tyreID := plantTyre(t, ctx, admin, tenantID, "ORDER-"+p.code+"-"+uuid.NewString()[:8], nil)
		_, err := admin.Exec(ctx,
			`INSERT INTO app.fitment (tenant_id, tyre_id, vehicle_id, position_id, fitted_at,
			                         fitted_tread_mm, mount_orientation)
			 VALUES ($1, $2, $3, $4, now(), 9.0, 'MARK_OUTBOARD'::app.mount_orientation)`,
			tenantID, tyreID, unitID, posID)
		require.NoError(t, err)
	}

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := get(t, h, "/api/fitments?open=true", tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var rows []fleetFitmentBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &rows))
	var got []string
	for _, row := range rows {
		got = append(got, fmt.Sprintf("%s@%d", row.PositionCode, row.Sequence))
	}
	require.Equal(t, []string{"10@1", "3@2", "2@3"}, got)
}

func TestOpenFitmentsAreFleetWide(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "open-fitments")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)

	mineTyre := plantTyre(t, ctx, admin, f.Tenant, "OPEN-TYRE-MINE", nil)
	otherTyre := plantTyre(t, ctx, admin, f.Tenant, "OPEN-TYRE-OTHER", nil)
	mineFit := fitTyreAtViaActor(t, ctx, s, f.Tenant, controller, mineTyre, f.Horse, f.LeftPos, "9.0", "MARK_OUTBOARD",
		int64Ptr(20000), new(tenantDaysAgo(t, ctx, admin, f.Tenant, 3)), "backdated for fixture repeatability")
	otherFit := fitTyreAtViaActor(t, ctx, s, f.Tenant, controller, otherTyre, f.Trailer, f.RightPos, "9.0", "MARK_OUTBOARD",
		nil, new(tenantDaysAgo(t, ctx, admin, f.Tenant, 0)), "backdated for fixture repeatability")

	b := plantUnitFixture(t, ctx, admin, "open-fitments-b")
	tyreB := plantTyre(t, ctx, admin, b.Tenant, "OPEN-TYRE-B", nil)
	var fitmentB uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.fitment (tenant_id, tyre_id, vehicle_id, position_id, fitted_at,
		                         fitted_odometer, fitted_tread_mm, mount_orientation)
		 VALUES ($1, $2, $3, $4, now(), 1000, 9.0, 'MARK_OUTBOARD'::app.mount_orientation)
		 RETURNING id`,
		b.Tenant, tyreB, b.Horse, b.LeftPos,
	).Scan(&fitmentB))

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	t.Run("the list holds every unit's open fitment and no other tenant's", func(t *testing.T) {
		rec := get(t, h, "/api/fitments?open=true", f.Tenant.String(), controller.String())
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

		var rows []fleetFitmentBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &rows))

		byFitment := map[string]fleetFitmentBody{}
		for _, row := range rows {
			byFitment[row.FitmentID] = row
		}
		mineRow, ok := byFitment[mineFit.String()]
		require.True(t, ok, "mine's open fitment is in the fleet-wide list")
		require.Equal(t, 3, mineRow.DaysFitted, "daysFitted is exact, computed in the tenant's own civil calendar")

		otherRow, ok := byFitment[otherFit.String()]
		require.True(t, ok, "other's open fitment is in the fleet-wide list, proving this is fleet-wide and not one unit's")
		require.Equal(t, 0, otherRow.DaysFitted, "a fitment planted today is zero days fitted")

		require.NotContains(t, byFitment, fitmentB.String(), "tenant B's open fitment must never appear in tenant A's read")
	})

	t.Run("a list that does not ask for open fitments is refused", func(t *testing.T) {
		require.Equal(t, http.StatusBadRequest, get(t, h, "/api/fitments", f.Tenant.String(), controller.String()).Code)
	})
}

type depotBody struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Type string `json:"type"`
}

func TestDepotsFilterByType(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "depots")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	plantDepot := func(name, depotType string, active bool) {
		_, err := admin.Exec(ctx,
			`INSERT INTO app.depot (tenant_id, name, type, active) VALUES ($1, $2, $3::app.depot_type, $4)`,
			tenantID, name, depotType, active)
		require.NoError(t, err)
	}
	plantDepot("Retreader One", "RETREADER", true)
	plantDepot("Breakdown One", "BREAKDOWN_SUPPLIER", true)
	plantDepot("Retired Retreader", "RETREADER", false)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := get(t, h, "/api/depots?type=RETREADER", tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var depots []depotBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &depots))
	require.Len(t, depots, 1, "the inactive RETREADER is excluded")
	require.Equal(t, "Retreader One", depots[0].Name)
	require.Equal(t, "RETREADER", depots[0].Type)

	rec = get(t, h, "/api/depots?type=NOT_A_TYPE", tenantID.String(), controller.String())
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "invalid_submission", ref.Code,
		"TYRE-128 decision 7: the enum cast answers 22P02, canned by refusalForPgError; Go holds no copy")
}

func TestDepotsListGivesAnUnassignedTechnicianNothing(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "depots-viewfleet")
	technician := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	_, err := admin.Exec(ctx,
		`INSERT INTO app.depot (tenant_id, name, type, active) VALUES ($1, 'Yard One', 'DEPOT'::app.depot_type, true)`,
		tenantID)
	require.NoError(t, err)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := get(t, h, "/api/depots", tenantID.String(), technician.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Equal(t, "[]\n", rec.Body.String())

	rec = get(t, h, "/api/depots", tenantID.String(), driver.String())
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
}

func TestATechnicianIsListedOnlyTheirOwnDepots(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "depots-by-purpose")
	depot := func(name, typ string, active bool) uuid.UUID {
		var id uuid.UUID
		require.NoError(t, admin.QueryRow(ctx,
			`INSERT INTO app.depot (tenant_id, name, type, active) VALUES ($1, $2, $3::app.depot_type, $4) RETURNING id`,
			tenantID, name, typ, active).Scan(&id))
		return id
	}
	yardA := depot("Yard A", "DEPOT", true)
	depot("Yard B", "DEPOT", true)
	depot("Store S", "STORE", true)
	depot("Retread R", "RETREADER", true)
	depot("Yard Closed", "DEPOT", false)
	technician := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)
	joinDepot(t, ctx, admin, tenantID, technician, yardA)
	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	joinDepot(t, ctx, admin, tenantID, manager, yardA)
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	names := func(t *testing.T, actor uuid.UUID, path string) []string {
		t.Helper()
		rec := get(t, h, path, tenantID.String(), actor.String())
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		require.NotContains(t, rec.Body.String(), "Yard Closed")
		if actor == technician {
			for _, other := range []string{"Yard B", "Store S", "Retread R"} {
				require.NotContains(t, rec.Body.String(), other, "%s named %s to a technician", path, other)
			}
		}
		var depots []depotBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &depots))
		out := []string{}
		for _, d := range depots {
			out = append(out, d.Name)
		}
		return out
	}

	t.Run("a technician sees their own depot", func(t *testing.T) {
		require.Equal(t, []string{"Yard A"}, names(t, technician, "/api/depots"))
		require.Equal(t, []string{"Yard A"}, names(t, technician, "/api/depots?type=DEPOT"))
		require.Equal(t, []string{}, names(t, technician, "/api/depots?type=RETREADER"))
	})
	t.Run("a manager and a controller see every active depot", func(t *testing.T) {
		everyActive := []string{"Retread R", "Store S", "Yard A", "Yard B"}
		require.Equal(t, everyActive, names(t, manager, "/api/depots"))
		require.Equal(t, everyActive, names(t, controller, "/api/depots"))
	})
}

func TestUnitReadIsCapabilityGated(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, fleet := plantTenantWithVehicle(t, ctx, admin, "unit-gate")
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)

	var vehicleID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT id FROM app.vehicle WHERE tenant_id = $1 AND fleet_number = $2`, tenantID, fleet,
	).Scan(&vehicleID))

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := get(t, h, "/api/vehicles/"+vehicleID.String(), tenantID.String(), driver.String())
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
}

func TestGetUnitAnswersEmptyShapesForABareUnit(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, fleet := plantTenantWithVehicle(t, ctx, admin, "unit-bare")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	var vehicleID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT id FROM app.vehicle WHERE tenant_id = $1 AND fleet_number = $2`, tenantID, fleet,
	).Scan(&vehicleID))

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := get(t, h, "/api/vehicles/"+vehicleID.String(), tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	raw := rec.Body.String()
	require.Contains(t, raw, `"positions":[]`, "no positions must marshal as [], not null")
	require.Contains(t, raw, `"tags":[]`, "no tags must marshal as [], not null")
	require.Contains(t, raw, `"removalReasons":[]`, "no removal_reasons config row must marshal as [], not null")
	require.Contains(t, raw, `"removalReasonLabels":{}`, "no labels row must marshal as {}, not null")

	var body unitBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.False(t, body.HasHistory, "no fitment, inspection or reading row exists for this unit")
	require.True(t, body.HasOdometer, "plantTenantWithVehicle's unit is a HORSE, which carries an odometer (000025)")
}

func plantOperatingGroup(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) uuid.UUID {
	t.Helper()
	var groupID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.operating_group (tenant_id, name) VALUES ($1, $2) RETURNING id`,
		tenantID, "group-"+uuid.NewString()[:8],
	).Scan(&groupID))
	return groupID
}

func editUnit(t *testing.T, h http.Handler, vehicleID, tenant, user, body string) *httptest.ResponseRecorder {
	t.Helper()
	var edit details
	require.NoError(t, json.Unmarshal([]byte(body), &edit))
	page := unitPage{h: h, tenant: tenant, person: user, unit: vehicleID}
	return page.sends(t, edit, page.shows(t))
}

func patchedUnit(t *testing.T, h http.Handler, vehicleID, tenant, user, body string) unitBody {
	t.Helper()
	rec := editUnit(t, h, vehicleID, tenant, user, body)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var out unitBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
	return out
}

func TestPatchUnitEditsDescriptiveFields(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "patch-fields")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	depotID, _ := plantDepotOfType(t, ctx, admin, f.Tenant, "DEPOT")
	groupID := plantOperatingGroup(t, ctx, admin, f.Tenant)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	newFleet := "PATCHED-" + uuid.NewString()[:8]
	t.Run("every field sent is written", func(t *testing.T) {
		written := patchedUnit(t, h, f.Horse.String(), f.Tenant.String(), controller.String(),
			`{"registration":"CA 123-456","description":"Long haul horse","bodyType":"TAUTLINER",`+
				`"unitDescriptor":"Horse A","homeDepotId":"`+depotID.String()+`",`+
				`"operatingGroupId":"`+groupID.String()+`"}`)
		require.NotNil(t, written.Registration)
		require.Equal(t, "CA 123-456", *written.Registration)
		require.NotNil(t, written.Description)
		require.Equal(t, "Long haul horse", *written.Description)
		require.NotNil(t, written.BodyType)
		require.Equal(t, "TAUTLINER", *written.BodyType)
		require.NotNil(t, written.UnitDescriptor)
		require.Equal(t, "Horse A", *written.UnitDescriptor)
		require.NotNil(t, written.HomeDepotID)
		require.Equal(t, depotID.String(), *written.HomeDepotID)
		require.NotNil(t, written.OperatingGroupID)
		require.Equal(t, groupID.String(), *written.OperatingGroupID)
		require.Len(t, written.Positions, 3, "the PATCH answers with the unit read's own body")
	})

	t.Run("a field left out keeps its value", func(t *testing.T) {
		kept := patchedUnit(t, h, f.Horse.String(), f.Tenant.String(), controller.String(),
			`{"fleetNumber":"`+newFleet+`"}`)
		require.Equal(t, newFleet, kept.FleetNumber)
		require.NotNil(t, kept.Description)
		require.Equal(t, "Long haul horse", *kept.Description, "an absent key leaves its column alone")
		require.NotNil(t, kept.BodyType)
		require.Equal(t, "TAUTLINER", *kept.BodyType)
		require.NotNil(t, kept.HomeDepotID)
		require.Equal(t, depotID.String(), *kept.HomeDepotID)
		require.NotNil(t, kept.OperatingGroupID)
		require.Equal(t, groupID.String(), *kept.OperatingGroupID)
	})

	t.Run("null keeps an id", func(t *testing.T) {
		kept := patchedUnit(t, h, f.Horse.String(), f.Tenant.String(), controller.String(),
			`{"homeDepotId":null,"operatingGroupId":null}`)
		require.Equal(t, new(depotID.String()), kept.HomeDepotID)
		require.Equal(t, new(groupID.String()), kept.OperatingGroupID)
	})

	t.Run("an empty string clears an id and nothing else", func(t *testing.T) {
		cleared := patchedUnit(t, h, f.Horse.String(), f.Tenant.String(), controller.String(),
			`{"homeDepotId":"","operatingGroupId":""}`)
		require.Nil(t, cleared.HomeDepotID, "an empty string clears a nullable id")
		require.Nil(t, cleared.OperatingGroupID)
		require.NotNil(t, cleared.Description)
		require.Equal(t, "Long haul horse", *cleared.Description, "clearing one field changes no other")
		require.Equal(t, newFleet, cleared.FleetNumber)
	})

	for _, tc := range []struct {
		key    string
		stored func(unitBody) *string
	}{
		{"registration", func(u unitBody) *string { return u.Registration }},
		{"description", func(u unitBody) *string { return u.Description }},
		{"bodyType", func(u unitBody) *string { return u.BodyType }},
		{"unitDescriptor", func(u unitBody) *string { return u.UnitDescriptor }},
	} {
		for _, blank := range []string{"", "   "} {
			t.Run(fmt.Sprintf("%q clears %s", blank, tc.key), func(t *testing.T) {
				filled := patchedUnit(t, h, f.Horse.String(), f.Tenant.String(), controller.String(),
					`{"`+tc.key+`":"filled"}`)
				require.NotNil(t, tc.stored(filled))
				cleared := patchedUnit(t, h, f.Horse.String(), f.Tenant.String(), controller.String(),
					`{"`+tc.key+`":"`+blank+`"}`)
				require.Nil(t, tc.stored(cleared))
				require.Equal(t, newFleet, cleared.FleetNumber)
			})
		}
	}

	for _, blank := range []string{"", "   "} {
		t.Run(fmt.Sprintf("%q is refused as a fleet number", blank), func(t *testing.T) {
			rec := editUnit(t, h, f.Horse.String(), f.Tenant.String(), controller.String(),
				`{"fleetNumber":"`+blank+`","description":"not written"}`)
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			after := patchedUnit(t, h, f.Horse.String(), f.Tenant.String(), controller.String(), `{}`)
			require.Equal(t, newFleet, after.FleetNumber)
			require.Nil(t, after.Description)
		})
	}

	t.Run("another tenant's group is refused", func(t *testing.T) {
		tenantB, _ := plantTenant(t, ctx, admin, "patch-fields-b")
		groupB := plantOperatingGroup(t, ctx, admin, tenantB)
		crossTenant := editUnit(t, h, f.Horse.String(), f.Tenant.String(), controller.String(),
			`{"operatingGroupId":"`+groupB.String()+`"}`)
		require.Equal(t, http.StatusUnprocessableEntity, crossTenant.Code, crossTenant.Body.String())
		var crossRef refusalBody
		require.NoError(t, json.Unmarshal(crossTenant.Body.Bytes(), &crossRef))
		require.Equal(t, "invalid_submission", crossRef.Code)
		var groupAfter *uuid.UUID
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT operating_group_id FROM app.vehicle WHERE id = $1`, f.Horse).Scan(&groupAfter))
		require.Nil(t, groupAfter, "a refused edit leaves the column as it stood")
	})
}

func TestATechnicianReadsAUnitAndMayNotEditIt(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "patch-technician")
	home := plantDepotWithVehicle(t, ctx, admin, tenantID)
	technician := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)
	joinDepot(t, ctx, admin, tenantID, technician, home.Depot)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	require.Equal(t, http.StatusOK,
		get(t, h, "/api/vehicles/"+home.Vehicle.String(), tenantID.String(), technician.String()).Code)
	require.Equal(t, http.StatusForbidden,
		editUnit(t, h, home.Vehicle.String(), tenantID.String(), technician.String(),
			`{"description":"a technician may not edit this"}`).Code)
}

func TestPatchUnitStoresAnIDInAFormTheCastDoesNotRead(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "patch-id-forms")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	depotID, _ := plantDepotOfType(t, ctx, admin, f.Tenant, "DEPOT")
	groupID := plantOperatingGroup(t, ctx, admin, f.Tenant)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	for _, form := range []string{"urn:uuid:%s", "URN:UUID:%s", "[%s]", "x%sy"} {
		for _, tc := range []struct {
			key    string
			id     uuid.UUID
			stored func(unitBody) *string
		}{
			{"homeDepotId", depotID, func(u unitBody) *string { return u.HomeDepotID }},
			{"operatingGroupId", groupID, func(u unitBody) *string { return u.OperatingGroupID }},
		} {
			sent := fmt.Sprintf(form, tc.id)
			t.Run(tc.key+" "+sent, func(t *testing.T) {
				_, err := admin.Exec(ctx,
					`UPDATE app.vehicle SET home_depot_id = NULL, operating_group_id = NULL WHERE id = $1`, f.Horse)
				require.NoError(t, err)
				written := patchedUnit(t, h, f.Horse.String(), f.Tenant.String(), controller.String(),
					`{"`+tc.key+`":"`+sent+`"}`)
				require.NotNil(t, tc.stored(written))
				require.Equal(t, tc.id.String(), *tc.stored(written))
			})
		}
	}
}

func TestPatchUnitRefusesAConfigurationOrAKind(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "patch-refuses")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	var configBefore uuid.UUID
	var kindBefore string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT configuration_id, unit_kind::text FROM app.vehicle WHERE id = $1`, f.Horse,
	).Scan(&configBefore, &kindBefore))

	for _, tc := range []struct{ key, value string }{
		{"configurationId", uuid.NewString()},
		{"unitKind", "TRAILER"},
		{"configuration_id", uuid.NewString()},
		{"unit_kind", "TRAILER"},
	} {
		t.Run(tc.key, func(t *testing.T) {
			rec := patch(t, h, "/api/vehicles/"+f.Horse.String(), f.Tenant.String(), controller.String(),
				`{"`+tc.key+`":"`+tc.value+`"}`)
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, "invalid_submission", ref.Code)
			require.Contains(t, ref.Message, tc.key, "the refusal names the field the caller sent")
			require.NotContains(t, ref.Message, "app.vehicle",
				"a decoder refusal names no schema object (ADR-0013)")
		})
	}

	t.Run("no refusal moved either", func(t *testing.T) {
		var configAfter uuid.UUID
		var kindAfter string
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT configuration_id, unit_kind::text FROM app.vehicle WHERE id = $1`, f.Horse,
		).Scan(&configAfter, &kindAfter))
		require.Equal(t, configBefore, configAfter, "a refused PATCH moves no configuration")
		require.Equal(t, kindBefore, kindAfter)
	})
}

func TestPatchUnitRefusesAMalformedBody(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "patch-malformed")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	for _, tc := range []struct{ name, body string }{
		{"a second value after the first", `{"description":"first"}{"configurationId":"smuggled"}`},
		{"a literal null", `null`},
		{"a trailing closing brace", `{"description":"x"}}`},
		{"a trailing closing bracket", `{"description":"x"}]`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := patch(t, h, "/api/vehicles/"+f.Horse.String(), f.Tenant.String(), controller.String(), tc.body)
			require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, "malformed_json", ref.Code)
		})
	}
	t.Run("no refusal wrote what it did read", func(t *testing.T) {
		var description *string
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT description FROM app.vehicle WHERE id = $1`, f.Horse).Scan(&description))
		require.Nil(t, description, "a malformed body lands none of the values it did parse")
	})

	t.Run("white space after the body is accepted", func(t *testing.T) {
		rec := patch(t, h, "/api/vehicles/"+f.Horse.String(), f.Tenant.String(), controller.String(),
			"{\"description\":\"still editable\",\"seen\":{\"description\":\"\"}}  \n")
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	})
}

func TestPatchUnitReplacesTags(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "patch-tags")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	countTag := func(name string) int {
		var n int
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT count(*) FROM app.vehicle_tag WHERE tenant_id = $1 AND name = $2`, f.Tenant, name,
		).Scan(&n))
		return n
	}

	countUpdates := func() int {
		var n int
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT count(*) FROM app.audit_log
			  WHERE entity_type = 'vehicle' AND entity_id = $1 AND action = 'UPDATE'`, f.Horse,
		).Scan(&n))
		return n
	}
	countMapEntries := func(unit uuid.UUID, action string) int {
		var n int
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT count(*) FROM app.audit_log
			  WHERE tenant_id = $1 AND entity_type = 'vehicle_tag_map'
			    AND entity_id = $2 AND action = $3`, f.Tenant, unit, action,
		).Scan(&n))
		return n
	}
	countTagEntries := func() int {
		var n int
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT count(*) FROM app.audit_log
			  WHERE tenant_id = $1 AND entity_type = 'vehicle_tag'`, f.Tenant,
		).Scan(&n))
		return n
	}
	updatesBeforeTagsOnly := countUpdates()

	set := patchedUnit(t, h, f.Horse.String(), f.Tenant.String(), controller.String(),
		`{"tags":["LONG HAUL","REEFER"]}`)
	require.ElementsMatch(t, []string{"LONG HAUL", "REEFER"}, set.Tags)
	require.Equal(t, updatesBeforeTagsOnly, countUpdates(),
		"a tags-only edit touches no column app.audit_row_change compares, so it writes no vehicle audit row")
	require.Equal(t, 2, countMapEntries(f.Horse, "INSERT"), "two links added, two entries under the unit")
	require.Equal(t, 2, countTagEntries(), "two new names, two vehicle_tag entries")

	shared := patchedUnit(t, h, f.Trailer.String(), f.Tenant.String(), controller.String(),
		`{"tags":["REEFER"]}`)
	require.Equal(t, []string{"REEFER"}, shared.Tags)
	require.Equal(t, 1, countTag("REEFER"), "a tag name is created once per tenant, not once per unit")
	require.Equal(t, 1, countMapEntries(f.Trailer, "INSERT"), "one link added to the second unit")
	require.Equal(t, 2, countTagEntries(),
		"a reused name inserts no vehicle_tag row, so it files no entry")
	var unstamped bool
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT updated_at IS NULL FROM app.vehicle_tag WHERE tenant_id = $1 AND name = 'REEFER'`, f.Tenant,
	).Scan(&unstamped))
	require.True(t, unstamped, "a reused name updates nothing, so the shared tag is never stamped")

	narrowed := patchedUnit(t, h, f.Horse.String(), f.Tenant.String(), controller.String(),
		`{"tags":["REEFER"]}`)
	require.Equal(t, []string{"REEFER"}, narrowed.Tags, "the tag that the box no longer holds goes")
	require.Equal(t, 1, countMapEntries(f.Horse, "DELETE"), "narrowing removes one link: one DELETE entry")
	require.Equal(t, 2, countMapEntries(f.Horse, "INSERT"), "the link the unit keeps is not deleted and added again")

	var longHaul, removed uuid.UUID
	var afterIsNull bool
	var removedBy *uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT id FROM app.vehicle_tag WHERE tenant_id = $1 AND name = 'LONG HAUL'`, f.Tenant,
	).Scan(&longHaul))
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT (before->>'tag_id')::uuid, after IS NULL, actor_id
		   FROM app.audit_log
		  WHERE tenant_id = $1 AND entity_type = 'vehicle_tag_map'
		    AND entity_id = $2 AND action = 'DELETE'`, f.Tenant, f.Horse,
	).Scan(&removed, &afterIsNull, &removedBy))
	require.Equal(t, longHaul, removed, "the entry records the link it removed")
	require.True(t, afterIsNull, "a removed link has no after")
	require.NotNil(t, removedBy, "the removal recorded no actor")
	require.Equal(t, controller, *removedBy)

	blank := editUnit(t, h, f.Horse.String(), f.Tenant.String(), controller.String(),
		`{"tags":["LONG HAUL","  "]}`)
	require.Equal(t, http.StatusUnprocessableEntity, blank.Code, blank.Body.String())
	var blankRef refusalBody
	require.NoError(t, json.Unmarshal(blank.Body.Bytes(), &blankRef))
	require.Equal(t, "invalid_submission", blankRef.Code)
	require.Contains(t, blankRef.Message, "tags")

	afterBlank := get(t, h, "/api/vehicles/"+f.Horse.String(), f.Tenant.String(), controller.String())
	require.Equal(t, http.StatusOK, afterBlank.Code, afterBlank.Body.String())
	var afterBlankBody unitBody
	require.NoError(t, json.Unmarshal(afterBlank.Body.Bytes(), &afterBlankBody))
	require.Equal(t, []string{"REEFER"}, afterBlankBody.Tags, "a refused edit changes no tag")

	deduped := patchedUnit(t, h, f.Horse.String(), f.Tenant.String(), controller.String(),
		`{"tags":["REEFER","REEFER"]}`)
	require.Equal(t, []string{"REEFER"}, deduped.Tags)
	require.Equal(t, 1, countMapEntries(f.Horse, "DELETE"), "resending the unit's own set files no removal")
	require.Equal(t, 2, countMapEntries(f.Horse, "INSERT"), "resending the unit's own set files no addition")

	untouched := patchedUnit(t, h, f.Horse.String(), f.Tenant.String(), controller.String(),
		`{"description":"tags untouched"}`)
	require.Equal(t, []string{"REEFER"}, untouched.Tags)

	emptied := patchedUnit(t, h, f.Horse.String(), f.Tenant.String(), controller.String(),
		`{"tags":[]}`)
	require.Empty(t, emptied.Tags, "an empty array clears the set")
	require.Equal(t, 2, countMapEntries(f.Horse, "DELETE"), "clearing the set files the last link's removal")

	stillTagged := get(t, h, "/api/vehicles/"+f.Trailer.String(), f.Tenant.String(), controller.String())
	require.Equal(t, http.StatusOK, stillTagged.Code, stillTagged.Body.String())
	var otherBody unitBody
	require.NoError(t, json.Unmarshal(stillTagged.Body.Bytes(), &otherBody))
	require.Equal(t, []string{"REEFER"}, otherBody.Tags,
		"one unit's clear must not strip the name from another unit")
	require.Equal(t, 1, countTag("REEFER"), "the tag name itself is never deleted by an edit")
}

func TestPatchUnitCapsTagCount(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "patch-tagcap")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	names := func(n int) string {
		out := make([]string, 0, n)
		for i := range n {
			out = append(out, fmt.Sprintf("TAG-%02d", i))
		}
		encoded, err := json.Marshal(map[string][]string{"tags": out})
		require.NoError(t, err)
		return string(encoded)
	}

	atCap := patchedUnit(t, h, f.Horse.String(), f.Tenant.String(), controller.String(), names(50))
	require.Len(t, atCap.Tags, 50, "the cap is inclusive; fifty tags land whole")

	over := editUnit(t, h, f.Horse.String(), f.Tenant.String(), controller.String(), names(51))
	require.Equal(t, http.StatusUnprocessableEntity, over.Code, over.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(over.Body.Bytes(), &ref))
	require.Equal(t, "invalid_submission", ref.Code)
	require.Contains(t, ref.Message, "50", "the refusal names the cap it enforced")
	require.Contains(t, ref.Message, "tags")

	after := get(t, h, "/api/vehicles/"+f.Horse.String(), f.Tenant.String(), controller.String())
	require.Equal(t, http.StatusOK, after.Code, after.Body.String())
	var afterBody unitBody
	require.NoError(t, json.Unmarshal(after.Body.Bytes(), &afterBody))
	require.Len(t, afterBody.Tags, 50)
}

func TestAFleetNumberIsUniqueWithinOneTenant(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "patch-conflict")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	var taken, mineBefore string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT fleet_number FROM app.vehicle WHERE id = $1`, f.Trailer).Scan(&taken))
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT fleet_number FROM app.vehicle WHERE id = $1`, f.Horse).Scan(&mineBefore))

	t.Run("another unit's number is a conflict and nothing is written", func(t *testing.T) {
		rec := editUnit(t, h, f.Horse.String(), f.Tenant.String(), controller.String(),
			`{"fleetNumber":"`+taken+`","description":"landed anyway?"}`)
		require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
		var ref refusalBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
		require.Equal(t, "fleet_number_taken", ref.Code)

		var mineAfter string
		var description *string
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT fleet_number, description FROM app.vehicle WHERE id = $1`, f.Horse,
		).Scan(&mineAfter, &description))
		require.Equal(t, mineBefore, mineAfter)
		require.Nil(t, description, "a refused edit lands none of its fields")
	})

	t.Run("another tenant may hold the same number", func(t *testing.T) {
		b := plantUnitFixture(t, ctx, admin, "patch-conflict-b")
		controllerB := plantUser(t, ctx, admin, b.Tenant, auth.RoleController)
		require.Equal(t, taken,
			patchedUnit(t, h, b.Horse.String(), b.Tenant.String(), controllerB.String(),
				`{"fleetNumber":"`+taken+`"}`).FleetNumber)
	})
}

func TestPatchUnitAuditsTheChange(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "patch-audit")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	countUpdates := func() int {
		var n int
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT count(*) FROM app.audit_log
			  WHERE entity_type = 'vehicle' AND entity_id = $1 AND action = 'UPDATE'`, f.Horse,
		).Scan(&n))
		return n
	}
	require.Zero(t, countUpdates(), "no edit has happened yet")

	patchedUnit(t, h, f.Horse.String(), f.Tenant.String(), controller.String(),
		`{"description":"audited edit"}`)
	require.Equal(t, 1, countUpdates(), "one edit writes exactly one audit row")

	var actorID, tenantOnRow uuid.UUID
	var afterDescription string
	var beforeDescription, source, session *string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT actor_id, tenant_id, after->>'description', before->>'description',
		        host(source_ip), session_id
		   FROM app.audit_log
		  WHERE entity_type = 'vehicle' AND entity_id = $1 AND action = 'UPDATE'
		  ORDER BY at DESC, id DESC LIMIT 1`, f.Horse,
	).Scan(&actorID, &tenantOnRow, &afterDescription, &beforeDescription, &source, &session))
	require.Equal(t, controller, actorID, "the acting user is the one the actor transaction bound")
	require.Equal(t, f.Tenant, tenantOnRow)
	require.Equal(t, "audited edit", afterDescription)
	require.Nil(t, beforeDescription, "the row before the edit carried no description")
	require.NotNil(t, source, "the audited edit recorded no address")
	require.Equal(t, "192.0.2.1", *source, "httptest's RemoteAddr, with no forwarded header")
	require.Nil(t, session, "a dev header request carries no session")
}

func TestWriteAimedAtAnotherTenantIsRefused_VehicleTag(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	a := plantUnitFixture(t, ctx, admin, "tagmap-withcheck-a")
	b := plantUnitFixture(t, ctx, admin, "tagmap-withcheck-b")
	userA := plantUser(t, ctx, admin, a.Tenant, auth.RoleController)

	var tagB uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.vehicle_tag (tenant_id, name) VALUES ($1, $2) RETURNING id`,
		b.Tenant, "SMUGGLED-"+uuid.NewString()[:8],
	).Scan(&tagB))

	err := s.InActorTx(ctx, store.ActorKey{TenantID: a.Tenant, UserID: userA}, func(tx pgx.Tx, _ auth.Actor) error {
		_, err := tx.Exec(ctx,
			`INSERT INTO app.vehicle_tag_map (tenant_id, vehicle_id, tag_id) VALUES ($1, $2, $3)`,
			b.Tenant, b.Horse, tagB)
		return err
	})
	require.Error(t, err, "a tag map row aimed at another tenant was accepted")
	requireRowPolicyRefusal(t, err, "vehicle_tag_map")

	var landed int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.vehicle_tag_map WHERE tag_id = $1`, tagB).Scan(&landed))
	require.Zero(t, landed)
}

func setUnitStatus(t *testing.T, h http.Handler, tenantID, actor, vehicleID uuid.UUID, body string) *httptest.ResponseRecorder {
	t.Helper()
	return post(t, h, "/api/vehicles/"+vehicleID.String()+"/status", tenantID.String(), actor.String(), body)
}

func statusRefusal(t *testing.T, h http.Handler, tenantID, actor, vehicleID uuid.UUID, body string) string {
	t.Helper()
	rec := setUnitStatus(t, h, tenantID, actor, vehicleID, body)
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "TY016", ref.Code)
	return ref.Message
}

func TestAParkedUnitIsIssuedNoTasks(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "status-tasks")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	driver := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	var rig uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.combination (tenant_id, motive_vehicle_id, effective_from)
		 VALUES ($1, $2, now() - interval '1 hour') RETURNING id`, f.Tenant, f.Horse).Scan(&rig))
	_, err := admin.Exec(ctx,
		`INSERT INTO app.combination_member (tenant_id, combination_id, vehicle_id, sequence)
		 VALUES ($1, $2, $3, 1), ($1, $2, $4, 2)`, f.Tenant, rig, f.Horse, f.Trailer)
	require.NoError(t, err)
	plantTrip(t, ctx, admin, f.Tenant, f.Horse, driver)
	for _, vehicleID := range []uuid.UUID{f.Horse, f.Trailer} {
		_, err := admin.Exec(ctx,
			`INSERT INTO app.inspection_schedule (tenant_id, vehicle_id, interval_days, active)
			 VALUES ($1, $2, 1, true)`, f.Tenant, vehicleID)
		require.NoError(t, err)
	}
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	// The function relies on row-level security to stay in one tenant, so the
	// superuser connection would issue tasks for every tenant.
	generate := func(offsetDays int) int {
		t.Helper()
		var n int
		require.NoError(t, s.InActorTx(ctx, store.ActorKey{TenantID: f.Tenant, UserID: controller}, func(tx pgx.Tx, _ auth.Actor) error {
			return tx.QueryRow(ctx,
				`SELECT app.generate_inspection_tasks(current_date + $1::int)`, offsetDays).Scan(&n)
		}))
		return n
	}
	myTaskVehicles := func() []string {
		t.Helper()
		rec := get(t, h, "/api/my/tasks", f.Tenant.String(), driver.String())
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var tasks []struct {
			VehicleID string `json:"vehicleId"`
		}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &tasks))
		out := []string{}
		for _, task := range tasks {
			out = append(out, task.VehicleID)
		}
		return out
	}

	require.Equal(t, 2, generate(0), "both units are ACTIVE and scheduled")
	require.ElementsMatch(t, []string{f.Horse.String(), f.Trailer.String()}, myTaskVehicles())

	parked := setUnitStatus(t, h, f.Tenant, controller, f.Horse, `{"status":"PARKED"}`)
	require.Equal(t, http.StatusNoContent, parked.Code, parked.Body.String())

	_, err = admin.Exec(ctx,
		`UPDATE app.inspection_task SET state = 'CANCELLED', cancelled_reason = 'fixture reset'
		  WHERE tenant_id = $1 AND state = 'OPEN'`, f.Tenant)
	require.NoError(t, err)
	require.Empty(t, myTaskVehicles(), "the planted tasks are out of the way")

	require.Equal(t, 1, generate(3), "the parked unit is skipped; the ACTIVE one is not")
	require.Equal(t, []string{f.Trailer.String()}, myTaskVehicles(),
		"FR-VEH-006: a parked unit stops being issued tasks, and only that unit does")
}

func TestSetUnitStatusRefusesNoChangeAndAStatusItDoesNotKnow(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "status-shape")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	parked := setUnitStatus(t, h, f.Tenant, controller, f.Horse, `{"status":"PARKED"}`)
	require.Equal(t, http.StatusNoContent, parked.Code, parked.Body.String())

	t.Run("the status it already has", func(t *testing.T) {
		require.Contains(t, statusRefusal(t, h, f.Tenant, controller, f.Horse, `{"status":"PARKED"}`), "already PARKED",
			"a no-op transition would put a row in the audit log claiming a change that did not happen")
	})
	for _, tc := range []struct{ name, body, code, message string }{
		{"a status outside the enum", `{"status":"SIDEWAYS"}`, "invalid_submission",
			"the submission was refused as invalid"},
		{"a blank status", `{"status":""}`, "invalid_submission", "status is required"},
		{"no status at all", `{}`, "invalid_submission", "status is required"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := setUnitStatus(t, h, f.Tenant, controller, f.Horse, tc.body)
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, tc.code, ref.Code)
			require.Equal(t, tc.message, ref.Message)
		})
	}
	t.Run("no refusal moved the status", func(t *testing.T) {
		var parkedStill string
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT status::text FROM app.vehicle WHERE id = $1`, f.Horse).Scan(&parkedStill))
		require.Equal(t, "PARKED", parkedStill, "a refused shape moves no status")
	})
}

func TestDisposingAUnitNeedsItsTyresOffAndAReasonAndIsFinal(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "status-dispose")
	plantRemovalReasons(t, ctx, admin, f.Tenant, "WORN")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	tyreID := plantTyre(t, ctx, admin, f.Tenant, "STATUS-TYRE-"+uuid.NewString()[:8], nil)
	fitmentID := fitTyreViaActor(t, ctx, s, f.Tenant, controller, tyreID, f.Trailer, f.LeftPos, "9.0", "MARK_OUTBOARD", nil)

	t.Run("a unit with a fitted tyre stays as it is", func(t *testing.T) {
		require.Contains(t, statusRefusal(t, h, f.Tenant, controller, f.Trailer, `{"status":"DISPOSED","reason":"sold at auction"}`),
			"still has fitted tyres")
		var statusNow string
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT status::text FROM app.vehicle WHERE id = $1`, f.Trailer).Scan(&statusNow))
		require.Equal(t, "ACTIVE", statusNow, "a refused transition moves nothing")
	})

	removeTyreViaActor(t, ctx, s, f.Tenant, controller, fitmentID, "WORN", "4.0", nil)
	t.Run("a disposal with no reason is refused", func(t *testing.T) {
		require.Contains(t, statusRefusal(t, h, f.Tenant, controller, f.Trailer, `{"status":"DISPOSED"}`), "records the reason",
			"a disposal states why the unit left the fleet")
	})
	t.Run("a disposed unit never comes back", func(t *testing.T) {
		disposed := setUnitStatus(t, h, f.Tenant, controller, f.Trailer, `{"status":"DISPOSED","reason":"sold at auction"}`)
		require.Equal(t, http.StatusNoContent, disposed.Code, disposed.Body.String())
		require.Contains(t, statusRefusal(t, h, f.Tenant, controller, f.Trailer, `{"status":"ACTIVE"}`), "that is where a unit",
			"DISPOSED is terminal")
	})
}

func TestSetUnitStatusIsCapabilityGated(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "status-gate")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	for _, role := range []auth.Role{auth.RoleDriver, auth.RoleTechnician} {
		t.Run(string(role), func(t *testing.T) {
			actor := plantUser(t, ctx, admin, f.Tenant, role)
			require.Equal(t, http.StatusForbidden,
				setUnitStatus(t, h, f.Tenant, actor, f.Horse, `{"status":"PARKED"}`).Code)
		})
	}
}

func TestSetUnitStatusRefusesAReasonOver200Characters(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "status-reason-cap")
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	long := strings.Repeat("x", 201)
	rec := post(t, h, "/api/vehicles/"+uuid.NewString()+"/status", tenantID.String(), driver.String(),
		fmt.Sprintf(`{"status":"DISPOSED","reason":%q}`, long))
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "invalid_submission", ref.Code)
	require.Contains(t, ref.Message, "reason", "the refusal names the field the caller sent")
}

func TestUnitStatusCrossTenantIsInvisible(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	a := plantUnitFixture(t, ctx, admin, "status-xten-a")
	controllerA := plantUser(t, ctx, admin, a.Tenant, auth.RoleController)
	b := plantUnitFixture(t, ctx, admin, "status-xten-b")
	controllerB := plantUser(t, ctx, admin, b.Tenant, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := post(t, h, "/api/vehicles/"+a.Horse.String()+"/status", b.Tenant.String(), controllerB.String(),
		`{"status":"PARKED"}`)
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code,
		"tenant B reached tenant A's unit: RLS leaked it (got %s)", rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "TY012", ref.Code)
	require.Equal(t, "no such unit in this fleet", ref.Message)

	var statusNow string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT status::text FROM app.vehicle WHERE id = $1`, a.Horse).Scan(&statusNow))
	require.Equal(t, "ACTIVE", statusNow)

	own := post(t, h, "/api/vehicles/"+a.Horse.String()+"/status", a.Tenant.String(), controllerA.String(),
		`{"status":"PARKED"}`)
	require.Equal(t, http.StatusNoContent, own.Code, own.Body.String())
}

func TestUnitByIDSurfaceIsDepotScoped(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "unit-depot")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	technician := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	mineUnit := plantDepotWithVehicle(t, ctx, admin, tenantID)
	joinDepot(t, ctx, admin, tenantID, manager, mineUnit.Depot)
	joinDepot(t, ctx, admin, tenantID, technician, mineUnit.Depot)
	elsewhereUnit := plantDepotWithVehicle(t, ctx, admin, tenantID)

	mine, elsewhere := mineUnit.Vehicle, elsewhereUnit.Vehicle

	var configID, posID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT configuration_id FROM app.vehicle WHERE id = $1`, elsewhere).Scan(&configID))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.position (tenant_id, configuration_id, code, sequence, axle_number, axle_class, side, slot, is_spare)
		 VALUES ($1, $2, '1L', 1, 1, 'STEER'::app.axle_class, 'LEFT'::app.side, 'SINGLE'::app.fitment_slot, false)
		 RETURNING id`, tenantID, configID).Scan(&posID))
	tyreID := plantTyre(t, ctx, admin, tenantID, "DEP-"+uuid.NewString()[:8], nil)
	_, err := admin.Exec(ctx,
		`INSERT INTO app.fitment (tenant_id, tyre_id, vehicle_id, position_id, fitted_at, fitted_odometer)
		 VALUES ($1, $2, $3, $4, now() - interval '1 day', 1000)`, tenantID, tyreID, elsewhere, posID)
	require.NoError(t, err)
	_, err = admin.Exec(ctx,
		`INSERT INTO app.inspection_task (tenant_id, vehicle_id, due_at, state)
		 VALUES ($1, $2, now() + interval '1 day', 'OPEN')`, tenantID, elsewhere)
	require.NoError(t, err)

	tn, mgr, ctl := tenantID.String(), manager.String(), controller.String()
	path := func(id uuid.UUID, suffix string) string { return "/api/vehicles/" + id.String() + suffix }

	require.Equal(t, http.StatusOK, get(t, h, path(mine, ""), tn, mgr).Code)
	notFound := get(t, h, path(elsewhere, ""), tn, mgr)
	require.Equal(t, http.StatusNotFound, notFound.Code, notFound.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(notFound.Body.Bytes(), &ref))
	require.Equal(t, "not_found", ref.Code)
	require.Equal(t, http.StatusNotFound, get(t, h, path(elsewhere, ""), tn, technician.String()).Code,
		"a technician is depot-scoped too (FR-AUT-006)")
	require.Equal(t, http.StatusOK, get(t, h, path(elsewhere, ""), tn, ctl).Code,
		"a controller reads the whole tenant (FR-AUT-007)")

	for _, suffix := range []string{"/fitments", "/inspection-tasks"} {
		t.Run("list"+suffix, func(t *testing.T) {
			for _, actor := range []string{mgr, technician.String()} {
				rec := get(t, h, path(elsewhere, suffix), tn, actor)
				require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
				require.JSONEq(t, `[]`, rec.Body.String(), "narrowed, not refused")
			}
			var rows []json.RawMessage
			require.NoError(t, json.Unmarshal(get(t, h, path(elsewhere, suffix), tn, ctl).Body.Bytes(), &rows))
			require.Len(t, rows, 1, "the control row the controller must see")
		})
	}

	require.Equal(t, http.StatusOK, editUnit(t, h, mine.String(), tn, mgr, `{"description":"mine"}`).Code)
	rec := patch(t, h, path(elsewhere, ""), tn, mgr, `{"description":"reached","seen":{"description":""}}`)
	require.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
	var desc *string
	require.NoError(t, admin.QueryRow(ctx, `SELECT description FROM app.vehicle WHERE id = $1`, elsewhere).Scan(&desc))
	require.Nil(t, desc, "the refused PATCH must not have written")

	require.Equal(t, http.StatusNoContent, post(t, h, path(mine, "/status"), tn, mgr, `{"status":"PARKED"}`).Code)
	rec = post(t, h, path(elsewhere, "/status"), tn, mgr, `{"status":"PARKED"}`)
	require.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
	var status string
	require.NoError(t, admin.QueryRow(ctx, `SELECT status::text FROM app.vehicle WHERE id = $1`, elsewhere).Scan(&status))
	require.Equal(t, "ACTIVE", status, "the refused status change must not have written")

	require.Equal(t, http.StatusOK, editUnit(t, h, elsewhere.String(), tn, ctl, `{"description":"reached"}`).Code)
}

func TestPatchUnitRefusesAHomeDepotChangeFromADepotActor(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "patch-depot-scope")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	mineUnit := plantDepotWithVehicle(t, ctx, admin, tenantID)
	otherDepot := plantDepotWithVehicle(t, ctx, admin, tenantID).Depot

	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	joinDepot(t, ctx, admin, tenantID, manager, mineUnit.Depot)
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	mine := mineUnit.Vehicle

	homeDepot := func() uuid.UUID {
		var id uuid.UUID
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT home_depot_id FROM app.vehicle WHERE id = $1`, mine).Scan(&id))
		return id
	}

	rec := editUnit(t, h, mine.String(), tenantID.String(), manager.String(),
		`{"homeDepotId":"`+otherDepot.String()+`"}`)
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "forbidden", ref.Code)
	require.Contains(t, ref.Message, "whole fleet")
	require.Equal(t, mineUnit.Depot, homeDepot())

	rec = editUnit(t, h, mine.String(), tenantID.String(), manager.String(),
		`{"homeDepotId":""}`)
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "forbidden", ref.Code)
	require.Equal(t, mineUnit.Depot, homeDepot())

	rec = editUnit(t, h, mine.String(), tenantID.String(), manager.String(),
		`{"description":"still mine"}`)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	rec = editUnit(t, h, mine.String(), tenantID.String(), controller.String(),
		`{"homeDepotId":"`+otherDepot.String()+`"}`)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Equal(t, otherDepot, homeDepot())
}
