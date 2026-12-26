package httpapi_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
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
)

func plantUnitFixture(t *testing.T, ctx context.Context, admin *pgx.Conn, label string) (tenantID, mine, other, leftPos, rightPos, sparePos uuid.UUID) {
	t.Helper()
	tenantID, _ = plantTenant(t, ctx, admin, label)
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
	).Scan(&leftPos))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.position
		   (tenant_id, configuration_id, code, sequence, axle_number, axle_class, side, slot, is_spare)
		 VALUES ($1, $2, '1R', 2, 1, 'STEER'::app.axle_class, 'RIGHT'::app.side, 'SINGLE'::app.fitment_slot, false)
		 RETURNING id`,
		tenantID, configID,
	).Scan(&rightPos))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.position (tenant_id, configuration_id, code, sequence, axle_class, is_spare)
		 VALUES ($1, $2, 'SP1', 3, 'SPARE'::app.axle_class, true) RETURNING id`,
		tenantID, configID,
	).Scan(&sparePos))

	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, unit_kind)
		 VALUES ($1, $2, $3, 'HORSE'::app.unit_kind) RETURNING id`,
		tenantID, "UNIT-MINE-"+suffix, configID,
	).Scan(&mine))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, unit_kind)
		 VALUES ($1, $2, $3, 'TRAILER'::app.unit_kind) RETURNING id`,
		tenantID, "UNIT-OTHER-"+suffix, configID,
	).Scan(&other))

	return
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
	var fitmentID uuid.UUID
	require.NoError(t, s.InActorTx(ctx, store.ActorKey{TenantID: tenantID, UserID: actorID}, func(tx pgx.Tx, _ auth.Actor) error {
		return tx.QueryRow(ctx,
			`SELECT fitment_id FROM app.fit_tyre($1, $2, $3, $4::numeric, $5::app.mount_orientation, $6)`,
			tyreID, vehicleID, positionID, treadMm, orientation, odometer,
		).Scan(&fitmentID)
	}))
	return fitmentID
}

