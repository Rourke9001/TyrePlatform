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
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/httpapi"
)

type tyreHistoryTyreBody struct {
	ID           string  `json:"id"`
	DisplayCode  string  `json:"displayCode"`
	SizeName     *string `json:"sizeName"`
	BrandName    *string `json:"brandName"`
	PatternName  *string `json:"patternName"`
	State        string  `json:"state"`
	Status       string  `json:"status"`
	RetreadCount int     `json:"retreadCount"`
}

type tyreHistoryEntryBody struct {
	EntryID             string    `json:"entryId"`
	Kind                string    `json:"kind"`
	OccurredAt          string    `json:"occurredAt"`
	RecordedBy          *string   `json:"recordedBy"`
	DepotName           *string   `json:"depotName"`
	FromDepotName       *string   `json:"fromDepotName"`
	Reason              *string   `json:"reason"`
	BackdateReason      *string   `json:"backdateReason"`
	DisplayCode         *string   `json:"displayCode"`
	Marked              bool      `json:"marked"`
	TreadMm             *float64  `json:"treadMm"`
	OdometerKm          *int64    `json:"odometerKm"`
	DistanceKm          *int64    `json:"distanceKm"`
	DistanceSource      *string   `json:"distanceSource"`
	MountOrientation    *string   `json:"mountOrientation"`
	RemovalReason       *string   `json:"removalReason"`
	ReportReference     *string   `json:"reportReference"`
	TurnaroundDays      *int      `json:"turnaroundDays"`
	PreviousPatternName *string   `json:"previousPatternName"`
	PatternName         *string   `json:"patternName"`
	RetreadCount        *int      `json:"retreadCount"`
	InspectionID        *string   `json:"inspectionId"`
	TreadsMm            []float64 `json:"treadsMm"`
	TreadAnatomy        []string  `json:"treadAnatomy"`
	OrientationKnown    *bool     `json:"orientationKnown"`
}

type tyreHistoryBody struct {
	Tyre                tyreHistoryTyreBody    `json:"tyre"`
	MoneyVisible        bool                   `json:"moneyVisible"`
	RemovalReasonLabels map[string]string      `json:"removalReasonLabels"`
	Entries             []tyreHistoryEntryBody `json:"entries"`
}

type tyreHistoryFixture struct {
	Tenant, Tyre, Controller, Technician, Driver, Manager uuid.UUID
	ControllerName, Code                                  string
	EarlyInspected, LateInspected                         uuid.UUID
}