func fitTyreAtViaActor(t *testing.T, ctx context.Context, s *store.Store, tenantID, actorID, tyreID, vehicleID, positionID uuid.UUID, treadMm, orientation string, odometer *int64, occurredAt time.Time, reason string) uuid.UUID {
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
			InspectionID     string    `json:"inspectionId"`
			ReadingID        string    `json:"readingId"`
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

func TestGetUnitCarriesPositionsAndCurrentFitments(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, mine, other, leftPos, _, _ := plantUnitFixture(t, ctx, admin, "unit-fitments")
	plantRemovalReasons(t, ctx, admin, tenantID, "WORN", "DAMAGED")
	_, err := admin.Exec(ctx,
		`INSERT INTO app.configuration (tenant_id, key, value, effective_from)
		 VALUES ($1, 'removal_reason_labels', '{"WORN": "Worn out"}'::jsonb, '-infinity')`,
		tenantID)
	require.NoError(t, err)
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	mineTyre := plantTyre(t, ctx, admin, tenantID, "UNIT-TYRE-MINE", nil)
	otherTyre := plantTyre(t, ctx, admin, tenantID, "UNIT-TYRE-OTHER", nil)
	fitTyreViaActor(t, ctx, s, tenantID, controller, mineTyre, mine, leftPos, "9.5", "MARK_OUTBOARD", int64Ptr(40000))
	fitTyreViaActor(t, ctx, s, tenantID, controller, otherTyre, other, leftPos, "8.0", "MARK_INBOARD", nil)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := get(t, h, "/api/vehicles/"+mine.String(), tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	var body unitBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))

	require.Equal(t, mine.String(), body.ID)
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

	otherRec := get(t, h, "/api/vehicles/"+other.String(), tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, otherRec.Code, otherRec.Body.String())
	var otherBody unitBody
	require.NoError(t, json.Unmarshal(otherRec.Body.Bytes(), &otherBody))
	require.False(t, otherBody.HasOdometer, "unit_kind TRAILER has no odometer (000025)'s false branch")
	require.True(t, otherBody.HasHistory, "other's own fitment above is history too")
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
	tenantID, mine, _, leftPos, rightPos, _ := plantUnitFixture(t, ctx, admin, "unit-last-tread")
	plantRemovalReasons(t, ctx, admin, tenantID, "WORN")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	key := store.ActorKey{TenantID: tenantID, UserID: controller}

	var base time.Time
	require.NoError(t, admin.QueryRow(ctx, `SELECT now() - interval '2 hours'`).Scan(&base))
	at := func(minutes int) time.Time { return base.Add(time.Duration(minutes) * time.Minute) }

	tyreA := plantTyre(t, ctx, admin, tenantID, "LAST-TREAD-A", nil)
	tyreB := plantTyre(t, ctx, admin, tenantID, "LAST-TREAD-B", nil)
	fitA := fitTyreAtViaActor(t, ctx, s, tenantID, controller, tyreA, mine, leftPos, "12.0", "MARK_OUTBOARD", int64Ptr(40000), at(0), "")
	fitTyreAtViaActor(t, ctx, s, tenantID, controller, tyreB, mine, rightPos, "13.0", "MARK_OUTBOARD", int64Ptr(40000), at(0), "")

	plantSheetAt(t, ctx, admin, tenantID, mine, driver, at(10), 40100,
		plantedReading{leftPos, tyreA, [3]string{"9.0", "9.5", "10.0"}},
		plantedReading{rightPos, tyreB, [3]string{"12.0", "12.5", "13.0"}})

	require.NoError(t, s.InActorTx(ctx, key, func(tx pgx.Tx, _ auth.Actor) error {
		_, err := tx.Exec(ctx, `SELECT app.remove_tyre($1, 'WORN', 9.0, 40200, $2)`, fitA, at(20))
		return err
	}))
	require.NoError(t, s.InActorTx(ctx, key, func(tx pgx.Tx, _ auth.Actor) error {
		_, err := tx.Exec(ctx, `SELECT app.return_tyre_to_stock($1, NULL, $2)`, tyreA, at(30))
		return err
	}))
	fitTyreAtViaActor(t, ctx, s, tenantID, controller, tyreA, mine, leftPos, "14.0", "MARK_OUTBOARD", int64Ptr(40200), at(40), "")

	plantSheetAt(t, ctx, admin, tenantID, mine, driver, at(50), 40300,
		plantedReading{rightPos, tyreB, [3]string{"11.0", "11.5", "12.0"}})

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := get(t, h, "/api/vehicles/"+mine.String(), tenantID.String(), controller.String())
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
	tenantID, mine, _, leftPos, rightPos, _ := plantUnitFixture(t, ctx, admin, "unit-tread-age")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)

	read := plantTyre(t, ctx, admin, tenantID, "AGE-READ", nil)
	fitted := plantTyre(t, ctx, admin, tenantID, "AGE-FITTED", nil)
	fitTyreAtViaActor(t, ctx, s, tenantID, controller, read, mine, leftPos, "12.0", "MARK_OUTBOARD",
		int64Ptr(40000), tenantDaysAgo(t, ctx, admin, tenantID, 5), "backdated for fixture repeatability")
	fitTyreAtViaActor(t, ctx, s, tenantID, controller, fitted, mine, rightPos, "13.0", "MARK_OUTBOARD",
		int64Ptr(40000), tenantDaysAgo(t, ctx, admin, tenantID, 5), "backdated for fixture repeatability")
	plantSheetAt(t, ctx, admin, tenantID, mine, driver,
		tenantDaysAgo(t, ctx, admin, tenantID, 3).Add(12*time.Hour), 40100,
		plantedReading{leftPos, read, [3]string{"9.0", "9.5", "10.0"}})

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := get(t, h, "/api/vehicles/"+mine.String(), tenantID.String(), controller.String())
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
	tenantID, mine, _, leftPos, _, _ := plantUnitFixture(t, ctx, admin, "fitment-tread-age")
	plantRemovalReasons(t, ctx, admin, tenantID, "WORN")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	tyre := plantTyre(t, ctx, admin, tenantID, "AGE-HISTORY", nil)
	fit := fitTyreAtViaActor(t, ctx, s, tenantID, controller, tyre, mine, leftPos, "14.5", "MARK_OUTBOARD",
		int64Ptr(30000), tenantDaysAgo(t, ctx, admin, tenantID, 6), "backdated for fixture repeatability")
	removedAt := tenantDaysAgo(t, ctx, admin, tenantID, 2)
	require.NoError(t, s.InActorTx(ctx, store.ActorKey{TenantID: tenantID, UserID: controller}, func(tx pgx.Tx, _ auth.Actor) error {
		_, err := tx.Exec(ctx, `SELECT app.remove_tyre($1, 'WORN', 9.0, 30500, $2, 'backdated for fixture repeatability')`,
			fit, removedAt)
		return err
	}))

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := get(t, h, "/api/vehicles/"+mine.String()+"/fitments", tenantID.String(), controller.String())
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
	tenantID, mine, other, leftPos, rightPos, _ := plantUnitFixture(t, ctx, admin, "fitment-history")
	plantRemovalReasons(t, ctx, admin, tenantID, "WORN", "DAMAGED")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	measuredTyre := plantTyre(t, ctx, admin, tenantID, "HIST-MEASURED", nil)
	measuredFit := fitTyreViaActor(t, ctx, s, tenantID, controller, measuredTyre, mine, leftPos, "10.0", "MARK_OUTBOARD", int64Ptr(10000))
	removeTyreViaActor(t, ctx, s, tenantID, controller, measuredFit, "WORN", "4.0", int64Ptr(10500))

	measuredRec := get(t, h, "/api/vehicles/"+mine.String()+"/fitments", tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, measuredRec.Code, measuredRec.Body.String())
	var measuredRows []fitmentHistoryBody
	require.NoError(t, json.Unmarshal(measuredRec.Body.Bytes(), &measuredRows))
	require.Len(t, measuredRows, 1)
	require.NotNil(t, measuredRows[0].RemovedAt)
	require.Equal(t, "MEASURED", measuredRows[0].DistanceSource)
	require.NotNil(t, measuredRows[0].DistanceKm)
	require.Equal(t, int64(500), *measuredRows[0].DistanceKm)

	unavailableTyre := plantTyre(t, ctx, admin, tenantID, "HIST-UNAVAILABLE", nil)
	unavailableFit := fitTyreViaActor(t, ctx, s, tenantID, controller, unavailableTyre, other, rightPos, "10.0", "MARK_OUTBOARD", nil)
	removeTyreViaActor(t, ctx, s, tenantID, controller, unavailableFit, "DAMAGED", "6.0", nil)

	unavailableRec := get(t, h, "/api/vehicles/"+other.String()+"/fitments", tenantID.String(), controller.String())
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
	tenantID, mine, other, leftPos, rightPos, _ := plantUnitFixture(t, ctx, admin, "open-fitments")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	mineTyre := plantTyre(t, ctx, admin, tenantID, "OPEN-TYRE-MINE", nil)
	otherTyre := plantTyre(t, ctx, admin, tenantID, "OPEN-TYRE-OTHER", nil)
	mineFit := fitTyreAtViaActor(t, ctx, s, tenantID, controller, mineTyre, mine, leftPos, "9.0", "MARK_OUTBOARD",
		int64Ptr(20000), tenantDaysAgo(t, ctx, admin, tenantID, 3), "backdated for fixture repeatability")
	otherFit := fitTyreAtViaActor(t, ctx, s, tenantID, controller, otherTyre, other, rightPos, "9.0", "MARK_OUTBOARD",
		nil, tenantDaysAgo(t, ctx, admin, tenantID, 0), "backdated for fixture repeatability")

	tenantB, mineB, _, leftPosB, _, _ := plantUnitFixture(t, ctx, admin, "open-fitments-b")
	tyreB := plantTyre(t, ctx, admin, tenantB, "OPEN-TYRE-B", nil)
	var fitmentB uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.fitment (tenant_id, tyre_id, vehicle_id, position_id, fitted_at,
		                         fitted_odometer, fitted_tread_mm, mount_orientation)
		 VALUES ($1, $2, $3, $4, now(), 1000, 9.0, 'MARK_OUTBOARD'::app.mount_orientation)
		 RETURNING id`,
		tenantB, tyreB, mineB, leftPosB,
	).Scan(&fitmentB))

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := get(t, h, "/api/fitments?open=true", tenantID.String(), controller.String())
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

	require.Equal(t, http.StatusBadRequest, get(t, h, "/api/fitments", tenantID.String(), controller.String()).Code)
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

func TestDepotsListByPurpose(t *testing.T) {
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
	assignDepot(t, ctx, admin, tenantID, technician, yardA)
	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	assignDepot(t, ctx, admin, tenantID, manager, yardA)
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	names := func(actor uuid.UUID, path string) []string {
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

	require.Equal(t, []string{"Yard A"}, names(technician, "/api/depots"))
	require.Equal(t, []string{"Yard A"}, names(technician, "/api/depots?type=DEPOT"))
	require.Equal(t, []string{}, names(technician, "/api/depots?type=RETREADER"))
	everyActive := []string{"Retread R", "Store S", "Yard A", "Yard B"}
	require.Equal(t, everyActive, names(manager, "/api/depots"))
	require.Equal(t, everyActive, names(controller, "/api/depots"))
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

func patchedUnit(t *testing.T, h http.Handler, vehicleID, tenant, user, body string) unitBody {
	t.Helper()
	rec := patch(t, h, "/api/vehicles/"+vehicleID, tenant, user, body)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var out unitBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
	return out
}

func TestPatchUnitEditsDescriptiveFields(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, mine, _, _, _, _ := plantUnitFixture(t, ctx, admin, "patch-fields")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	depotID, _ := plantDepotOfType(t, ctx, admin, tenantID, "DEPOT")
	groupID := plantOperatingGroup(t, ctx, admin, tenantID)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	written := patchedUnit(t, h, mine.String(), tenantID.String(), controller.String(),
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

	newFleet := "PATCHED-" + uuid.NewString()[:8]
	kept := patchedUnit(t, h, mine.String(), tenantID.String(), controller.String(),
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

	cleared := patchedUnit(t, h, mine.String(), tenantID.String(), controller.String(),
		`{"homeDepotId":"","operatingGroupId":""}`)
	require.Nil(t, cleared.HomeDepotID, "an empty string clears a nullable id")
	require.Nil(t, cleared.OperatingGroupID)
	require.NotNil(t, cleared.Description)
	require.Equal(t, "Long haul horse", *cleared.Description, "clearing one field changes no other")
	require.Equal(t, newFleet, cleared.FleetNumber)

	blankText := patchedUnit(t, h, mine.String(), tenantID.String(), controller.String(),
		`{"description":""}`)
	require.NotNil(t, blankText.Description)
	require.Equal(t, "Long haul horse", *blankText.Description,
		"a text column is edited through this surface, never cleared")

	tenantB, _ := plantTenant(t, ctx, admin, "patch-fields-b")
	groupB := plantOperatingGroup(t, ctx, admin, tenantB)
	crossTenant := patch(t, h, "/api/vehicles/"+mine.String(), tenantID.String(), controller.String(),
		`{"operatingGroupId":"`+groupB.String()+`"}`)
	require.Equal(t, http.StatusUnprocessableEntity, crossTenant.Code, crossTenant.Body.String())
	var crossRef refusalBody
	require.NoError(t, json.Unmarshal(crossTenant.Body.Bytes(), &crossRef))
	require.Equal(t, "invalid_submission", crossRef.Code)
	var groupAfter *uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT operating_group_id FROM app.vehicle WHERE id = $1`, mine).Scan(&groupAfter))
	require.Nil(t, groupAfter, "a refused edit leaves the column as it stood")

	technician := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)
	joinDepot(t, ctx, admin, tenantID, technician, depotID)
	_, err := admin.Exec(ctx, `UPDATE app.vehicle SET home_depot_id = $1 WHERE id = $2`, depotID, mine)
	require.NoError(t, err)
	require.Equal(t, http.StatusOK,
		get(t, h, "/api/vehicles/"+mine.String(), tenantID.String(), technician.String()).Code)
	require.Equal(t, http.StatusForbidden,
		patch(t, h, "/api/vehicles/"+mine.String(), tenantID.String(), technician.String(),
			`{"description":"a technician may not edit this"}`).Code)
}

func TestPatchUnitStoresAnIDInAFormTheCastDoesNotRead(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, mine, _, _, _, _ := plantUnitFixture(t, ctx, admin, "patch-id-forms")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	depotID, _ := plantDepotOfType(t, ctx, admin, tenantID, "DEPOT")
	groupID := plantOperatingGroup(t, ctx, admin, tenantID)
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
					`UPDATE app.vehicle SET home_depot_id = NULL, operating_group_id = NULL WHERE id = $1`, mine)
				require.NoError(t, err)
				written := patchedUnit(t, h, mine.String(), tenantID.String(), controller.String(),
					`{"`+tc.key+`":"`+sent+`"}`)
				require.NotNil(t, tc.stored(written))
				require.Equal(t, tc.id.String(), *tc.stored(written))
			})
		}
	}
}

func TestPatchUnitRefusesConfigurationID(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, mine, _, _, _, _ := plantUnitFixture(t, ctx, admin, "patch-refuses")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	var configBefore uuid.UUID
	var kindBefore string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT configuration_id, unit_kind::text FROM app.vehicle WHERE id = $1`, mine,
	).Scan(&configBefore, &kindBefore))

	for _, tc := range []struct{ key, value string }{
		{"configurationId", uuid.NewString()},
		{"unitKind", "TRAILER"},
		{"configuration_id", uuid.NewString()},
		{"unit_kind", "TRAILER"},
	} {
		t.Run(tc.key, func(t *testing.T) {
			rec := patch(t, h, "/api/vehicles/"+mine.String(), tenantID.String(), controller.String(),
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

	var configAfter uuid.UUID
	var kindAfter string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT configuration_id, unit_kind::text FROM app.vehicle WHERE id = $1`, mine,
	).Scan(&configAfter, &kindAfter))
	require.Equal(t, configBefore, configAfter, "a refused PATCH moves no configuration")
	require.Equal(t, kindBefore, kindAfter)

	for _, tc := range []struct{ name, body string }{
		{"a second value after the first", `{"description":"first"}{"configurationId":"smuggled"}`},
		{"a literal null", `null`},
		{"a trailing closing brace", `{"description":"x"}}`},
		{"a trailing closing bracket", `{"description":"x"}]`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := patch(t, h, "/api/vehicles/"+mine.String(), tenantID.String(), controller.String(), tc.body)
			require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, "malformed_json", ref.Code)
		})
	}
	var description *string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT description FROM app.vehicle WHERE id = $1`, mine).Scan(&description))
	require.Nil(t, description, "a malformed body lands none of the values it did parse")

	edited := patchedUnit(t, h, mine.String(), tenantID.String(), controller.String(),
		"{\"description\":\"still editable\"}  \n")
	require.NotNil(t, edited.Description)
	require.Equal(t, "still editable", *edited.Description)
}

func TestPatchUnitReplacesTags(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, mine, other, _, _, _ := plantUnitFixture(t, ctx, admin, "patch-tags")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	countTag := func(name string) int {
		var n int
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT count(*) FROM app.vehicle_tag WHERE tenant_id = $1 AND name = $2`, tenantID, name,
		).Scan(&n))
		return n
	}

	countUpdates := func() int {
		var n int
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT count(*) FROM app.audit_log
			  WHERE entity_type = 'vehicle' AND entity_id = $1 AND action = 'UPDATE'`, mine,
		).Scan(&n))
		return n
	}
	countMapEntries := func(unit uuid.UUID, action string) int {
		var n int
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT count(*) FROM app.audit_log
			  WHERE tenant_id = $1 AND entity_type = 'vehicle_tag_map'
			    AND entity_id = $2 AND action = $3`, tenantID, unit, action,
		).Scan(&n))
		return n
	}
	countTagEntries := func() int {
		var n int
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT count(*) FROM app.audit_log
			  WHERE tenant_id = $1 AND entity_type = 'vehicle_tag'`, tenantID,
		).Scan(&n))
		return n
	}
	updatesBeforeTagsOnly := countUpdates()

	set := patchedUnit(t, h, mine.String(), tenantID.String(), controller.String(),
		`{"tags":["LONG HAUL","REEFER"]}`)
	require.ElementsMatch(t, []string{"LONG HAUL", "REEFER"}, set.Tags)
	require.Equal(t, updatesBeforeTagsOnly, countUpdates(),
		"a tags-only edit touches no column app.audit_row_change compares, so it writes no vehicle audit row")
	require.Equal(t, 2, countMapEntries(mine, "INSERT"), "two links added, two entries under the unit")
	require.Equal(t, 2, countTagEntries(), "two new names, two vehicle_tag entries")

	shared := patchedUnit(t, h, other.String(), tenantID.String(), controller.String(),
		`{"tags":["REEFER"]}`)
	require.Equal(t, []string{"REEFER"}, shared.Tags)
	require.Equal(t, 1, countTag("REEFER"), "a tag name is created once per tenant, not once per unit")
	require.Equal(t, 1, countMapEntries(other, "INSERT"), "one link added to the second unit")
	require.Equal(t, 2, countTagEntries(),
		"a reused name inserts no vehicle_tag row, so it files no entry")
	var unstamped bool
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT updated_at IS NULL FROM app.vehicle_tag WHERE tenant_id = $1 AND name = 'REEFER'`, tenantID,
	).Scan(&unstamped))
	require.True(t, unstamped, "a reused name updates nothing, so the shared tag is never stamped")

	narrowed := patchedUnit(t, h, mine.String(), tenantID.String(), controller.String(),
		`{"tags":["REEFER"]}`)
	require.Equal(t, []string{"REEFER"}, narrowed.Tags, "the set is replaced, not merged")
	require.Equal(t, 1, countMapEntries(mine, "DELETE"), "narrowing removes one link: one DELETE entry")
	require.Equal(t, 2, countMapEntries(mine, "INSERT"), "the link the unit keeps is not deleted and added again")

	var longHaul, removed uuid.UUID
	var afterIsNull bool
	var removedBy *uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT id FROM app.vehicle_tag WHERE tenant_id = $1 AND name = 'LONG HAUL'`, tenantID,
	).Scan(&longHaul))
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT (before->>'tag_id')::uuid, after IS NULL, actor_id
		   FROM app.audit_log
		  WHERE tenant_id = $1 AND entity_type = 'vehicle_tag_map'
		    AND entity_id = $2 AND action = 'DELETE'`, tenantID, mine,
	).Scan(&removed, &afterIsNull, &removedBy))
	require.Equal(t, longHaul, removed, "the entry records the link it removed")
	require.True(t, afterIsNull, "a removed link has no after")
	require.NotNil(t, removedBy, "the removal recorded no actor")
	require.Equal(t, controller, *removedBy)

	blank := patch(t, h, "/api/vehicles/"+mine.String(), tenantID.String(), controller.String(),
		`{"tags":["LONG HAUL","  "]}`)
	require.Equal(t, http.StatusUnprocessableEntity, blank.Code, blank.Body.String())
	var blankRef refusalBody
	require.NoError(t, json.Unmarshal(blank.Body.Bytes(), &blankRef))
	require.Equal(t, "invalid_submission", blankRef.Code)
	require.Contains(t, blankRef.Message, "tags")

	afterBlank := get(t, h, "/api/vehicles/"+mine.String(), tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, afterBlank.Code, afterBlank.Body.String())
	var afterBlankBody unitBody
	require.NoError(t, json.Unmarshal(afterBlank.Body.Bytes(), &afterBlankBody))
	require.Equal(t, []string{"REEFER"}, afterBlankBody.Tags, "a refused edit changes no tag")

	deduped := patchedUnit(t, h, mine.String(), tenantID.String(), controller.String(),
		`{"tags":["REEFER","REEFER"]}`)
	require.Equal(t, []string{"REEFER"}, deduped.Tags)
	require.Equal(t, 1, countMapEntries(mine, "DELETE"), "resending the unit's own set files no removal")
	require.Equal(t, 2, countMapEntries(mine, "INSERT"), "resending the unit's own set files no addition")

	untouched := patchedUnit(t, h, mine.String(), tenantID.String(), controller.String(),
		`{"description":"tags untouched"}`)
	require.Equal(t, []string{"REEFER"}, untouched.Tags)

	emptied := patchedUnit(t, h, mine.String(), tenantID.String(), controller.String(),
		`{"tags":[]}`)
	require.Empty(t, emptied.Tags, "an empty array clears the set")
	require.Equal(t, 2, countMapEntries(mine, "DELETE"), "clearing the set files the last link's removal")

	stillTagged := get(t, h, "/api/vehicles/"+other.String(), tenantID.String(), controller.String())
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
	tenantID, mine, _, _, _, _ := plantUnitFixture(t, ctx, admin, "patch-tagcap")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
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

	atCap := patchedUnit(t, h, mine.String(), tenantID.String(), controller.String(), names(50))
	require.Len(t, atCap.Tags, 50, "the cap is inclusive; fifty tags land whole")

	over := patch(t, h, "/api/vehicles/"+mine.String(), tenantID.String(), controller.String(), names(51))
	require.Equal(t, http.StatusUnprocessableEntity, over.Code, over.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(over.Body.Bytes(), &ref))
	require.Equal(t, "invalid_submission", ref.Code)
	require.Contains(t, ref.Message, "50", "the refusal names the cap it enforced")
	require.Contains(t, ref.Message, "tags")

	after := get(t, h, "/api/vehicles/"+mine.String(), tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, after.Code, after.Body.String())
	var afterBody unitBody
	require.NoError(t, json.Unmarshal(after.Body.Bytes(), &afterBody))
	require.Len(t, afterBody.Tags, 50)
}