// plantTyreHistory plants one tyre's whole record by raw insert, each row
// stamped by its own instant, so the order the read answers is the view's
// four keys and nothing the handler could invent.
func plantTyreHistory(t *testing.T, ctx context.Context, admin *pgx.Conn) tyreHistoryFixture {
	t.Helper()
	tenantID, horse, _, leftPos, _, _ := plantUnitFixture(t, ctx, admin, "tyre-history")
	f := tyreHistoryFixture{Tenant: tenantID}
	f.Controller = plantUser(t, ctx, admin, tenantID, auth.RoleController)
	f.Technician = plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)
	f.Driver = plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	f.Manager = plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	require.NoError(t, admin.QueryRow(ctx, `SELECT display_name FROM app.app_user WHERE id = $1`,
		f.Controller).Scan(&f.ControllerName))
	plantRemovalReasons(t, ctx, admin, tenantID, "worn")
	_, err := admin.Exec(ctx,
		`INSERT INTO app.configuration (tenant_id, key, value, effective_from)
		 VALUES ($1, 'removal_reason_labels', '{"worn": "Worn out"}'::jsonb, '-infinity')`, tenantID)
	require.NoError(t, err)

	var retreader, patternNew, patternRetread uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.depot (tenant_id, name, type) VALUES ($1, 'History Retreaders', 'RETREADER') RETURNING id`,
		tenantID).Scan(&retreader))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.tyre_pattern (tenant_id, name, applies_to) VALUES ($1, 'History New', 'NEW') RETURNING id`,
		tenantID).Scan(&patternNew))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.tyre_pattern (tenant_id, name, applies_to) VALUES ($1, 'History Retread', 'RETREAD') RETURNING id`,
		tenantID).Scan(&patternRetread))

	f.Code = "HIST-" + uuid.NewString()[:8]
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.tyre (tenant_id, display_code, pattern_id, status, retread_count, state)
		 VALUES ($1, $2, $3, 'RETREAD', 1, 'SOLD') RETURNING id`,
		tenantID, f.Code, patternRetread).Scan(&f.Tyre))

	t0 := time.Now().UTC().Truncate(time.Second).Add(-10 * 24 * time.Hour)
	day := func(n int) time.Time { return t0.Add(time.Duration(n) * 24 * time.Hour) }

	_, err = admin.Exec(ctx,
		`INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at, recorded_at, to_state, created_by)
		 VALUES ($1, $2, 'RECEIVED', $3, $3, 'IN_STOCK', $4)`, tenantID, f.Tyre, t0, f.Controller)
	require.NoError(t, err)
	_, err = admin.Exec(ctx,
		`INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at, recorded_at, payload, created_by)
		 VALUES ($1, $2, 'BRANDED', $3, $3, jsonb_build_object('display_code', $4::text), $5)`,
		tenantID, f.Tyre, t0, f.Code, f.Controller)
	require.NoError(t, err)
	_, err = admin.Exec(ctx,
		`INSERT INTO app.fitment (tenant_id, tyre_id, vehicle_id, position_id, fitted_at, fitted_odometer,
		                          fitted_tread_mm, removed_at, removed_odometer, removed_tread_mm,
		                          removal_reason, distance_km, distance_source, created_by)
		 VALUES ($1, $2, $3, $4, $5, 100000, 20.0, $6, 101000, 18.0, 'worn', 1000, 'MEASURED', $7)`,
		tenantID, f.Tyre, horse, leftPos, day(1), day(2), f.Controller)
	require.NoError(t, err)

	// One transaction: a reading is sealed to its inspection's (TY020). The
	// reading has no measurement, as an imported or pre-capture row may not
	// (Review Focus 1).
	tx, err := admin.Begin(ctx)
	require.NoError(t, err)
	var inspection uuid.UUID
	require.NoError(t, tx.QueryRow(ctx,
		`INSERT INTO app.inspection (tenant_id, vehicle_id, user_id, client_uuid, started_at, submitted_at)
		 VALUES ($1, $2, $3, gen_random_uuid(), $4, $5) RETURNING id`,
		tenantID, horse, f.Driver, day(1).Add(50*time.Minute), day(1).Add(time.Hour)).Scan(&inspection))
	_, err = tx.Exec(ctx,
		`INSERT INTO app.reading (tenant_id, inspection_id, vehicle_id, position_id, tyre_id)
		 VALUES ($1, $2, $3, $4, $5)`, tenantID, inspection, horse, leftPos, f.Tyre)
	require.NoError(t, err)
	require.NoError(t, tx.Commit(ctx))

	// One transaction: the history reads a job's figures only on the event
	// stamped in the transaction that returned it (000071, the job join).
	tx, err = admin.Begin(ctx)
	require.NoError(t, err)
	var job uuid.UUID
	require.NoError(t, tx.QueryRow(ctx,
		`INSERT INTO app.retread_job (tenant_id, tyre_id, retreader_depot_id, sent_at, returned_at,
		                              casing_accepted, report_reference, retread_cost, casing_value,
		                              post_tread_mm, new_pattern_id, created_by)
		 VALUES ($1, $2, $3, $4::date, $5::date, true, 'HIST-RPT', 2450.00, 1200.00, 16.0, $6, $7) RETURNING id`,
		tenantID, f.Tyre, retreader, day(3).Format("2006-01-02"), day(5).Format("2006-01-02"),
		patternRetread, f.Controller).Scan(&job))
	_, err = tx.Exec(ctx,
		`INSERT INTO app.casing_valuation (tenant_id, tyre_id, value, source, retread_job_id, effective_from, created_by)
		 VALUES ($1, $2, 1200.00, 'RETREADER', $3, $4::date, $5)`,
		tenantID, f.Tyre, job, day(5).Format("2006-01-02"), f.Controller)
	require.NoError(t, err)
	_, err = tx.Exec(ctx,
		`INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at, from_state, to_state, payload, created_by)
		 VALUES ($1, $2, 'SENT_FOR_RETREAD', $3, 'REMOVED', 'AT_RETREADER',
		         jsonb_build_object('depot_id', $4::uuid, 'retread_job_id', $5::uuid), $6)`,
		tenantID, f.Tyre, day(3), retreader, job, f.Controller)
	require.NoError(t, err)
	_, err = tx.Exec(ctx,
		`INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at, from_state, to_state, payload, created_by)
		 VALUES ($1, $2, 'RETURNED', $3, 'AT_RETREADER', 'IN_STOCK',
		         jsonb_build_object('retread_job_id', $4::uuid, 'retread_count', 1,
		                            'pattern_id', $5::uuid, 'previous_pattern_id', $6::uuid), $7)`,
		tenantID, f.Tyre, day(5), job, patternRetread, patternNew, f.Controller)
	require.NoError(t, err)
	require.NoError(t, tx.Commit(ctx))
	_, err = admin.Exec(ctx,
		`INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at, from_state, to_state, reason, proceeds, created_by)
		 VALUES ($1, $2, 'SOLD', $3, 'IN_STOCK', 'SOLD', 'sold', 950.00, $4)`,
		tenantID, f.Tyre, day(6), f.Controller)
	require.NoError(t, err)

	// Two entries sharing an occurred_at, the later recorded one given the
	// smaller id, so entry_id alone would order them the other way and only
	// recorded_at puts LateInspected first (red team M4).
	a, b := uuid.New(), uuid.New()
	if a.String() > b.String() {
		a, b = b, a
	}
	f.LateInspected, f.EarlyInspected = a, b
	_, err = admin.Exec(ctx,
		`INSERT INTO app.tyre_event (id, tenant_id, tyre_id, type, occurred_at, recorded_at, created_by)
		 VALUES ($1, $3, $4, 'INSPECTED', $5, $5, $6),
		        ($2, $3, $4, 'INSPECTED', $5, $5 + interval '1 second', $6)`,
		f.EarlyInspected, f.LateInspected, tenantID, f.Tyre, day(7), f.Controller)
	require.NoError(t, err)
	return f
}