func TestPatchUnitFleetNumberConflictIs409(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, mine, other, _, _, _ := plantUnitFixture(t, ctx, admin, "patch-conflict")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	var taken, mineBefore string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT fleet_number FROM app.vehicle WHERE id = $1`, other).Scan(&taken))
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT fleet_number FROM app.vehicle WHERE id = $1`, mine).Scan(&mineBefore))

	rec := patch(t, h, "/api/vehicles/"+mine.String(), tenantID.String(), controller.String(),
		`{"fleetNumber":"`+taken+`","description":"landed anyway?"}`)
	require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "fleet_number_taken", ref.Code)

	var mineAfter string
	var description *string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT fleet_number, description FROM app.vehicle WHERE id = $1`, mine,
	).Scan(&mineAfter, &description))
	require.Equal(t, mineBefore, mineAfter)
	require.Nil(t, description, "a refused edit lands none of its fields")

	tenantB, mineB, _, _, _, _ := plantUnitFixture(t, ctx, admin, "patch-conflict-b")
	controllerB := plantUser(t, ctx, admin, tenantB, auth.RoleController)
	require.Equal(t, taken,
		patchedUnit(t, h, mineB.String(), tenantB.String(), controllerB.String(),
			`{"fleetNumber":"`+taken+`"}`).FleetNumber)
}

func TestPatchUnitAuditsTheChange(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, mine, _, _, _, _ := plantUnitFixture(t, ctx, admin, "patch-audit")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	countUpdates := func() int {
		var n int
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT count(*) FROM app.audit_log
			  WHERE entity_type = 'vehicle' AND entity_id = $1 AND action = 'UPDATE'`, mine,
		).Scan(&n))
		return n
	}
	require.Zero(t, countUpdates(), "no edit has happened yet")

	patchedUnit(t, h, mine.String(), tenantID.String(), controller.String(),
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
		  ORDER BY at DESC, id DESC LIMIT 1`, mine,
	).Scan(&actorID, &tenantOnRow, &afterDescription, &beforeDescription, &source, &session))
	require.Equal(t, controller, actorID, "the acting user is the one the actor transaction bound")
	require.Equal(t, tenantID, tenantOnRow)
	require.Equal(t, "audited edit", afterDescription)
	require.Nil(t, beforeDescription, "the row before the edit carried no description")
	require.NotNil(t, source, "the audited edit recorded no address")
	require.Equal(t, "192.0.2.1", *source, "httptest's RemoteAddr, with no forwarded header")
	require.Nil(t, session, "a dev header request carries no session")
}

func TestWriteAimedAtAnotherTenantIsRefused_VehicleTag(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantA, _, _, _, _, _ := plantUnitFixture(t, ctx, admin, "tagmap-withcheck-a")
	tenantB, mineB, _, _, _, _ := plantUnitFixture(t, ctx, admin, "tagmap-withcheck-b")
	userA := plantUser(t, ctx, admin, tenantA, auth.RoleController)

	var tagB uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.vehicle_tag (tenant_id, name) VALUES ($1, $2) RETURNING id`,
		tenantB, "SMUGGLED-"+uuid.NewString()[:8],
	).Scan(&tagB))

	err := s.InActorTx(ctx, store.ActorKey{TenantID: tenantA, UserID: userA}, func(tx pgx.Tx, _ auth.Actor) error {
		_, err := tx.Exec(ctx,
			`INSERT INTO app.vehicle_tag_map (tenant_id, vehicle_id, tag_id) VALUES ($1, $2, $3)`,
			tenantB, mineB, tagB)
		return err
	})
	require.Error(t, err, "a tag map row aimed at another tenant was accepted")

	var pgErr *pgconn.PgError
	require.ErrorAs(t, err, &pgErr)
	require.Equal(t, "42501", pgErr.Code)
	require.Contains(t, pgErr.Message, `row-level security policy for table "vehicle_tag_map"`)

	var landed int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.vehicle_tag_map WHERE tag_id = $1`, tagB).Scan(&landed))
	require.Zero(t, landed)
}

func TestSetUnitStatusParksAndDisposes(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, mine, other, leftPos, _, _ := plantUnitFixture(t, ctx, admin, "unit-status")
	plantRemovalReasons(t, ctx, admin, tenantID, "WORN")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	var rig uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.combination (tenant_id, motive_vehicle_id, effective_from)
		 VALUES ($1, $2, now() - interval '1 hour') RETURNING id`, tenantID, mine).Scan(&rig))
	_, err := admin.Exec(ctx,
		`INSERT INTO app.combination_member (tenant_id, combination_id, vehicle_id, sequence)
		 VALUES ($1, $2, $3, 1), ($1, $2, $4, 2)`, tenantID, rig, mine, other)
	require.NoError(t, err)
	plantTrip(t, ctx, admin, tenantID, mine, driver)
	for _, vehicleID := range []uuid.UUID{mine, other} {
		_, err := admin.Exec(ctx,
			`INSERT INTO app.inspection_schedule (tenant_id, vehicle_id, interval_days, active)
			 VALUES ($1, $2, 1, true)`, tenantID, vehicleID)
		require.NoError(t, err)
	}
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	// The function relies on row-level security to stay in one tenant, so the
	// superuser connection would issue tasks for every tenant.
	generate := func(offsetDays int) int {
		t.Helper()
		var n int
		require.NoError(t, s.InActorTx(ctx, store.ActorKey{TenantID: tenantID, UserID: controller}, func(tx pgx.Tx, _ auth.Actor) error {
			return tx.QueryRow(ctx,
				`SELECT app.generate_inspection_tasks(current_date + $1::int)`, offsetDays).Scan(&n)
		}))
		return n
	}
	myTaskVehicles := func() []string {
		t.Helper()
		rec := get(t, h, "/api/my/tasks", tenantID.String(), driver.String())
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
	require.ElementsMatch(t, []string{mine.String(), other.String()}, myTaskVehicles())

	parked := post(t, h, "/api/vehicles/"+mine.String()+"/status", tenantID.String(), controller.String(),
		`{"status":"PARKED"}`)
	require.Equal(t, http.StatusNoContent, parked.Code, parked.Body.String())

	_, err = admin.Exec(ctx,
		`UPDATE app.inspection_task SET state = 'CANCELLED', cancelled_reason = 'fixture reset'
		  WHERE tenant_id = $1 AND state = 'OPEN'`, tenantID)
	require.NoError(t, err)
	require.Empty(t, myTaskVehicles(), "the planted tasks are out of the way")

	require.Equal(t, 1, generate(3), "the parked unit is skipped; the ACTIVE one is not")
	require.Equal(t, []string{other.String()}, myTaskVehicles(),
		"FR-VEH-006: a parked unit stops being issued tasks, and only that unit does")

	refused := func(vehicleID uuid.UUID, body string) refusalBody {
		t.Helper()
		rec := post(t, h, "/api/vehicles/"+vehicleID.String()+"/status",
			tenantID.String(), controller.String(), body)
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
		var ref refusalBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
		require.Equal(t, "TY016", ref.Code)
		return ref
	}

	require.Contains(t, refused(mine, `{"status":"PARKED"}`).Message, "already PARKED",
		"a no-op transition would put a row in the audit log claiming a change that did not happen")

	for _, tc := range []struct{ name, body, code, message string }{
		{"a status outside the enum", `{"status":"SIDEWAYS"}`, "invalid_submission",
			"the submission was refused as invalid"},
		{"a blank status", `{"status":""}`, "invalid_submission", "status is required"},
		{"no status at all", `{}`, "invalid_submission", "status is required"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := post(t, h, "/api/vehicles/"+mine.String()+"/status",
				tenantID.String(), controller.String(), tc.body)
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, tc.code, ref.Code)
			require.Equal(t, tc.message, ref.Message)
		})
	}
	var parkedStill string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT status::text FROM app.vehicle WHERE id = $1`, mine).Scan(&parkedStill))
	require.Equal(t, "PARKED", parkedStill, "a refused shape moves no status")

	tyreID := plantTyre(t, ctx, admin, tenantID, "STATUS-TYRE-"+uuid.NewString()[:8], nil)
	fitmentID := fitTyreViaActor(t, ctx, s, tenantID, controller, tyreID, other, leftPos, "9.0", "MARK_OUTBOARD", nil)
	require.Contains(t, refused(other, `{"status":"DISPOSED","reason":"sold at auction"}`).Message,
		"still has fitted tyres")

	var statusNow string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT status::text FROM app.vehicle WHERE id = $1`, other).Scan(&statusNow))
	require.Equal(t, "ACTIVE", statusNow, "a refused transition moves nothing")

	removeTyreViaActor(t, ctx, s, tenantID, controller, fitmentID, "WORN", "4.0", nil)
	require.Contains(t, refused(other, `{"status":"DISPOSED"}`).Message, "records the reason",
		"a disposal states why the unit left the fleet")

	disposed := post(t, h, "/api/vehicles/"+other.String()+"/status", tenantID.String(), controller.String(),
		`{"status":"DISPOSED","reason":"sold at auction"}`)
	require.Equal(t, http.StatusNoContent, disposed.Code, disposed.Body.String())

	require.Contains(t, refused(other, `{"status":"ACTIVE"}`).Message, "that is where a unit",
		"DISPOSED is terminal (FR-VEH-005)")

	require.Equal(t, http.StatusForbidden,
		post(t, h, "/api/vehicles/"+mine.String()+"/status", tenantID.String(), driver.String(),
			`{"status":"ACTIVE"}`).Code)

	technician := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)
	require.Equal(t, http.StatusForbidden,
		post(t, h, "/api/vehicles/"+mine.String()+"/status", tenantID.String(), technician.String(),
			`{"status":"ACTIVE"}`).Code)
}