func historyPath(id string) string { return "/api/tyres/" + id + "/history" }

func TestTyreHistoryIsManageAssetsGated(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantTyreHistory(t, ctx, admin)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	for _, who := range []struct {
		name string
		id   uuid.UUID
	}{{"technician", f.Technician}, {"driver", f.Driver}} {
		rec := get(t, h, historyPath(f.Tyre.String()), f.Tenant.String(), who.id.String())
		require.Equal(t, http.StatusForbidden, rec.Code, "%s: %s", who.name, rec.Body.String())
		require.Equal(t, "forbidden", decodeRefusal(t, rec.Body.Bytes()).Code, who.name)
	}
	rec := get(t, h, historyPath(f.Tyre.String()), f.Tenant.String(), "")
	require.Equal(t, http.StatusUnauthorized, rec.Code, rec.Body.String())
	// No depot scope: a depot manager of no depot reads the tenant's tyre
	// (spec section 2).
	rec = get(t, h, historyPath(f.Tyre.String()), f.Tenant.String(), f.Manager.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
}

func TestTyreHistoryRefusesAMalformedOrUnknownTyre(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantTyreHistory(t, ctx, admin)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := get(t, h, historyPath("not-a-uuid"), f.Tenant.String(), f.Controller.String())
	require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	require.Equal(t, "bad_request", decodeRefusal(t, rec.Body.Bytes()).Code)

	rec = get(t, h, historyPath(uuid.NewString()), f.Tenant.String(), f.Controller.String())
	require.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
	ref := decodeRefusal(t, rec.Body.Bytes())
	require.Equal(t, "not_found", ref.Code)
	require.Equal(t, "no such tyre in this fleet", ref.Message)

	otherTenant, _ := plantTenant(t, ctx, admin, "tyre-history-other")
	otherController := plantUser(t, ctx, admin, otherTenant, auth.RoleController)
	rec = get(t, h, historyPath(f.Tyre.String()), otherTenant.String(), otherController.String())
	require.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
	require.Equal(t, "no such tyre in this fleet", decodeRefusal(t, rec.Body.Bytes()).Message)
}

func TestTyreHistoryRelaysThePlantedRecordNewestFirst(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantTyreHistory(t, ctx, admin)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := get(t, h, historyPath(f.Tyre.String()), f.Tenant.String(), f.Controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var body tyreHistoryBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))

	pattern := "History Retread"
	require.Equal(t, tyreHistoryTyreBody{ID: f.Tyre.String(), DisplayCode: f.Code, PatternName: &pattern,
		State: "SOLD", Status: "RETREAD", RetreadCount: 1}, body.Tyre)
	require.True(t, body.MoneyVisible)
	require.Equal(t, map[string]string{"worn": "Worn out"}, body.RemovalReasonLabels)

	kinds := make([]string, len(body.Entries))
	ids := make([]string, len(body.Entries))
	for i, e := range body.Entries {
		kinds[i], ids[i] = e.Kind, e.EntryID
		require.True(t, strings.HasSuffix(e.OccurredAt, "Z"), "entry %d occurredAt %s is not UTC", i, e.OccurredAt)
	}
	require.Equal(t, []string{"INSPECTED", "INSPECTED", "SOLD", "RETREAD_RETURNED", "SENT_FOR_RETREAD",
		"REMOVED", "READING", "FITTED", "BRANDED", "RECEIVED"}, kinds)
	require.Equal(t, "event:"+f.LateInspected.String(), ids[0])
	require.Equal(t, "event:"+f.EarlyInspected.String(), ids[1])

	// The order is the view's, read back on the admin connection; the count
	// first, so an empty read cannot agree with an empty response.
	var want []string
	rows, err := admin.Query(ctx, `SELECT entry_id FROM app.v_tyre_history WHERE tyre_id = $1
		ORDER BY occurred_at DESC, recorded_at DESC, kind_rank DESC, entry_id DESC`, f.Tyre)
	require.NoError(t, err)
	for rows.Next() {
		var id string
		require.NoError(t, rows.Scan(&id))
		want = append(want, id)
	}
	require.NoError(t, rows.Err())
	require.Len(t, want, 10)
	require.Equal(t, want, ids)

	byKind := map[string]tyreHistoryEntryBody{}
	for _, e := range body.Entries {
		byKind[e.Kind] = e
	}
	rr := byKind["RETREAD_RETURNED"]
	require.Equal(t, "History Retreaders", *rr.DepotName)
	require.Equal(t, "HIST-RPT", *rr.ReportReference)
	require.Equal(t, 16.0, *rr.TreadMm)
	require.Equal(t, 2, *rr.TurnaroundDays)
	require.Equal(t, 1, *rr.RetreadCount)
	require.Equal(t, "History Retread", *rr.PatternName)
	require.Equal(t, "History New", *rr.PreviousPatternName)
	rm := byKind["REMOVED"]
	require.Equal(t, int64(101000), *rm.OdometerKm)
	require.Equal(t, int64(1000), *rm.DistanceKm)
	require.Equal(t, "MEASURED", *rm.DistanceSource)
	require.Equal(t, "worn", *rm.RemovalReason)
	require.Nil(t, rm.RecordedBy, "a fitment planted closed names no one who closed it")
	ft := byKind["FITTED"]
	require.Equal(t, f.ControllerName, *ft.RecordedBy)
	require.Equal(t, "UNKNOWN", *ft.MountOrientation)
	require.Equal(t, int64(100000), *ft.OdometerKm)
	require.Nil(t, byKind["READING"].TreadMm)
	br := byKind["BRANDED"]
	require.Equal(t, f.Code, *br.DisplayCode)
	require.False(t, br.Marked)

	raw := rec.Body.String()
	for _, s := range []string{`"retreadCost":"2450.00"`, `"casingValue":"1200.00"`, `"proceeds":"950.00"`, `"treadsMm":[]`} {
		require.Contains(t, raw, s)
	}
}

func TestTyreHistoryOfATyreWithNothingRecorded(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "tyre-history-empty")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	tyre := plantTyre(t, ctx, admin, tenantID, "HIST-EMPTY-"+uuid.NewString()[:8], nil)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := get(t, h, historyPath(tyre.String()), tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), `"entries":[]`)
}

// FR-FIT-011, FR-TYR-015: a transfer reads from its origin to its
// destination, its back-date reason apart from a reason of its own.
func TestTyreHistoryRelaysATransfer(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "tyre-history-transfer")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	var depotA, depotB uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.depot (tenant_id, name, type) VALUES ($1, 'Hist A', 'DEPOT') RETURNING id`,
		tenantID).Scan(&depotA))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.depot (tenant_id, name, type) VALUES ($1, 'Hist B', 'STORE') RETURNING id`,
		tenantID).Scan(&depotB))
	var name string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT display_name FROM app.app_user WHERE id = $1`, controller).Scan(&name))
	tyre := plantTyreAt(t, ctx, admin, tenantID, "HIST-XFER-"+uuid.NewString()[:8], "IN_STOCK", &depotA)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	day := tenantDateAgo(t, ctx, admin, tenantID, 2)

	rec := post(t, h, transferPath(tyre), tenantID.String(), controller.String(),
		fmt.Sprintf(`{"toDepotId":%q,"occurredOn":%q,"backdateReason":"moved on the bakkie"}`, depotB, day))
	require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())

	rec = get(t, h, historyPath(tyre.String()), tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var body tyreHistoryBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Len(t, body.Entries, 1)
	e := body.Entries[0]
	require.Equal(t, "TRANSFERRED", e.Kind)
	require.Equal(t, ptr("Hist B"), e.DepotName)
	require.Equal(t, ptr("Hist A"), e.FromDepotName)
	require.Equal(t, ptr("moved on the bakkie"), e.BackdateReason)
	require.Nil(t, e.Reason)
	require.Equal(t, ptr(name), e.RecordedBy)
	require.True(t, strings.HasSuffix(e.OccurredAt, "Z"), "occurredAt %s is not UTC", e.OccurredAt)
}

func TestTyreHistoryRelaysAFixtureTyre(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	requireSeed(t, ctx, admin)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := get(t, h, historyPath(seedID("tyre1").String()), bacTenant, seedID("controller1").String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var body tyreHistoryBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Len(t, body.Entries, 3)
	require.Equal(t, "READING", body.Entries[0].Kind)
	require.Equal(t, "READING", body.Entries[1].Kind)
	require.Equal(t, "FITTED", body.Entries[2].Kind)
	require.Nil(t, body.Entries[2].RecordedBy)

	for i, insp := range []string{"insp1", "insp0"} {
		e := body.Entries[i]
		require.Equal(t, seedID(insp).String(), *e.InspectionID)
		var treads []float64
		var anatomy []string
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT measurements::float8[], anatomy::text[] FROM app.v_tyre_history
			  WHERE tyre_id = $1 AND inspection_id = $2`, seedID("tyre1"), seedID(insp)).Scan(&treads, &anatomy))
		require.NotEmpty(t, treads)
		require.Equal(t, treads, e.TreadsMm)
		require.Equal(t, anatomy, e.TreadAnatomy)
		require.False(t, *e.OrientationKnown)
	}
}