func TestSetUnitStatusReasonIsLengthCapped(t *testing.T) {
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
	tenantA, mineA, _, _, _, _ := plantUnitFixture(t, ctx, admin, "status-xten-a")
	controllerA := plantUser(t, ctx, admin, tenantA, auth.RoleController)
	tenantB, _, _, _, _, _ := plantUnitFixture(t, ctx, admin, "status-xten-b")
	controllerB := plantUser(t, ctx, admin, tenantB, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := post(t, h, "/api/vehicles/"+mineA.String()+"/status", tenantB.String(), controllerB.String(),
		`{"status":"PARKED"}`)
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code,
		"tenant B reached tenant A's unit: RLS leaked it (got %s)", rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "TY012", ref.Code)
	require.Equal(t, "no such unit in this fleet", ref.Message)

	var statusNow string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT status::text FROM app.vehicle WHERE id = $1`, mineA).Scan(&statusNow))
	require.Equal(t, "ACTIVE", statusNow)

	own := post(t, h, "/api/vehicles/"+mineA.String()+"/status", tenantA.String(), controllerA.String(),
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

	mineDepot, mineFleet := plantDepotWithVehicle(t, ctx, admin, tenantID)
	joinDepot(t, ctx, admin, tenantID, manager, mineDepot)
	joinDepot(t, ctx, admin, tenantID, technician, mineDepot)
	_, elsewhereFleet := plantDepotWithVehicle(t, ctx, admin, tenantID)

	unitID := func(fleet string) uuid.UUID {
		var id uuid.UUID
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT id FROM app.vehicle WHERE tenant_id = $1 AND fleet_number = $2`, tenantID, fleet).Scan(&id))
		return id
	}
	mine, elsewhere := unitID(mineFleet), unitID(elsewhereFleet)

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

	require.Equal(t, http.StatusOK, patch(t, h, path(mine, ""), tn, mgr, `{"description":"mine"}`).Code)
	rec := patch(t, h, path(elsewhere, ""), tn, mgr, `{"description":"reached"}`)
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

	require.Equal(t, http.StatusOK, patch(t, h, path(elsewhere, ""), tn, ctl, `{"description":"reached"}`).Code)
}

func TestPatchUnitRefusesAHomeDepotChangeFromADepotActor(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "patch-depot-scope")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	mineDepot, mineFleet := plantDepotWithVehicle(t, ctx, admin, tenantID)
	otherDepot, _ := plantDepotWithVehicle(t, ctx, admin, tenantID)

	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	joinDepot(t, ctx, admin, tenantID, manager, mineDepot)
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	var mine uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT id FROM app.vehicle WHERE tenant_id = $1 AND fleet_number = $2`, tenantID, mineFleet).Scan(&mine))

	homeDepot := func() uuid.UUID {
		var id uuid.UUID
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT home_depot_id FROM app.vehicle WHERE id = $1`, mine).Scan(&id))
		return id
	}

	rec := patch(t, h, "/api/vehicles/"+mine.String(), tenantID.String(), manager.String(),
		`{"homeDepotId":"`+otherDepot.String()+`"}`)
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "forbidden", ref.Code)
	require.Contains(t, ref.Message, "whole fleet")
	require.Equal(t, mineDepot, homeDepot())

	rec = patch(t, h, "/api/vehicles/"+mine.String(), tenantID.String(), manager.String(),
		`{"homeDepotId":""}`)
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "forbidden", ref.Code)
	require.Equal(t, mineDepot, homeDepot())

	rec = patch(t, h, "/api/vehicles/"+mine.String(), tenantID.String(), manager.String(),
		`{"description":"still mine"}`)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	rec = patch(t, h, "/api/vehicles/"+mine.String(), tenantID.String(), controller.String(),
		`{"homeDepotId":"`+otherDepot.String()+`"}`)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Equal(t, otherDepot, homeDepot())
}
