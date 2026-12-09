package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"maps"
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
)

type tyreBody struct {
	ID            string  `json:"id"`
	DisplayCode   string  `json:"displayCode"`
	State         string  `json:"state"`
	Status        string  `json:"status"`
	RetreadCount  int     `json:"retreadCount"`
	SizeName      *string `json:"sizeName"`
	BrandName     *string `json:"brandName"`
	PatternName   *string `json:"patternName"`
	ReceivedDate  *string `json:"receivedDate"`
	AwaitingCost  bool    `json:"awaitingCost"`
	PurchasePrice *string `json:"purchasePrice"`
	RandPerMm     *string `json:"randPerMm"`
	CasingValue   *string `json:"casingValue"`
	ReceiptID     *string `json:"receiptId"`
	// A pointer, so a response that carries no flag reads nil, not false.
	CodePending *bool   `json:"codePending"`
	DepotID     *string `json:"depotId"`
	DepotName   *string `json:"depotName"`
}

type tyresListBody struct {
	Tyres       []tyreBody `json:"tyres"`
	CodesToMark *int       `json:"codesToMark"`
}

// plantTyre inserts a tyre directly through the admin connection, the way
// every other fixture in this package plants data (httpapi_test.go's
// plantCaptureFixture): app.receive_tyres needs a tenant bound in session
// state that the admin connection does not carry, so a fixture cannot drive
// it directly regardless of which handlers exist.
func plantTyre(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, code string, purchasePrice *string) uuid.UUID {
	t.Helper()
	var tyreID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.tyre (tenant_id, display_code, purchase_price, new_tread_mm, rand_per_mm)
		 VALUES ($1, $2, $3::numeric, 14.0, 250.0000) RETURNING id`,
		tenantID, code, purchasePrice,
	).Scan(&tyreID))
	return tyreID
}

// plantScrappedTyre plants a tyre with no purchase price that has already
// left the estate, the case that distinguishes app.v_tyre_awaiting_cost's
// actual predicate (migration 000012: purchase_price IS NULL AND state NOT
// IN ('SCRAPPED','LOST','SOLD')) from a bare "purchase_price IS NULL" check.
func plantScrappedTyre(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, code string) uuid.UUID {
	t.Helper()
	var tyreID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.tyre (tenant_id, display_code, new_tread_mm, state)
		 VALUES ($1, $2, 14.0, 'SCRAPPED') RETURNING id`,
		tenantID, code,
	).Scan(&tyreID))
	return tyreID
}

// plantBrandedEvent records the dated event app.tyre_for_code resolves
// through (FR-TYR-042), in the same shape app.receive_tyres writes it
// (migration 000031).
func plantBrandedEvent(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID, tyreID uuid.UUID, code string, occurredAt time.Time) {
	t.Helper()
	_, err := admin.Exec(ctx,
		`INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at, payload)
		 VALUES ($1, $2, 'BRANDED', $3, jsonb_build_object('display_code', $4::text))`,
		tenantID, tyreID, occurredAt, code)
	require.NoError(t, err)
}

// receiveCatalogue is what app.receive_tyres requires a receive to name
// (FR-TYR-031). plantTenant's tenants start with an empty catalogue and no
// threshold policy, so one size and one NEW pattern serve any tread above
// zero.
type receiveCatalogue struct {
	sizeID, patternID uuid.UUID
}

func plantReceiveCatalogue(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) receiveCatalogue {
	t.Helper()
	var c receiveCatalogue
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.tyre_size (tenant_id, name) VALUES ($1, '315/80R22.5') RETURNING id`,
		tenantID).Scan(&c.sizeID))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.tyre_pattern (tenant_id, name, applies_to) VALUES ($1, 'RECEIVE-TEST', 'NEW') RETURNING id`,
		tenantID).Scan(&c.patternID))
	return c
}

// body is a receive naming c's entries and a 14.0 mm new tread, with fields
// laid over it. A nil value sends JSON null, which the handler reads as an
// absent field.
func (c receiveCatalogue) body(t *testing.T, fields map[string]any) string {
	t.Helper()
	b := map[string]any{
		"sizeId":     c.sizeID.String(),
		"patternId":  c.patternID.String(),
		"newTreadMm": "14.0",
	}
	maps.Copy(b, fields)
	raw, err := json.Marshal(b)
	require.NoError(t, err)
	return string(raw)
}

// The register is gated on ManageAssets, not ViewFleet: a TECHNICIAN reads
// the fleet but does not act on assets, so it is refused here exactly like a
// DRIVER (FR-AUT-005's "what may be asked for", not only what comes back).
func TestListTyresIsCapabilityGated(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "tyres-gate")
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
			rec := get(t, h, "/api/tyres", tenantID.String(), userID.String())
			require.Equal(t, tt.want, rec.Code, rec.Body.String())
		})
	}
}

// Tenant isolation lives in the database (CLAUDE.md rule 1); this is the
// handler-level proof that the register never crosses it.
func TestListTyresScopedToTenant(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantA, _ := plantTenant(t, ctx, admin, "tyres-a")
	tenantB, _ := plantTenant(t, ctx, admin, "tyres-b")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	suffix := uuid.NewString()[:8]
	codeA, codeB := "TYRE-A-"+suffix, "TYRE-B-"+suffix
	plantTyre(t, ctx, admin, tenantA, codeA, nil)
	plantTyre(t, ctx, admin, tenantB, codeB, nil)

	controllerA := plantUser(t, ctx, admin, tenantA, auth.RoleController)
	rec := get(t, h, "/api/tyres", tenantA.String(), controllerA.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	var body tyresListBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	var codes []string
	for _, ty := range body.Tyres {
		codes = append(codes, ty.DisplayCode)
	}
	require.Contains(t, codes, codeA)
	require.NotContains(t, codes, codeB, "tenant A's response must never contain tenant B's tyre")
}

// FR-TYR-042: a display code is reissued once a tyre leaves the estate, so
// resolving one to a tyre only makes sense for a specific date.
func TestListTyresCodeAndDateLookup(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "tyres-code")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	suffix := uuid.NewString()[:8]
	code := "CODE-" + suffix
	tyreID := plantTyre(t, ctx, admin, tenantID, code, nil)
	brandedAt := time.Now().AddDate(0, 0, -30)
	plantBrandedEvent(t, ctx, admin, tenantID, tyreID, code, brandedAt)

	// On or after the branding event, the code resolves to this tyre alone.
	on := brandedAt.AddDate(0, 0, 1).Format("2006-01-02")
	rec := get(t, h, "/api/tyres?code="+code+"&on="+on, tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var body tyresListBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Len(t, body.Tyres, 1)
	require.Equal(t, tyreID.String(), body.Tyres[0].ID)

	// Before the branding event, the code names nobody yet.
	before := brandedAt.AddDate(0, 0, -1).Format("2006-01-02")
	rec = get(t, h, "/api/tyres?code="+code+"&on="+before, tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Empty(t, body.Tyres)

	// code and on are named together or not at all.
	rec = get(t, h, "/api/tyres?code="+code, tenantID.String(), controller.String())
	require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	rec = get(t, h, "/api/tyres?on="+on, tenantID.String(), controller.String())
	require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())

	// A malformed on is a client mistake refused before any query runs, not
	// a 500 from Postgres failing to cast it to ::date (ADR-0013 decision 5).
	rec = get(t, h, "/api/tyres?code="+code+"&on=not-a-date", tenantID.String(), controller.String())
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "invalid_submission", ref.Code)
	require.Equal(t, "on must be a date as YYYY-MM-DD", ref.Message)

	// Year 0000 parses in Go and fails ::date with 22008 (TYRE-379).
	rec = get(t, h, "/api/tyres?code="+code+"&on=0000-01-01", tenantID.String(), controller.String())
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, refusalBody{Code: "invalid_submission", Message: "on must be a date as YYYY-MM-DD"}, ref)
}

// CFL-002: listTyres's doc comment (tyres.go, the awaitingCost filter and
// the per-row flag must agree) is what this pins, for both a costed and a
// disposed tyre.
func TestListTyresAwaitingCostFilter(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "tyres-awaiting")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	suffix := uuid.NewString()[:8]
	costed := "COSTED-" + suffix
	price := "1500.00"
	plantTyre(t, ctx, admin, tenantID, costed, &price)
	uncosted := "UNCOSTED-" + suffix
	plantTyre(t, ctx, admin, tenantID, uncosted, nil)
	scrapped := "SCRAPPED-" + suffix
	plantScrappedTyre(t, ctx, admin, tenantID, scrapped)

	rec := get(t, h, "/api/tyres?awaitingCost=true", tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var body tyresListBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	var codes []string
	for _, ty := range body.Tyres {
		codes = append(codes, ty.DisplayCode)
	}
	require.Contains(t, codes, uncosted)
	require.NotContains(t, codes, costed, "a tyre with a recorded purchase price is not awaiting cost")
	require.NotContains(t, codes, scrapped, "a disposed tyre is not awaiting cost even with no purchase price recorded")

	// Unfiltered, all three tyres are visible, and each one's own flag must
	// match the set the filter above just proved.
	rec = get(t, h, "/api/tyres", tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	byCode := map[string]tyreBody{}
	for _, ty := range body.Tyres {
		byCode[ty.DisplayCode] = ty
	}
	require.Contains(t, byCode, uncosted)
	require.Contains(t, byCode, costed, "the unfiltered list still shows a costed tyre")
	require.Contains(t, byCode, scrapped, "the unfiltered list still shows a disposed tyre")
	require.True(t, byCode[uncosted].AwaitingCost)
	require.False(t, byCode[costed].AwaitingCost)
	require.False(t, byCode[scrapped].AwaitingCost,
		"a disposed tyre's own flag must not claim it is awaiting cost, even though purchase_price IS NULL alone would say so")
}

// The handler-level half of tyreJSONFor's projection (tyres.go's doc
// comment): money is genuinely sent, not merely absent because the fixture
// forgot to check. tyres_internal_test.go proves the hidden half.
func TestListTyresIncludesMoneyForAViewValuationHolder(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "tyres-money")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	suffix := uuid.NewString()[:8]
	code := "MONEY-" + suffix
	price := "2000.00"
	plantTyre(t, ctx, admin, tenantID, code, &price)

	rec := get(t, h, "/api/tyres", tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var body tyresListBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))

	var found *tyreBody
	for i := range body.Tyres {
		if body.Tyres[i].DisplayCode == code {
			found = &body.Tyres[i]
		}
	}
	require.NotNil(t, found, "the planted tyre must appear in the list")
	require.NotNil(t, found.PurchasePrice)
	require.Equal(t, "2000.00", *found.PurchasePrice)
}

// NFR-PRO-001, BR-VAL-004, U253: each money figure carries its basis, and
// the casing value is the one valuation's, so a retreaded casing reads the
// retreader's figure and not the column it was received on.
func TestListTyresCarriesTheBasisAndTheValuationsCasing(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "tyres-basis")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	suffix := uuid.NewString()[:8]
	price := "2000.00"
	retreaded := plantTyre(t, ctx, admin, tenantID, "BASIS-A-"+suffix, &price)
	_, err := admin.Exec(ctx,
		`UPDATE app.tyre SET cost_source = 'INVOICE', casing_value = 800.00 WHERE id = $1`, retreaded)
	require.NoError(t, err)
	retreader, _ := plantDepotOfType(t, ctx, admin, tenantID, "RETREADER")
	var job uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.retread_job (tenant_id, tyre_id, retreader_depot_id, sent_at)
		 VALUES ($1, $2, $3, current_date - 10) RETURNING id`,
		tenantID, retreaded, retreader).Scan(&job))
	_, err = admin.Exec(ctx,
		`INSERT INTO app.casing_valuation (tenant_id, tyre_id, value, source, retread_job_id, effective_from)
		 VALUES ($1, $2, 900.00, 'RETREADER', $3, current_date - 1)`,
		tenantID, retreaded, job)
	require.NoError(t, err)
	audited := plantTyre(t, ctx, admin, tenantID, "BASIS-B-"+suffix, nil)
	_, err = admin.Exec(ctx, `UPDATE app.tyre SET casing_value = 700.00 WHERE id = $1`, audited)
	require.NoError(t, err)

	rec := get(t, h, "/api/tyres", tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var body struct {
		Tyres []struct {
			ID          string  `json:"id"`
			CostSource  *string `json:"costSource"`
			CasingValue *string `json:"casingValue"`
			CasingBasis *string `json:"casingBasis"`
		} `json:"tyres"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	got := map[string]string{}
	for _, row := range body.Tyres {
		require.NotNil(t, row.CostSource, "tyre %s carries no cost source", row.ID)
		require.NotNil(t, row.CasingValue, "tyre %s carries no casing value", row.ID)
		require.NotNil(t, row.CasingBasis, "tyre %s carries no casing basis", row.ID)
		got[row.ID] = *row.CostSource + " " + *row.CasingValue + " " + *row.CasingBasis
	}
	require.Equal(t, map[string]string{
		retreaded.String(): "INVOICE 900.00 ACTUAL",
		audited.String():   "UNKNOWN 700.00 AUDIT",
	}, got)
}

// BR-VAL-006 (TYRE-240 F3): an accepted retread return re-rates the casing
// from the retread cost and leaves the cost source as the purchase price's,
// so the rate's basis is the retread cost from then on. A casing received as
// a retread, or one the retreader rejected, still rests on its cost source.
func TestListTyresRatesARetreadedCasingOnItsRetreadCost(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "tyres-rate-basis")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	retreader, _ := plantDepotOfType(t, ctx, admin, tenantID, "RETREADER")

	suffix := uuid.NewString()[:8]
	price := "2000.00"
	plant := func(code, source, status string, retreads int) uuid.UUID {
		id := plantTyre(t, ctx, admin, tenantID, code+"-"+suffix, &price)
		_, err := admin.Exec(ctx,
			`UPDATE app.tyre SET cost_source = $2::app.cost_source, status = $3::app.tyre_status,
			        retread_count = $4 WHERE id = $1`,
			id, source, status, retreads)
		require.NoError(t, err)
		return id
	}
	job := func(tyreID uuid.UUID, accepted bool, cost, tread, casing *string) {
		_, err := admin.Exec(ctx,
			`INSERT INTO app.retread_job (tenant_id, tyre_id, retreader_depot_id, sent_at, returned_at,
			                              casing_accepted, retread_cost, post_tread_mm, casing_value)
			 VALUES ($1, $2, $3, current_date - 10, current_date - 2, $4, $5::numeric, $6::numeric, $7::numeric)`,
			tenantID, tyreID, retreader, accepted, cost, tread, casing)
		require.NoError(t, err)
	}
	cost, tread, casing := "1000.00", "16.0", "500.00"
	reRated := plant("RATE-RET", "PRICE_LIST_ESTIMATE", "RETREAD", 1)
	job(reRated, true, &cost, &tread, &casing)
	receivedRetread := plant("RATE-RCV", "INVOICE", "RETREAD", 1)
	rejected := plant("RATE-REJ", "UNKNOWN", "NEW", 0)
	job(rejected, false, nil, nil, nil)

	rec := get(t, h, "/api/tyres", tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var body struct {
		Tyres []struct {
			ID         string  `json:"id"`
			CostSource *string `json:"costSource"`
			RateBasis  *string `json:"rateBasis"`
		} `json:"tyres"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	got := map[string]string{}
	for _, row := range body.Tyres {
		require.NotNil(t, row.CostSource, "tyre %s carries no cost source", row.ID)
		require.NotNil(t, row.RateBasis, "tyre %s carries no rate basis", row.ID)
		got[row.ID] = *row.CostSource + " " + *row.RateBasis
	}
	require.Equal(t, map[string]string{
		reRated.String():         "PRICE_LIST_ESTIMATE RETREAD_COST",
		receivedRetread.String(): "INVOICE INVOICE",
		rejected.String():        "UNKNOWN UNKNOWN",
	}, got)
}

type receivedTyresBody struct {
	Tyres []struct {
		ID          string `json:"id"`
		DisplayCode string `json:"displayCode"`
	} `json:"tyres"`
}

// plantGeneratedPolicyTenant is a tenant under D12's GENERATED display-code
// scheme (BAC's own policy), the counter row app.receive_tyres's issuing
// branch reads is seeded here rather than relying on a seed fixture, per
// plantTenant's own rationale: the Go suite runs against a migrated but
// unseeded database.
//
// display_code_counter.tenant_id (000030) is the one tenant-scoped FK in the
// whole schema with no ON DELETE CASCADE. Every other one has it. Without
// this explicit cleanup, plantTenant's own t.Cleanup (already registered)
// tries to delete the tenant first and dies on
// display_code_counter_tenant_id_fkey; t.Cleanup runs LIFO, so registering
// this one after plantTenant's runs it first.
func plantGeneratedPolicyTenant(t *testing.T, ctx context.Context, admin *pgx.Conn, label, prefix string) uuid.UUID {
	t.Helper()
	tenantID, _ := plantTenant(t, ctx, admin, label)
	_, err := admin.Exec(ctx,
		`UPDATE app.tenant SET display_code_policy = 'GENERATED' WHERE id = $1`, tenantID)
	require.NoError(t, err)
	_, err = admin.Exec(ctx,
		`INSERT INTO app.display_code_counter (tenant_id, prefix) VALUES ($1, $2)`, tenantID, prefix)
	require.NoError(t, err)
	t.Cleanup(func() {
		_, err := admin.Exec(context.Background(),
			`DELETE FROM app.display_code_counter WHERE tenant_id = $1`, tenantID)
		require.NoError(t, err)
	})
	return tenantID
}

// FR-TYR-040: receiving a tyre is the point it becomes trackable. A FREE
// tenant (plantTenant's default policy, migration 000030) brands its own,
// so a hand-typed code is required and forwarded straight through.
func TestReceiveTyresHappyPath(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "receive-happy")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	cat := plantReceiveCatalogue(t, ctx, admin, tenantID)
	code := "RECV-" + uuid.NewString()[:8]
	rec := post(t, h, "/api/tyres", tenantID.String(), controller.String(),
		cat.body(t, map[string]any{"displayCode": code}))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())

	var out receivedTyresBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
	require.Len(t, out.Tyres, 1)
	require.Equal(t, code, out.Tyres[0].DisplayCode)
	require.NotEmpty(t, out.Tyres[0].ID)

	var landedTenant, state string
	var sizeID, patternID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT tenant_id, state::text, size_id, pattern_id FROM app.tyre WHERE id = $1`, out.Tyres[0].ID).
		Scan(&landedTenant, &state, &sizeID, &patternID))
	require.Equal(t, tenantID.String(), landedTenant)
	require.Equal(t, "IN_STOCK", state)
	require.Equal(t, cat.sizeID, sizeID)
	require.Equal(t, cat.patternID, patternID)
}

// TYRE-174 / ADR-0013 decision 5: a value that cannot be read as its type is
// refused in Go before the transaction opens, naming the field, the same
// dateField every sibling date already goes through, for the reason
// instantField's note gives (request.go). "yesterday" is deliberately NOT
// a probe value: Postgres accepts it as a date literal (lane 5's note).
// Year 0000 is one: Go reads it and ::date does not (TYRE-379), so those
// rows carry a whole receive that would otherwise reach the cast.
func TestReceiveTyresRefusesAMalformedDateAs422(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "receive-dates")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	cat := plantReceiveCatalogue(t, ctx, admin, tenantID)

	tests := []struct {
		name, body, wantMessage string
	}{
		{"purchaseDate unparseable", `{"displayCode":"D-` + uuid.NewString()[:8] + `","purchaseDate":"soon"}`,
			"purchaseDate must be a date as YYYY-MM-DD"},
		{"receivedDate in a non-ISO layout", `{"displayCode":"D-` + uuid.NewString()[:8] + `","receivedDate":"31/12/2026"}`,
			"receivedDate must be a date as YYYY-MM-DD"},
		{"purchaseDate in year 0", cat.body(t, map[string]any{"displayCode": "D-" + uuid.NewString()[:8], "purchaseDate": "0000-01-01"}),
			"purchaseDate must be a date as YYYY-MM-DD"},
		{"receivedDate in year 0", cat.body(t, map[string]any{"displayCode": "D-" + uuid.NewString()[:8], "receivedDate": "0000-12-31"}),
			"receivedDate must be a date as YYYY-MM-DD"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			rec := post(t, h, "/api/tyres", tenantID.String(), controller.String(), tt.body)
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, "invalid_submission", ref.Code)
			require.Equal(t, tt.wantMessage, ref.Message)
		})
	}

	// control: the same shape with a well-formed date is minted
	code := "D-" + uuid.NewString()[:8]
	rec := post(t, h, "/api/tyres", tenantID.String(), controller.String(),
		cat.body(t, map[string]any{"displayCode": code, "purchaseDate": " 2026-09-01 ", "receivedDate": "2026-09-02"}))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var purchased, received string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT purchase_date::text, received_date::text FROM app.tyre WHERE tenant_id = $1 AND display_code = $2`,
		tenantID, code).Scan(&purchased, &received))
	require.Equal(t, "2026-09-01", purchased, "the trimmed value is what was bound")
	require.Equal(t, "2026-09-02", received)
}

// ADR-0013 decision 5: an id that does not parse is refused here, naming the
// field, where app.receive_tyres' ::uuid cast would raise a 22P02 canned as
// a 422 that names none (TYRE-379). An absent size or pattern id stays absent
// for the function's own TY011 (TestReceiveTyresRefusesAnIncompleteReceiveAsTY011),
// and an absent brand or depot stays absent too.
func TestReceiveTyresRefusesAnIDThatDoesNotParseAs422(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "receive-ids")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	cat := plantReceiveCatalogue(t, ctx, admin, tenantID)

	for _, tc := range []struct{ field, value string }{
		{"sizeId", "abc"},
		{"patternId", "abc"},
		{"brandId", "abc"},
		{"depotId", "abc"},
		{"sizeId", ""},
		{"brandId", " "},
	} {
		t.Run(tc.field+"="+tc.value, func(t *testing.T) {
			rec := post(t, h, "/api/tyres", tenantID.String(), controller.String(),
				cat.body(t, map[string]any{"displayCode": "ID-" + uuid.NewString()[:8], tc.field: tc.value}))
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, refusalBody{Code: "invalid_submission", Message: tc.field + " must be a uuid"}, ref)
		})
	}
}

// A urn is a form uuid.Parse reads and the ::uuid cast does not, so each id
// given as one is stored as the id it names only because the handler sends
// the parsed id's canonical text on (TYRE-379).
func TestReceiveTyresStoresAnIDGivenAsAURN(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "receive-urn")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	cat := plantReceiveCatalogue(t, ctx, admin, tenantID)
	var brandID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.tyre_brand (tenant_id, name) VALUES ($1, 'RECEIVE-URN') RETURNING id`,
		tenantID).Scan(&brandID))
	depotID, _ := plantDepotOfType(t, ctx, admin, tenantID, "STORE")

	code := "URN-" + uuid.NewString()[:8]
	rec := post(t, h, "/api/tyres", tenantID.String(), controller.String(), cat.body(t, map[string]any{
		"displayCode": code,
		"sizeId":      "urn:uuid:" + cat.sizeID.String(),
		"patternId":   "URN:UUID:" + strings.ToUpper(cat.patternID.String()),
		"brandId":     "urn:uuid:" + brandID.String(),
		"depotId":     "urn:uuid:" + depotID.String(),
	}))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var size, pattern, brand, depot uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT size_id, pattern_id, brand_id, current_depot_id FROM app.tyre WHERE tenant_id = $1 AND display_code = $2`,
		tenantID, code).Scan(&size, &pattern, &brand, &depot))
	require.Equal(t, []uuid.UUID{cat.sizeID, cat.patternID, brandID, depotID}, []uuid.UUID{size, pattern, brand, depot})
}

// FR-TYR-040 as amended (TYRE-418): a received date after the tenant's today
// is app.receive_tyres' own TY011, forwarded verbatim (ADR-0012, TYRE-175).
// Two days ahead stays in the future across a tenant midnight between the
// read and the request; suite section 73b pins the edge at tomorrow.
func TestReceiveTyresRefusesAFutureReceivedDateAsTY011(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "receive-future")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	cat := plantReceiveCatalogue(t, ctx, admin, tenantID)

	var today, ahead string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT app.tenant_today(timezone)::text, (app.tenant_today(timezone) + 2)::text
		   FROM app.tenant WHERE id = $1`, tenantID).Scan(&today, &ahead))

	rec := post(t, h, "/api/tyres", tenantID.String(), controller.String(),
		cat.body(t, map[string]any{"displayCode": "FUT-" + uuid.NewString()[:8], "receivedDate": ahead}))
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "TY011", ref.Code)
	require.Equal(t, "a tyre is received on or before today, never on a future date", ref.Message)

	// control: the same receive dated the tenant's today is minted
	rec = post(t, h, "/api/tyres", tenantID.String(), controller.String(),
		cat.body(t, map[string]any{"displayCode": "FUT-" + uuid.NewString()[:8], "receivedDate": today}))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
}

// A received tyre names its receipt (FR-CFG-041), and one with none, such
// as a tyre received before receipts existed, reads null.
func TestListTyresCarriesTheReceipt(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "tyres-receipt")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	cat := plantReceiveCatalogue(t, ctx, admin, tenantID)

	rec := post(t, h, "/api/tyres", tenantID.String(), controller.String(),
		cat.body(t, map[string]any{"displayCode": "RCPT-" + uuid.NewString()[:8]}))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var received receivedTyresBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &received))
	require.Len(t, received.Tyres, 1)
	var receiptID string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT receipt_id::text FROM app.tyre WHERE id = $1`, received.Tyres[0].ID).Scan(&receiptID))
	loose := plantTyre(t, ctx, admin, tenantID, "LOOSE-"+uuid.NewString()[:8], nil)

	rec = get(t, h, "/api/tyres", tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var list tyresListBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &list))
	seen := map[string]*string{}
	for _, ty := range list.Tyres {
		seen[ty.ID] = ty.ReceiptID
	}
	require.Contains(t, seen, received.Tyres[0].ID)
	require.NotNil(t, seen[received.Tyres[0].ID])
	require.Equal(t, receiptID, *seen[received.Tyres[0].ID])
	require.Contains(t, seen, loose.String())
	require.Nil(t, seen[loose.String()], "a tyre with no receipt reads null")
}

// TYRE-418: an invoice price carries its invoice number to the receipt,
// trimmed as every text field is.
func TestReceiveTyresCarriesAnInvoiceNumber(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "receive-invoice")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	cat := plantReceiveCatalogue(t, ctx, admin, tenantID)
	plantFleetRetreadPolicy(t, ctx, admin, tenantID, 2, "4.0")

	rec := post(t, h, "/api/tyres", tenantID.String(), controller.String(),
		cat.body(t, map[string]any{
			"displayCode": "INV-" + uuid.NewString()[:8], "purchasePrice": "4100.00",
			"costSource": "INVOICE", "invoiceNumber": " INV-9 ",
		}))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var received receivedTyresBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &received))
	require.Len(t, received.Tyres, 1)
	var number, state string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT r.invoice_number, r.price_state::text
		   FROM app.tyre t JOIN app.tyre_receipt r ON r.id = t.receipt_id
		  WHERE t.id = $1`, received.Tyres[0].ID).Scan(&number, &state))
	require.Equal(t, "INV-9", number)
	require.Equal(t, "INVOICED", state)
}

// An invoice number names the invoice a price came from, so with no invoice
// price it is app.receive_tyres' own TY011, forwarded verbatim (ADR-0012).
func TestReceiveTyresRefusesAnInvoiceNumberWithoutAnInvoice(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "receive-invoice-number")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	cat := plantReceiveCatalogue(t, ctx, admin, tenantID)

	rec := post(t, h, "/api/tyres", tenantID.String(), controller.String(),
		cat.body(t, map[string]any{"displayCode": "INVN-" + uuid.NewString()[:8], "invoiceNumber": "INV-1"}))
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "TY011", ref.Code)
	require.Equal(t,
		"an invoice number is recorded with an invoice price; enter the price from the invoice, or leave the invoice number blank",
		ref.Message)
}

// Gated on ManageAssets like the other write paths, a TECHNICIAN holds
// ViewFleet and no more.
func TestReceiveTyresIsCapabilityGated(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "receive-gate")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	tech := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)

	body := `{"displayCode":"GATE-` + uuid.NewString()[:8] + `"}`
	rec := post(t, h, "/api/tyres", tenantID.String(), tech.String(), body)
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
}

// D12: the display-code policy is enforced by app.receive_tyres itself
// (TY011), and its own message is forwarded verbatim (ADR-0012's TY class),
// this pins both directions of the policy through the handler.
func TestReceiveTyresDisplayCodePolicyRefusals(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	// GENERATED (BAC's own policy): a hand-typed code is refused outright,
	// never merely warned about (D12).
	genTenant := plantGeneratedPolicyTenant(t, ctx, admin, "receive-gen", "GEN")
	genController := plantUser(t, ctx, admin, genTenant, auth.RoleController)
	rec := post(t, h, "/api/tyres", genTenant.String(), genController.String(),
		`{"displayCode":"HAND-TYPED"}`)
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "TY011", ref.Code)
	require.Equal(t,
		"this fleet's display codes are issued by the platform; leave the code blank and the next one is assigned",
		ref.Message)

	// FREE (the default): the tenant brands its own, so omitting the code
	// is refused rather than silently generating one.
	freeTenant, _ := plantTenant(t, ctx, admin, "receive-free")
	freeController := plantUser(t, ctx, admin, freeTenant, auth.RoleController)
	rec = post(t, h, "/api/tyres", freeTenant.String(), freeController.String(), `{}`)
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "TY011", ref.Code)
	require.Equal(t, "this fleet brands its own tyres; enter the code branded on the sidewall", ref.Message)
}

// one_active_display_code_per_tenant (000011) scopes uniqueness to ACTIVE
// tyres, but a second receive of the same code while the first is still
// active collides, and ADR-0013 decision 3 names it its own wire code rather
// than a bare conflict.
func TestReceiveTyresDuplicateDisplayCodeIsConflict(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "receive-dup")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	cat := plantReceiveCatalogue(t, ctx, admin, tenantID)
	code := "DUP-" + uuid.NewString()[:8]
	body := cat.body(t, map[string]any{"displayCode": code})
	rec := post(t, h, "/api/tyres", tenantID.String(), controller.String(), body)
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())

	rec = post(t, h, "/api/tyres", tenantID.String(), controller.String(), body)
	require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "display_code_taken", ref.Code)
	require.NotContains(t, rec.Body.String(), "one_active_display_code_per_tenant",
		"the constraint name is translated, never forwarded (ADR-0012)")
}

// An out-of-range quantity must reach app.receive_tyres and be refused as its
// own TY011, not be silently coerced to the COALESCE default of 1 by
// payload()'s omission logic, the bound is the function's rule, and a client
// that sends garbage is told so rather than having a tyre minted from it
// (ADR-0013 decision 5: the bound is not re-checked in Go, but it must not be
// swallowed either). Zero is the case that made Quantity a pointer: it is
// both out of range and Go's zero value, so an int field could not tell it
// apart from an absent key and answered 201 with a tyre minted and a display
// code burned.
func TestReceiveTyresOutOfRangeQuantityIsRefusedNotCoerced(t *testing.T) {
	for _, tc := range []struct {
		name     string
		quantity string
	}{
		{"negative", "-5"},
		{"zero", "0"},
		{"above the bulk bound", "201"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			s, admin := testStore(t, ctx)
			tenantID, _ := plantTenant(t, ctx, admin, "receive-qty-"+tc.name)
			h := httpapi.New(s, httpapi.HeaderActorResolver{})
			controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

			code := "QTY-" + uuid.NewString()[:8]
			rec := post(t, h, "/api/tyres", tenantID.String(), controller.String(),
				`{"quantity":`+tc.quantity+`,"displayCode":"`+code+`"}`)
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, "TY011", ref.Code)
			require.Equal(t, "a receive is between 1 and 200 tyres", ref.Message)

			var landed int
			require.NoError(t, admin.QueryRow(ctx,
				`SELECT count(*) FROM app.tyre WHERE tenant_id = $1`, tenantID).Scan(&landed))
			require.Zero(t, landed, "a refused receive must not have minted a tyre from the coerced default")
		})
	}
}

// The quantity is an int4 in app.receive_tyres, so its Go field is as wide:
// the largest value an int4 holds reaches the function's TY011, and one past
// it is the decoder's refusal (U185), never the cast's canned 422 (TYRE-379).
func TestReceiveTyresQuantityIsReadAsAnInt4(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "receive-qty-int4")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	for _, tc := range []struct {
		quantity string
		status   int
		want     refusalBody
	}{
		{"2147483647", http.StatusUnprocessableEntity, refusalBody{Code: "TY011", Message: "a receive is between 1 and 200 tyres"}},
		{"2147483648", http.StatusBadRequest, refusalBody{Code: "malformed_json", Message: "quantity holds a number this field does not accept"}},
		{"3000000000", http.StatusBadRequest, refusalBody{Code: "malformed_json", Message: "quantity holds a number this field does not accept"}},
	} {
		t.Run(tc.quantity, func(t *testing.T) {
			rec := post(t, h, "/api/tyres", tenantID.String(), controller.String(),
				`{"quantity":`+tc.quantity+`,"displayCode":"QTY-`+uuid.NewString()[:8]+`"}`)
			require.Equal(t, tc.status, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, tc.want, ref)
		})
	}
}

// Postgres stores no NUL in text, and the error it raises is a data
// exception: 22P05 inside a jsonb payload, 22021 in a text parameter. Both
// are a client mistake, so each answers the canned 422 by the class rule,
// never a 500 the capture outbox retries forever, and leaves a warn line
// carrying its SQLSTATE (TYRE-379, U189).
func TestANULInTextIsRefusedAs422(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "nul-text")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	cat := plantReceiveCatalogue(t, ctx, admin, tenantID)

	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })

	for _, tc := range []struct {
		name, method, path, body, sqlstate string
	}{
		{"a display code", http.MethodPost, "/api/tyres",
			cat.body(t, map[string]any{"displayCode": "A\x00B"}), "22P05"},
		// A second key into the same $1::jsonb cast as the display code.
		{"an invoice number", http.MethodPost, "/api/tyres",
			cat.body(t, map[string]any{"displayCode": "NUL-" + uuid.NewString()[:8], "invoiceNumber": "I\x00N"}), "22P05"},
		{"a code lookup", http.MethodGet, "/api/tyres?code=A%00B&on=2026-01-01", "", "22021"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			buf.Reset()
			var rec *httptest.ResponseRecorder
			if tc.method == http.MethodGet {
				rec = get(t, h, tc.path, tenantID.String(), controller.String())
			} else {
				rec = post(t, h, tc.path, tenantID.String(), controller.String(), tc.body)
			}
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, refusalBody{Code: "invalid_submission", Message: "the submission was refused as invalid"}, ref)

			var logged map[string]any
			for line := range strings.Lines(buf.String()) {
				var entry map[string]any
				require.NoError(t, json.Unmarshal([]byte(line), &entry), line)
				if entry["sqlstate"] == tc.sqlstate {
					logged = entry
				}
			}
			require.NotNil(t, logged, "no log line names SQLSTATE %s: %s", tc.sqlstate, buf.String())
			require.Equal(t, "WARN", logged["level"])
			require.Equal(t, "/api/tyres", logged["route"])
			require.NotContains(t, logged, "err", "Postgres's message can echo the caller's value (NFR-PRV-007)")
		})
	}
}

// TYRE-180 F3: displayCode is copied into a row every register, fit picker
// and dispatch screen renders, so it is bounded by maxTextLen like every
// free-text field on a write.
func TestReceiveTyresDisplayCodeTooLongIsRefused(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "receive-code-len")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	tooLong := strings.Repeat("A", 201)
	rec := post(t, h, "/api/tyres", tenantID.String(), controller.String(),
		`{"displayCode":"`+tooLong+`"}`)
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "invalid_submission", ref.Code)
	require.Equal(t, "displayCode is too long", ref.Message)

	var landed int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.tyre WHERE tenant_id = $1`, tenantID).Scan(&landed))
	require.Zero(t, landed, "a refused receive must not have minted a tyre")

	// control: exactly at the bound is accepted.
	cat := plantReceiveCatalogue(t, ctx, admin, tenantID)
	atBound := strings.Repeat("B", 200)
	rec = post(t, h, "/api/tyres", tenantID.String(), controller.String(),
		cat.body(t, map[string]any{"displayCode": atBound}))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
}

// 000053 (FR-TYR-031, FR-CFG-007): what a receive must name is
// app.receive_tyres's rule, refused as TY011 and forwarded verbatim
// (ADR-0012). Another tenant's pattern reads exactly as a missing one: a
// leak would pass every check and fail on the composite foreign key as a
// canned invalid_submission instead.
func TestReceiveTyresRefusesAnIncompleteReceiveAsTY011(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "receive-incomplete")
	otherID, _ := plantTenant(t, ctx, admin, "receive-incomplete-other")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	cat := plantReceiveCatalogue(t, ctx, admin, tenantID)
	other := plantReceiveCatalogue(t, ctx, admin, otherID)
	var ceiling string
	require.NoError(t, admin.QueryRow(ctx, `SELECT app.max_tread_mm()::text`).Scan(&ceiling))

	tests := []struct {
		name, wantMessage string
		fields            map[string]any
	}{
		{"no pattern", "a received tyre needs its pattern; choose one from the catalogue",
			map[string]any{"patternId": nil}},
		{"no size", "a received tyre needs its size; choose one from the catalogue",
			map[string]any{"sizeId": nil}},
		{"no new tread", "a received tyre needs its new tread depth in millimetres",
			map[string]any{"newTreadMm": nil}},
		// A dropped decimal, "250" for "25.0" (TYRE-128 decision 8). The
		// ceiling is read from app.max_tread_mm, the one place it lives.
		{"a new tread above the ceiling",
			"a new tread is in millimetres, above 0 and at most " + ceiling + "; check the depth entered",
			map[string]any{"newTreadMm": "250"}},
		{"another tenant's pattern",
			"that pattern is not in this fleet's active catalogue; choose another, or ask an administrator to add it",
			map[string]any{"patternId": other.patternID.String()}},
		{"a price with no source", "a purchase price needs a cost source; choose invoice or price list estimate",
			map[string]any{"purchasePrice": "1500.00"}},
		{"a price with an UNKNOWN source",
			"a purchase price needs a known cost source; choose invoice or price list estimate",
			map[string]any{"purchasePrice": "1500.00", "costSource": "UNKNOWN"}},
		{"a source with no price",
			"a cost source is recorded with its purchase price; enter the price, or leave the source out until it is known",
			map[string]any{"costSource": "INVOICE"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			fields := map[string]any{"displayCode": "INC-" + uuid.NewString()[:8]}
			maps.Copy(fields, tt.fields)
			rec := post(t, h, "/api/tyres", tenantID.String(), controller.String(), cat.body(t, fields))
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, "TY011", ref.Code)
			require.Equal(t, tt.wantMessage, ref.Message)
		})
	}

	var landed int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.tyre WHERE tenant_id = $1`, tenantID).Scan(&landed))
	require.Zero(t, landed, "a refused receive must not mint a tyre")
}

// U129 (TYRE-421, 000053): with no removal threshold in force a priced
// receive is refused and an unpriced one still lands, unrated. plantTenant
// seeds no policy.
func TestReceiveTyresWithNoThresholdInForceRefusesAPricedReceive(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "receive-no-threshold")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	cat := plantReceiveCatalogue(t, ctx, admin, tenantID)

	var policies int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.threshold_policy WHERE tenant_id = $1`, tenantID).Scan(&policies))
	require.Zero(t, policies, "the premise: this tenant has no threshold policy")

	rec := post(t, h, "/api/tyres", tenantID.String(), controller.String(),
		cat.body(t, map[string]any{
			"displayCode":   "NOTHR-" + uuid.NewString()[:8],
			"purchasePrice": "1500.00", "costSource": "INVOICE",
		}))
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "TY011", ref.Code)
	require.Equal(t,
		"this fleet has no removal threshold configured, so a priced tyre cannot be rated; configure the removal threshold first, or receive the tyre without its price",
		ref.Message)
	var landed int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.tyre WHERE tenant_id = $1`, tenantID).Scan(&landed))
	require.Zero(t, landed, "a refused receive must not mint a tyre")

	code := "NOTHR-" + uuid.NewString()[:8]
	rec = post(t, h, "/api/tyres", tenantID.String(), controller.String(),
		cat.body(t, map[string]any{"displayCode": code, "newTreadMm": "1.0"}))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var price, rate *string
	var tread string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT purchase_price::text, rand_per_mm::text, new_tread_mm::text FROM app.tyre WHERE tenant_id = $1 AND display_code = $2`,
		tenantID, code).Scan(&price, &rate, &tread))
	require.Nil(t, price)
	require.Nil(t, rate, "no threshold, no rate")
	require.Equal(t, "1.0", tread, "no threshold, no tread check")
}

// FR-TYR-041: costing discharges the awaiting-cost backlog CFL-002 names.
func TestSetTyreCostHappyPath(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "cost-happy")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	// plantTenant seeds no policy, and a cost the threshold in force cannot
	// rate is refused (U129), so the tenant needs one.
	plantFleetRetreadPolicy(t, ctx, admin, tenantID, 2, "6.0")

	tyreID := plantTyre(t, ctx, admin, tenantID, "COST-"+uuid.NewString()[:8], nil)
	rec := post(t, h, "/api/tyres/"+tyreID.String()+"/cost", tenantID.String(), controller.String(),
		`{"price":"1500.00","source":"INVOICE"}`)
	require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())

	var price, rate string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT purchase_price::text, rand_per_mm::text FROM app.tyre WHERE id = $1`, tyreID).Scan(&price, &rate))
	require.Equal(t, "1500.00", price)
	// 1500.00 over plantTyre's 14.0 mm less the 6.0 threshold, replacing
	// the 250.0000 plantTyre stores.
	require.Equal(t, "187.5000", rate)
}

func TestSetTyreCostIsCapabilityGated(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "cost-gate")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	tech := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)

	tyreID := plantTyre(t, ctx, admin, tenantID, "COSTGATE-"+uuid.NewString()[:8], nil)
	rec := post(t, h, "/api/tyres/"+tyreID.String()+"/cost", tenantID.String(), tech.String(),
		`{"price":"1500.00","source":"INVOICE"}`)
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
}

// app.set_tyre_cost's own TY013: a second costing is refused rather than
// silently overwriting provenance already recorded (000031's own comment,
// a correction is a decision this surface does not take).
func TestSetTyreCostTwiceIsRefused(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "cost-twice")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	price := "900.00"
	tyreID := plantTyre(t, ctx, admin, tenantID, "COSTTWICE-"+uuid.NewString()[:8], &price)
	rec := post(t, h, "/api/tyres/"+tyreID.String()+"/cost", tenantID.String(), controller.String(),
		`{"price":"1.00","source":"INVOICE"}`)
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "TY013", ref.Code)
	require.Equal(t, "this tyre's cost is already recorded", ref.Message)
}

// Appendix C's disposal vocabulary: a scrap moves a tyre out of the estate
// and records why.
func TestDisposeTyreHappyPath(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "dispose-happy")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	tyreID := plantTyre(t, ctx, admin, tenantID, "DISPOSE-"+uuid.NewString()[:8], nil)
	rec := post(t, h, "/api/tyres/"+tyreID.String()+"/dispose", tenantID.String(), controller.String(),
		`{"disposal":"SCRAPPED","reason":"sidewall breach"}`)
	require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())

	var state string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT state::text FROM app.tyre WHERE id = $1`, tyreID).Scan(&state))
	require.Equal(t, "SCRAPPED", state)
}

func TestDisposeTyreIsCapabilityGated(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "dispose-gate")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	tech := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)

	tyreID := plantTyre(t, ctx, admin, tenantID, "DISPOSEGATE-"+uuid.NewString()[:8], nil)
	rec := post(t, h, "/api/tyres/"+tyreID.String()+"/dispose", tenantID.String(), tech.String(),
		`{"disposal":"SCRAPPED","reason":"sidewall breach"}`)
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
}

// Appendix C: a sale is REMOVED -> SOLD only. A freshly received tyre sits
// IN_STOCK, so a sale attempt is refused by app.dispose_tyre's own
// transition check.
func TestDisposeTyreSaleFromInStockIsRefused(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "dispose-sale")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	tyreID := plantTyre(t, ctx, admin, tenantID, "SALEBAD-"+uuid.NewString()[:8], nil)
	rec := post(t, h, "/api/tyres/"+tyreID.String()+"/dispose", tenantID.String(), controller.String(),
		`{"disposal":"SOLD","proceeds":"100.00"}`)
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "TY012", ref.Code)
	require.Equal(t, "a tyre is sold from REMOVED only; this one is IN_STOCK (Appendix C)", ref.Message)
}

// A disposal's reason lands in append-only tyre_event.reason, so it carries
// the maxTextLen cap, counted in runes (TYRE-307). The TECHNICIAN holds no
// ManageAssets, so its 422 rather than 403 is what proves the cap runs
// before withActor opens a transaction (ADR-0013).
func TestDisposeTyreReasonIsLengthCapped(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "dispose-reason-cap")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	technician := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)

	tests := []struct {
		name       string
		actor      uuid.UUID
		reason     string
		wantStatus int
		wantState  string
	}{
		{"one over the cap is refused", controller, strings.Repeat("x", 201), http.StatusUnprocessableEntity, "IN_STOCK"},
		{"one over the cap is refused before the capability check", technician, strings.Repeat("x", 201), http.StatusUnprocessableEntity, "IN_STOCK"},
		{"exactly at the cap lands", controller, strings.Repeat("x", 200), http.StatusNoContent, "SCRAPPED"},
		{"the cap counts runes, not bytes", controller, strings.Repeat("é", 200), http.StatusNoContent, "SCRAPPED"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			tyreID := plantTyre(t, ctx, admin, tenantID, "DISPOSE-CAP-"+uuid.NewString()[:8], nil)
			rec := post(t, h, "/api/tyres/"+tyreID.String()+"/dispose", tenantID.String(), tt.actor.String(),
				fmt.Sprintf(`{"disposal":"SCRAPPED","reason":%q}`, tt.reason))
			require.Equal(t, tt.wantStatus, rec.Code, rec.Body.String())
			if tt.wantStatus == http.StatusUnprocessableEntity {
				var ref refusalBody
				require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
				require.Equal(t, "invalid_submission", ref.Code)
				require.Equal(t, "reason is too long", ref.Message)
			}

			var state string
			require.NoError(t, admin.QueryRow(ctx,
				`SELECT state::text FROM app.tyre WHERE id = $1`, tyreID).Scan(&state))
			require.Equal(t, tt.wantState, state)

			rows, err := admin.Query(ctx,
				`SELECT reason FROM app.tyre_event WHERE tyre_id = $1 AND type = 'SCRAPPED'`, tyreID)
			require.NoError(t, err)
			reasons, err := pgx.CollectRows(rows, pgx.RowTo[string])
			require.NoError(t, err)
			if tt.wantState == "SCRAPPED" {
				require.Equal(t, []string{tt.reason}, reasons)
			} else {
				require.Empty(t, reasons, "a refused disposal wrote no history")
			}
		})
	}
}

// U7: a path id that does not even parse as a uuid is a malformed request,
// not an invalid submission, so it never reaches app.set_tyre_cost or
// app.dispose_tyre (pathID, TYRE-92).
func TestTyreWriteMalformedIDIsBadRequest(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "malformed-id")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	for _, tt := range []struct{ name, path, body string }{
		{"cost", "/api/tyres/not-a-uuid/cost", `{"price":"1.00","source":"INVOICE"}`},
		{"dispose", "/api/tyres/not-a-uuid/dispose", `{"disposal":"SCRAPPED","reason":"x"}`},
	} {
		t.Run(tt.name, func(t *testing.T) {
			rec := post(t, h, tt.path, tenantID.String(), controller.String(), tt.body)
			require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, "bad_request", ref.Code)
		})
	}
}

// The cross-tenant probe (B4's TestWriteAimedAtAnotherTenantIsRefused shape,
// adapted): every function-backed write here takes the tyre id from the URL
// and the tenant only from the session, so RLS's USING half, not WITH CHECK,
// is what has to refuse a tenant-2 actor naming a tenant-1 id. Every
// function answers 422 TY012 "no such tyre in this fleet" for both a
// genuinely missing id and one RLS has hidden (db/tests/004_tests.sql
// section 39l/39m), so each fixture below is planted so that a leak, RLS
// letting the row through, would make the call SUCCEED instead of merely
// changing the error text: tenant A's tyre is deliberately uncosted for the
// costing probe, deliberately REMOVED (a legal SOLD source) for the disposal
// probe and (with tenant B's own cap and retreader) for the dispatch probe,
// deliberately AT_BREAKDOWN_SUPPLIER for the return probe, and in stock for
// the transfer probe. Any endpoint answering anything but 422 TY012 here
// means the row leaked; the last probe names another fleet's depot instead,
// and answers TY014 (TYRE-100).
func TestTyreWriteCrossTenantIsInvisible(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantA, _ := plantTenant(t, ctx, admin, "crosstenant-a")
	tenantB, _ := plantTenant(t, ctx, admin, "crosstenant-b")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controllerB := plantUser(t, ctx, admin, tenantB, auth.RoleController)

	t.Run("costing", func(t *testing.T) {
		uncostedA := plantTyre(t, ctx, admin, tenantA, "XTEN-COST-"+uuid.NewString()[:8], nil)
		rec := post(t, h, "/api/tyres/"+uncostedA.String()+"/cost", tenantB.String(), controllerB.String(),
			`{"price":"50.00","source":"INVOICE"}`)
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code,
			"tenant B costed tenant A's tyre: RLS leaked the row (got %s)", rec.Body.String())
		var ref refusalBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
		require.Equal(t, "TY012", ref.Code)
		require.Equal(t, "no such tyre in this fleet", ref.Message)

		var stillUncosted *string
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT purchase_price::text FROM app.tyre WHERE id = $1`, uncostedA).Scan(&stillUncosted))
		require.Nil(t, stillUncosted, "tenant A's tyre must not have been priced by tenant B's request")
	})

	t.Run("disposal", func(t *testing.T) {
		removedA := plantTyre(t, ctx, admin, tenantA, "XTEN-DISP-"+uuid.NewString()[:8], nil)
		_, err := admin.Exec(ctx, `UPDATE app.tyre SET state = 'REMOVED' WHERE id = $1`, removedA)
		require.NoError(t, err)

		rec := post(t, h, "/api/tyres/"+removedA.String()+"/dispose", tenantB.String(), controllerB.String(),
			`{"disposal":"SOLD","proceeds":"100.00"}`)
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code,
			"tenant B disposed tenant A's tyre: RLS leaked the row (got %s)", rec.Body.String())
		var ref refusalBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
		require.Equal(t, "TY012", ref.Code)
		require.Equal(t, "no such tyre in this fleet", ref.Message)

		var state string
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT state::text FROM app.tyre WHERE id = $1`, removedA).Scan(&state))
		require.Equal(t, "REMOVED", state, "tenant A's tyre must not have been disposed by tenant B's request")
	})

	// A leak would let this one get all the way to its INSERT: tenant A's
	// casing is REMOVED and has never been retreaded, and the depot named is
	// tenant B's own active RETREADER under tenant B's own cap of 2, so every
	// branch app.dispatch_tyre checks after the tyre lookup passes. The
	// message is pinned as well as the code because a leak answers a
	// DIFFERENT refusal rather than this one reworded. Past the lookup it
	// would reach retread_job's composite (tenant_id, tyre_id) FK, whose pair
	// is unsatisfiable across tenants, and answer 23503.
	t.Run("dispatch", func(t *testing.T) {
		removedA := plantRemovedTyre(t, ctx, admin, tenantA, "XTEN-DISPATCH-"+uuid.NewString()[:8])
		plantFleetRetreadPolicy(t, ctx, admin, tenantB, 2, "4.0")
		retreaderB, _ := plantDepotOfType(t, ctx, admin, tenantB, "RETREADER")

		rec := post(t, h, "/api/tyres/"+removedA.String()+"/dispatch", tenantB.String(), controllerB.String(),
			fmt.Sprintf(`{"destination":"AT_RETREADER","depotId":%q}`, retreaderB))
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code,
			"tenant B dispatched tenant A's tyre: RLS leaked the row (got %s)", rec.Body.String())
		var ref refusalBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
		require.Equal(t, "TY012", ref.Code)
		require.Equal(t, "no such tyre in this fleet", ref.Message)

		var state string
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT state::text FROM app.tyre WHERE id = $1`, removedA).Scan(&state))
		require.Equal(t, "REMOVED", state, "tenant A's casing did not leave its workshop")
		var jobs int
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT count(*) FROM app.retread_job WHERE tyre_id = $1`, removedA).Scan(&jobs))
		require.Zero(t, jobs, "no job was opened against another fleet's casing")
	})

	// A leak would let this one SUCCEED outright: tenant A's casing is at a
	// breakdown supplier, which is one of the two states that restock, and
	// the depot named is tenant B's own active STORE, so the tyre lookup is
	// the only thing left that can refuse it.
	t.Run("return", func(t *testing.T) {
		awayA := plantTyre(t, ctx, admin, tenantA, "XTEN-RETURN-"+uuid.NewString()[:8], nil)
		_, err := admin.Exec(ctx,
			`UPDATE app.tyre SET state = 'AT_BREAKDOWN_SUPPLIER' WHERE id = $1`, awayA)
		require.NoError(t, err)
		storeB, _ := plantDepotOfType(t, ctx, admin, tenantB, "STORE")

		rec := post(t, h, "/api/tyres/"+awayA.String()+"/return", tenantB.String(), controllerB.String(),
			fmt.Sprintf(`{"depotId":%q}`, storeB))
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code,
			"tenant B restocked tenant A's tyre: RLS leaked the row (got %s)", rec.Body.String())
		var ref refusalBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
		require.Equal(t, "TY012", ref.Code)
		require.Equal(t, "no such tyre in this fleet", ref.Message)

		var state string
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT state::text FROM app.tyre WHERE id = $1`, awayA).Scan(&state))
		require.Equal(t, "AT_BREAKDOWN_SUPPLIER", state, "tenant A's casing is still away")
	})

	// A leak would pass every later branch: tenant A's tyre is in stock and
	// the depot named is tenant B's own active STORE, so past the lookup the
	// update would meet the composite depot FK and answer 23503, not this.
	t.Run("transfer", func(t *testing.T) {
		depotA, _ := plantDepotOfType(t, ctx, admin, tenantA, "DEPOT")
		stockA := plantTyreAt(t, ctx, admin, tenantA, "XTEN-XFER-"+uuid.NewString()[:8], "IN_STOCK", &depotA)
		storeB, _ := plantDepotOfType(t, ctx, admin, tenantB, "STORE")

		rec := post(t, h, transferPath(stockA), tenantB.String(), controllerB.String(),
			fmt.Sprintf(`{"toDepotId":%q}`, storeB))
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code,
			"tenant B transferred tenant A's tyre: RLS leaked the row (got %s)", rec.Body.String())
		var ref refusalBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
		require.Equal(t, refusalBody{Code: "TY012", Message: "no such tyre in this fleet"}, ref)

		state, depot, transfers := tyreWhere(t, ctx, admin, stockA)
		require.Equal(t, "IN_STOCK", state)
		require.Equal(t, &depotA, depot, "tenant A's tyre did not move")
		require.Zero(t, transfers)
	})

	// The tyre's own fleet naming another fleet's depot: a leak would find an
	// active STORE that is not the tyre's and meet the tyre's composite depot
	// FK as 23503, so only "no such depot" proves RLS hid it.
	t.Run("transfer to another fleet's depot", func(t *testing.T) {
		controllerA := plantUser(t, ctx, admin, tenantA, auth.RoleController)
		depotA, _ := plantDepotOfType(t, ctx, admin, tenantA, "DEPOT")
		stockA := plantTyreAt(t, ctx, admin, tenantA, "XTEN-XFER-"+uuid.NewString()[:8], "IN_STOCK", &depotA)
		storeB, _ := plantDepotOfType(t, ctx, admin, tenantB, "STORE")

		rec := post(t, h, transferPath(stockA), tenantA.String(), controllerA.String(),
			fmt.Sprintf(`{"toDepotId":%q}`, storeB))
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code,
			"tenant A sent a tyre to tenant B's store: RLS leaked the depot (got %s)", rec.Body.String())
		var ref refusalBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
		require.Equal(t, refusalBody{Code: "TY014", Message: "no such depot in this fleet"}, ref)

		state, depot, transfers := tyreWhere(t, ctx, admin, stockA)
		require.Equal(t, "IN_STOCK", state)
		require.Equal(t, &depotA, depot, "tenant A's tyre did not move")
		require.Zero(t, transfers)
	})
}

// dispatchedBody is POST /api/tyres/{id}/dispatch's answer. The pointer is
// the point: a dispatch to the breakdown supplier opens no retread job, and
// the key is absent rather than null for it.
type dispatchedBody struct {
	RetreadJobID *string `json:"retreadJobId"`
}

// plantRemovedTyre is plantTyre for a casing already off a unit, the one
// state app.dispatch_tyre accepts (Appendix C lists no dispatch out of
// stock, 000033).
func plantRemovedTyre(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, code string) uuid.UUID {
	t.Helper()
	tyreID := plantTyre(t, ctx, admin, tenantID, code, nil)
	_, err := admin.Exec(ctx, `UPDATE app.tyre SET state = 'REMOVED' WHERE id = $1`, tyreID)
	require.NoError(t, err)
	return tyreID
}

// plantFleetRetreadPolicy plants the tenant-wide policy row app.dispatch_tyre
// and app.log_retread_return both resolve (U5: a REMOVED casing has no axle
// class, so the per-class rows cannot govern it). A Go-planted tenant has no
// threshold_policy row, and an absent cap is TY015 rather than unlimited, so
// every dispatch and Log Retread fixture needs this one. The threshold is
// always named so a test can tell the policy's value from any other source
// (rule 5, TYRE-308).
//
// effective_from is -infinity, the tenant's baseline (SRS §5.1, errata E1):
// it is in force at every instant a dispatch or a dated return resolves at,
// and it is the one instant before now() a first row may carry (U70).
func plantFleetRetreadPolicy(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, maxRetreads int, retreadThresholdMm string) {
	t.Helper()
	_, err := admin.Exec(ctx,
		`INSERT INTO app.threshold_policy
		   (tenant_id, operating_group_id, axle_class, max_retreads, retread_threshold_mm, effective_from)
		 VALUES ($1, NULL, NULL, $2, $3::numeric, '-infinity')`,
		tenantID, maxRetreads, retreadThresholdMm)
	require.NoError(t, err)
}

// plantDepotOfType plants one depot of a named type. A dispatch is refused
// unless the depot's type matches the destination (FR-FIT-012/013), so the
// type is this fixture's whole point and never left to the column default.
func plantDepotOfType(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, depotType string) (uuid.UUID, string) {
	t.Helper()
	name := strings.ToLower(depotType) + "-" + uuid.NewString()[:8]
	var depotID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.depot (tenant_id, name, type) VALUES ($1, $2, $3::app.depot_type) RETURNING id`,
		tenantID, name, depotType,
	).Scan(&depotID))
	return depotID, name
}

// tenantToday is the tenant's own civil date (rule 6), which is what
// app.dispatch_tyre and app.log_retread_return compare a sentOn/returnedOn
// against. A test sending the runner's own now()::date instead would pass
// for most of the day and fail either side of a tenant's midnight.
func tenantToday(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) string {
	t.Helper()
	var today string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT app.tenant_today(tn.timezone)::text FROM app.tenant tn WHERE tn.id = $1`,
		tenantID).Scan(&today))
	return today
}

// FR-FIT-011: sending a casing to the retreader is what opens the job the
// retread queue reads, so the two are asserted together, the id the
// dispatch answers is the id the queue lists, and it reads zero days out
// because it left today.
func TestDispatchToRetreaderOpensAJob(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "dispatch-opens-job")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	plantFleetRetreadPolicy(t, ctx, admin, tenantID, 2, "4.0")
	retreader, retreaderName := plantDepotOfType(t, ctx, admin, tenantID, "RETREADER")
	tyreID := plantRemovedTyre(t, ctx, admin, tenantID, "DISPATCH-"+uuid.NewString()[:8])

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := post(t, h, "/api/tyres/"+tyreID.String()+"/dispatch", tenantID.String(), controller.String(),
		fmt.Sprintf(`{"destination":"AT_RETREADER","depotId":%q}`, retreader))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var created dispatchedBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &created))
	require.NotNil(t, created.RetreadJobID, "a dispatch to the retreader opens a job")

	jobsRec := get(t, h, "/api/retread-jobs?open=true", tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, jobsRec.Code, jobsRec.Body.String())
	var jobs []retreadJobBody
	require.NoError(t, json.Unmarshal(jobsRec.Body.Bytes(), &jobs))
	require.Len(t, jobs, 1)
	require.Equal(t, *created.RetreadJobID, jobs[0].ID, "the queue lists the job the dispatch answered")
	require.Equal(t, tyreID.String(), jobs[0].TyreID)
	require.Equal(t, retreaderName, jobs[0].DepotName)
	require.Equal(t, 0, jobs[0].DaysOut, "a casing sent today has been out no days")

	var state string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT state::text FROM app.tyre WHERE id = $1`, tyreID).Scan(&state))
	require.Equal(t, "AT_RETREADER", state)
}

// FR-FIT-013's receipt back, over the round trip a breakdown supplier makes.
// The dispatch is driven through the API too, so the absent retreadJobId is
// asserted on the answer that actually produces one, a breakdown dispatch
// opens no retread job (000033), and the return then puts the casing back
// in stock at the store it names.
func TestReturnToStockFromBreakdownSupplier(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "return-to-stock")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	supplier, _ := plantDepotOfType(t, ctx, admin, tenantID, "BREAKDOWN_SUPPLIER")
	storeDepot, _ := plantDepotOfType(t, ctx, admin, tenantID, "STORE")
	tyreID := plantRemovedTyre(t, ctx, admin, tenantID, "RETURN-"+uuid.NewString()[:8])

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	out := post(t, h, "/api/tyres/"+tyreID.String()+"/dispatch", tenantID.String(), controller.String(),
		fmt.Sprintf(`{"destination":"AT_BREAKDOWN_SUPPLIER","depotId":%q}`, supplier))
	require.Equal(t, http.StatusCreated, out.Code, out.Body.String())
	var dispatched dispatchedBody
	require.NoError(t, json.Unmarshal(out.Body.Bytes(), &dispatched))
	require.Nil(t, dispatched.RetreadJobID, "a breakdown supplier is not a retreader; no job is opened")
	// omitempty, pinned on the wire: the key must be absent rather than a
	// null a client has to special-case, and the struct's nil pointer alone
	// cannot tell the two apart.
	require.NotContains(t, out.Body.String(), "retreadJobId")

	back := post(t, h, "/api/tyres/"+tyreID.String()+"/return", tenantID.String(), controller.String(),
		fmt.Sprintf(`{"depotId":%q}`, storeDepot))
	require.Equal(t, http.StatusNoContent, back.Code, back.Body.String())

	var state string
	var depotID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT state::text, current_depot_id FROM app.tyre WHERE id = $1`, tyreID).Scan(&state, &depotID))
	require.Equal(t, "IN_STOCK", state)
	require.Equal(t, storeDepot, depotID, "the return moved the casing to the store it named")

	var jobs int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.retread_job WHERE tyre_id = $1`, tyreID).Scan(&jobs))
	require.Zero(t, jobs)
}

// TYRE-208 F6: the app.return_tyre_to_stock refusals pinned here (000033),
// not every one it raises: a state that is neither REMOVED nor
// AT_BREAKDOWN_SUPPLIER, and a depot naming something that is not an active
// DEPOT or STORE.
func TestReturnTyreToStockRefusals(t *testing.T) {
	for _, tc := range []struct {
		name string
		// plantTyre plants the tyre in the state this case needs and returns
		// its id.
		plantTyre func(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) uuid.UUID
		// depot plants the depot to name and returns its id and its name,
		// the second needed to pin TY014's message (000033:744-745).
		depot       func(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) (id, name string)
		wantCode    string
		wantMessage string
		wantState   string
	}{
		{
			name: "from IN_STOCK is TY012",
			plantTyre: func(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) uuid.UUID {
				return plantTyre(t, ctx, admin, tenantID, "RET-INSTOCK-"+uuid.NewString()[:8], nil)
			},
			depot: func(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) (string, string) {
				storeDepot, name := plantDepotOfType(t, ctx, admin, tenantID, "STORE")
				return storeDepot.String(), name
			},
			wantCode:    "TY012",
			wantMessage: "this tyre is IN_STOCK; only a removed or returned casing is restocked here",
			wantState:   "IN_STOCK",
		},
		{
			name: "to a depot that is not an active store is TY014",
			plantTyre: func(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) uuid.UUID {
				return plantRemovedTyre(t, ctx, admin, tenantID, "RET-BADDEPOT-"+uuid.NewString()[:8])
			},
			depot: func(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) (string, string) {
				retreader, name := plantDepotOfType(t, ctx, admin, tenantID, "RETREADER")
				return retreader.String(), name
			},
			wantCode:  "TY014",
			wantState: "REMOVED",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			s, admin := testStore(t, ctx)
			tenantID, _ := plantTenant(t, ctx, admin, "return-refusal")
			controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
			h := httpapi.New(s, httpapi.HeaderActorResolver{})

			tyreID := tc.plantTyre(t, ctx, admin, tenantID)
			depotID, depotName := tc.depot(t, ctx, admin, tenantID)
			if tc.wantMessage == "" {
				tc.wantMessage = fmt.Sprintf("%s is not an active depot or store", depotName)
			}
			rec := post(t, h, "/api/tyres/"+tyreID.String()+"/return", tenantID.String(), controller.String(),
				fmt.Sprintf(`{"depotId":%q}`, depotID))
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, tc.wantCode, ref.Code)
			require.Equal(t, tc.wantMessage, ref.Message)

			var state string
			require.NoError(t, admin.QueryRow(ctx,
				`SELECT state::text FROM app.tyre WHERE id = $1`, tyreID).Scan(&state))
			require.Equal(t, tc.wantState, state, "a refused return must not have moved the casing")
		})
	}
}

// FR-FIT-016 as amended (U253): a return takes the day it happened and its
// reason, as the unit movements do, and the RETURNED event keeps the reason.
func TestReturnTyreToStockTakesTheDay(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "return-day")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	day := tenantDateAgo(t, ctx, admin, tenantID, 2)
	send := func(tyreID uuid.UUID, body string) *httptest.ResponseRecorder {
		return post(t, h, "/api/tyres/"+tyreID.String()+"/return", tenantID.String(), controller.String(), body)
	}

	tyreID := plantRemovedTyre(t, ctx, admin, tenantID, "RET-DAY-"+uuid.NewString()[:8])
	rec := send(tyreID, fmt.Sprintf(`{"occurredOn":%q,"backdateReason":"yard book"}`, day))
	require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())
	var at time.Time
	var why *string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT occurred_at, reason FROM app.tyre_event WHERE tyre_id = $1 AND type = 'RETURNED'`,
		tyreID).Scan(&at, &why))
	require.True(t, tenantMidnight(t, ctx, admin, tenantID, day).Equal(at),
		"the return landed at %s, not the tenant's start of %s", at, day)
	require.NotNil(t, why)
	require.Equal(t, "yard book", *why)

	other := plantRemovedTyre(t, ctx, admin, tenantID, "RET-DAY-"+uuid.NewString()[:8])
	var ref refusalBody
	rec = send(other, `{"occurredOn":"2026-13-01","backdateReason":"yard book"}`)
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, refusalBody{Code: "invalid_submission", Message: "occurredOn must be a date as YYYY-MM-DD"}, ref)

	rec = send(other, fmt.Sprintf(`{"occurredOn":%q}`, day))
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, refusalBody{Code: "TY014", Message: "a movement recorded for an earlier day records why"}, ref)
}

// plantTyreAt is plantTyre in a named state at a named depot, or at none.
func plantTyreAt(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, code, state string, depot *uuid.UUID) uuid.UUID {
	t.Helper()
	tyreID := plantTyre(t, ctx, admin, tenantID, code, nil)
	_, err := admin.Exec(ctx,
		`UPDATE app.tyre SET state = $2::app.tyre_state, current_depot_id = $3 WHERE id = $1`,
		tyreID, state, depot)
	require.NoError(t, err)
	return tyreID
}

func transferPath(tyreID uuid.UUID) string {
	return "/api/tyres/" + tyreID.String() + "/transfer"
}

// tyreWhere reads a tyre's state and depot, and how many TRANSFERRED events
// it holds, on the admin connection.
func tyreWhere(t *testing.T, ctx context.Context, admin *pgx.Conn, tyreID uuid.UUID) (state string, depot *uuid.UUID, transfers int) {
	t.Helper()
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT t.state::text, t.current_depot_id,
		        (SELECT count(*) FROM app.tyre_event e WHERE e.tyre_id = t.id AND e.type = 'TRANSFERRED')
		   FROM app.tyre t WHERE t.id = $1`, tyreID).Scan(&state, &depot, &transfers))
	return state, depot, transfers
}

// FR-TYR-012: the register names where a tyre is held, and nothing where it
// is not: a fitted tyre is on a unit, and a disposed one keeps the depot it
// left, which would be a false location (spec, Lead's call 13).
func TestListTyresCarriesTheLocation(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "tyres-location")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	storeDepot, storeName := plantDepotOfType(t, ctx, admin, tenantID, "STORE")
	suffix := uuid.NewString()[:8]
	plantTyreAt(t, ctx, admin, tenantID, "LOC-STOCK-"+suffix, "IN_STOCK", &storeDepot)
	plantTyreAt(t, ctx, admin, tenantID, "LOC-NONE-"+suffix, "IN_STOCK", nil)
	plantTyreAt(t, ctx, admin, tenantID, "LOC-SOLD-"+suffix, "SOLD", &storeDepot)
	plantTyreAt(t, ctx, admin, tenantID, "LOC-SCRAP-"+suffix, "SCRAPPED", &storeDepot)
	plantTyreAt(t, ctx, admin, tenantID, "LOC-LOST-"+suffix, "LOST", &storeDepot)
	// A raw write's leftover: every write that fits a tyre clears its depot.
	plantTyreAt(t, ctx, admin, tenantID, "LOC-FIT-"+suffix, "FITTED", &storeDepot)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := get(t, h, "/api/tyres", tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), `"depotId":null`, "an absent location is null, not a missing key")
	var body tyresListBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	byCode := map[string]tyreBody{}
	for _, ty := range body.Tyres {
		byCode[ty.DisplayCode] = ty
	}
	require.Len(t, byCode, 6)
	stock := byCode["LOC-STOCK-"+suffix]
	require.NotNil(t, stock.DepotID)
	require.Equal(t, storeDepot.String(), *stock.DepotID)
	require.NotNil(t, stock.DepotName)
	require.Equal(t, storeName, *stock.DepotName)
	for _, code := range []string{"LOC-NONE-", "LOC-SOLD-", "LOC-SCRAP-", "LOC-LOST-", "LOC-FIT-"} {
		ty := byCode[code+suffix]
		require.Nil(t, ty.DepotID, "%s names a depot id", code)
		require.Nil(t, ty.DepotName, "%s names a depot", code)
	}
}

// listedDepot is one tyre's Location on GET /api/tyres, as id and name.
func listedDepot(t *testing.T, h http.Handler, tenantID, actor, tyreID uuid.UUID) (*string, *string) {
	t.Helper()
	rec := get(t, h, "/api/tyres", tenantID.String(), actor.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var body tyresListBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	for _, ty := range body.Tyres {
		if ty.ID == tyreID.String() {
			return ty.DepotID, ty.DepotName
		}
	}
	require.Failf(t, "tyre not listed", "%s is not on the register", tyreID)
	return nil, nil
}

// A casing taken back from the breakdown supplier keeps the supplier as its
// depot (000067:1157-1159), and a supplier is not where stock is held, so
// the register names no depot and a transfer records no origin (spec, Lead's
// call 13; CR-1).
func TestTransferAfterTheBreakdownSupplierHasNoOrigin(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "transfer-after-supplier")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	supplier, supplierName := plantDepotOfType(t, ctx, admin, tenantID, "BREAKDOWN_SUPPLIER")
	storeDepot, storeName := plantDepotOfType(t, ctx, admin, tenantID, "STORE")
	tyreID := plantRemovedTyre(t, ctx, admin, tenantID, "XFER-SUP-"+uuid.NewString()[:8])
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	out := post(t, h, "/api/tyres/"+tyreID.String()+"/dispatch", tenantID.String(), controller.String(),
		fmt.Sprintf(`{"destination":"AT_BREAKDOWN_SUPPLIER","depotId":%q}`, supplier))
	require.Equal(t, http.StatusCreated, out.Code, out.Body.String())
	// Away at the supplier, the supplier is where the casing is.
	_, name := listedDepot(t, h, tenantID, controller, tyreID)
	require.NotNil(t, name)
	require.Equal(t, supplierName, *name)

	back := post(t, h, "/api/tyres/"+tyreID.String()+"/return", tenantID.String(), controller.String(), `{}`)
	require.Equal(t, http.StatusNoContent, back.Code, back.Body.String())
	_, depot, _ := tyreWhere(t, ctx, admin, tyreID)
	require.Equal(t, &supplier, depot, "the return kept the supplier on record (000067:1157-1159)")
	id, name := listedDepot(t, h, tenantID, controller, tyreID)
	require.Nil(t, id, "a tyre in stock lists the supplier's id")
	require.Nil(t, name, "a tyre in stock lists the supplier as its location")

	rec := post(t, h, transferPath(tyreID), tenantID.String(), controller.String(),
		fmt.Sprintf(`{"toDepotId":%q}`, storeDepot))
	require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())
	var fromDepot *string
	var fromIsNull bool
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT payload ->> 'from_depot_id', payload -> 'from_depot_id' = 'null'::jsonb
		   FROM app.tyre_event WHERE tyre_id = $1 AND type = 'TRANSFERRED'`, tyreID).Scan(&fromDepot, &fromIsNull))
	require.Nil(t, fromDepot, "the transfer recorded the supplier as its origin")
	require.True(t, fromIsNull, "the event's origin key is present and null, as a placing transfer's is")
	_, name = listedDepot(t, h, tenantID, controller, tyreID)
	require.NotNil(t, name)
	require.Equal(t, storeName, *name)
}

// FR-FIT-011: a transfer moves the tyre's depot and records one append-only
// event naming both depots and the actor (pilot audit B12).
func TestTransferTyreMovesItAndRecordsTheEvent(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "transfer-happy")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	depotA, _ := plantDepotOfType(t, ctx, admin, tenantID, "DEPOT")
	storeDepot, _ := plantDepotOfType(t, ctx, admin, tenantID, "STORE")
	tyreID := plantTyreAt(t, ctx, admin, tenantID, "XFER-"+uuid.NewString()[:8], "IN_STOCK", &depotA)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := post(t, h, transferPath(tyreID), tenantID.String(), controller.String(),
		fmt.Sprintf(`{"toDepotId":%q}`, storeDepot))
	require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())
	require.Empty(t, rec.Body.String())

	state, depot, transfers := tyreWhere(t, ctx, admin, tyreID)
	require.Equal(t, "IN_STOCK", state)
	require.NotNil(t, depot)
	require.Equal(t, storeDepot, *depot)
	require.Equal(t, 1, transfers)

	var events int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.tyre_event WHERE tyre_id = $1`, tyreID).Scan(&events))
	require.Equal(t, 1, events, "the transfer is the tyre's one event")
	var typ, from, to, fromDepot, toDepot string
	var reason *string
	var createdBy uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT type, from_state::text, to_state::text, reason,
		        payload ->> 'from_depot_id', payload ->> 'depot_id', created_by
		   FROM app.tyre_event WHERE tyre_id = $1`, tyreID).
		Scan(&typ, &from, &to, &reason, &fromDepot, &toDepot, &createdBy))
	require.Equal(t, "TRANSFERRED", typ)
	require.Equal(t, "IN_STOCK", from)
	require.Equal(t, "IN_STOCK", to)
	require.Nil(t, reason)
	require.Equal(t, depotA.String(), fromDepot)
	require.Equal(t, storeDepot.String(), toDepot)
	require.Equal(t, controller, createdBy)
}

// FR-FIT-016 as amended (U253): a transfer takes the day and its reason as
// Return to stock does, and the request's shape is refused before SQL
// (ADR-0013 decision 5).
func TestTransferTyreTakesTheDay(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "transfer-day")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	depotA, _ := plantDepotOfType(t, ctx, admin, tenantID, "DEPOT")
	storeDepot, _ := plantDepotOfType(t, ctx, admin, tenantID, "STORE")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	day := tenantDateAgo(t, ctx, admin, tenantID, 2)
	send := func(tyreID uuid.UUID, body string) *httptest.ResponseRecorder {
		return post(t, h, transferPath(tyreID), tenantID.String(), controller.String(), body)
	}

	tyreID := plantTyreAt(t, ctx, admin, tenantID, "XFER-DAY-"+uuid.NewString()[:8], "IN_STOCK", &depotA)
	rec := send(tyreID, fmt.Sprintf(`{"toDepotId":%q,"occurredOn":%q,"backdateReason":"yard book"}`, storeDepot, day))
	require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())
	var at time.Time
	var why *string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT occurred_at, reason FROM app.tyre_event WHERE tyre_id = $1 AND type = 'TRANSFERRED'`,
		tyreID).Scan(&at, &why))
	require.True(t, tenantMidnight(t, ctx, admin, tenantID, day).Equal(at),
		"the transfer landed at %s, not the tenant's start of %s", at, day)
	require.NotNil(t, why)
	require.Equal(t, "yard book", *why)

	other := plantTyreAt(t, ctx, admin, tenantID, "XFER-DAY-"+uuid.NewString()[:8], "IN_STOCK", &depotA)
	for _, tc := range []struct {
		name string
		body string
		want refusalBody
	}{
		{"an earlier day with no reason", fmt.Sprintf(`{"toDepotId":%q,"occurredOn":%q}`, storeDepot, day),
			refusalBody{Code: "TY014", Message: "a movement recorded for an earlier day records why"}},
		{"a day that is not a date", fmt.Sprintf(`{"toDepotId":%q,"occurredOn":"2026-13-01"}`, storeDepot),
			refusalBody{Code: "invalid_submission", Message: "occurredOn must be a date as YYYY-MM-DD"}},
		{"no destination", `{}`,
			refusalBody{Code: "invalid_submission", Message: "toDepotId must be a uuid"}},
		{"a reason past the cap", fmt.Sprintf(`{"toDepotId":%q,"backdateReason":%q}`, storeDepot, strings.Repeat("x", 201)),
			refusalBody{Code: "invalid_submission", Message: "backdateReason is too long"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := send(other, tc.body)
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, tc.want, ref)
		})
	}
	var events int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.tyre_event WHERE tyre_id = $1`, other).Scan(&events))
	require.Zero(t, events, "a refused transfer wrote no history")
}

// app.transfer_tyre's refusals (000075), each relayed as 422 with its own
// message, since two branches share each code (docs/lessons.md, 2026-09-01).
func TestTransferTyreRefusals(t *testing.T) {
	for _, tc := range []struct {
		name  string
		state string
		// atDestination puts the tyre at the depot it is sent to.
		atDestination bool
		// destination plants the depot named and returns its id and name.
		destination func(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) (uuid.UUID, string)
		wantCode    string
		// wantMessage is formatted with the destination's name.
		wantMessage string
	}{
		{name: "a fitted tyre", state: "FITTED", destination: storeOf,
			wantCode: "TY012", wantMessage: "this tyre is FITTED; only a tyre in stock is transferred"},
		{name: "a removed casing", state: "REMOVED", destination: storeOf,
			wantCode: "TY012", wantMessage: "this tyre is REMOVED; only a tyre in stock is transferred"},
		{name: "to a retreader", state: "IN_STOCK",
			destination: func(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) (uuid.UUID, string) {
				return plantDepotOfType(t, ctx, admin, tenantID, "RETREADER")
			},
			wantCode: "TY014", wantMessage: "%s is not an active depot or store"},
		{name: "to a closed store", state: "IN_STOCK",
			destination: func(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) (uuid.UUID, string) {
				id, name := plantDepotOfType(t, ctx, admin, tenantID, "STORE")
				_, err := admin.Exec(ctx, `UPDATE app.depot SET active = false WHERE id = $1`, id)
				require.NoError(t, err)
				return id, name
			},
			wantCode: "TY014", wantMessage: "%s is not an active depot or store"},
		{name: "to its own depot", state: "IN_STOCK", atDestination: true, destination: storeOf,
			wantCode: "TY014", wantMessage: "this tyre is already at %s"},
		{name: "to no depot in the fleet", state: "IN_STOCK",
			destination: func(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) (uuid.UUID, string) {
				return uuid.New(), ""
			},
			wantCode: "TY014", wantMessage: "no such depot in this fleet"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			s, admin := testStore(t, ctx)
			tenantID, _ := plantTenant(t, ctx, admin, "transfer-refusal")
			controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
			h := httpapi.New(s, httpapi.HeaderActorResolver{})

			destID, destName := tc.destination(t, ctx, admin, tenantID)
			var depot *uuid.UUID
			switch {
			case tc.atDestination:
				depot = &destID
			case tc.state != "FITTED":
				home, _ := plantDepotOfType(t, ctx, admin, tenantID, "DEPOT")
				depot = &home
			}
			tyreID := plantTyreAt(t, ctx, admin, tenantID, "XFER-REF-"+uuid.NewString()[:8], tc.state, depot)

			rec := post(t, h, transferPath(tyreID), tenantID.String(), controller.String(),
				fmt.Sprintf(`{"toDepotId":%q}`, destID))
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, tc.wantCode, ref.Code)
			want := tc.wantMessage
			if strings.Contains(want, "%s") {
				want = fmt.Sprintf(want, destName)
			}
			require.Equal(t, want, ref.Message)

			state, gotDepot, transfers := tyreWhere(t, ctx, admin, tyreID)
			require.Equal(t, tc.state, state)
			require.Equal(t, depot, gotDepot, "a refused transfer moved nothing")
			require.Zero(t, transfers)
		})
	}
}

func storeOf(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) (uuid.UUID, string) {
	return plantDepotOfType(t, ctx, admin, tenantID, "STORE")
}

// U90, D8: a depot manager moves any tyre in the fleet, not only one at
// their own depots, as every asset write does (spec, The owner's answers).
func TestTransferTyreIsTenantWideForADepotManager(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "transfer-manager")
	depotA, _ := plantDepotOfType(t, ctx, admin, tenantID, "DEPOT")
	depotB, _ := plantDepotOfType(t, ctx, admin, tenantID, "DEPOT")
	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	assignDepot(t, ctx, admin, tenantID, manager, depotA)
	tyreID := plantTyreAt(t, ctx, admin, tenantID, "XFER-MGR-"+uuid.NewString()[:8], "IN_STOCK", &depotB)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := post(t, h, transferPath(tyreID), tenantID.String(), manager.String(),
		fmt.Sprintf(`{"toDepotId":%q}`, depotA))
	require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())
	_, depot, _ := tyreWhere(t, ctx, admin, tyreID)
	require.NotNil(t, depot)
	require.Equal(t, depotA, *depot)
}

func TestTransferTyreIsCapabilityGated(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "transfer-gate")
	depotA, _ := plantDepotOfType(t, ctx, admin, tenantID, "DEPOT")
	storeDepot, _ := plantDepotOfType(t, ctx, admin, tenantID, "STORE")
	tyreID := plantTyreAt(t, ctx, admin, tenantID, "XFER-GATE-"+uuid.NewString()[:8], "IN_STOCK", &depotA)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	for _, role := range []auth.Role{auth.RoleTechnician, auth.RoleDriver} {
		t.Run(string(role), func(t *testing.T) {
			actor := plantUser(t, ctx, admin, tenantID, role)
			rec := post(t, h, transferPath(tyreID), tenantID.String(), actor.String(),
				fmt.Sprintf(`{"toDepotId":%q}`, storeDepot))
			require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, refusalBody{Code: "forbidden", Message: "this action is not permitted for this role"}, ref)
		})
	}
	_, depot, transfers := tyreWhere(t, ctx, admin, tyreID)
	require.Equal(t, &depotA, depot)
	require.Zero(t, transfers)
}

// TYRE-208 F6: the dispatch refusals pinned here, not every refusal
// app.dispatch_tyre raises (its in-force body is 000067's). Two rows never
// reach the function: sentOn is refused in Go and an unknown destination at
// the enum cast. Each case needs its own fixture (a shared one would not
// distinguish an IN_STOCK casing from one AT_RETREADER already), so the
// table carries a setup closure per case and a checkAfter closure for the
// tyre's own post-condition (a job count, or its state).
func TestDispatchTyreRefusals(t *testing.T) {
	for _, tc := range []struct {
		name string
		// setup plants whatever this case needs and returns the tyre under
		// test and the request body to send.
		setup    func(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) (tyreID uuid.UUID, body string)
		wantCode string
		// wantMessage empty means no message assertion: 22P02's own text is
		// Postgres's canned wording, not a pinned sentence (ADR-0012). exact
		// false means Contains rather than Equal, for the one case whose
		// message is Go's own field-naming prefix.
		wantMessage string
		exact       bool
		checkAfter  func(t *testing.T, ctx context.Context, admin *pgx.Conn, tyreID uuid.UUID)
	}{
		{
			// U2: Appendix C lists no dispatch out of stock, so a casing
			// still in the store is refused by the transition table rather
			// than by anything here. The cap is planted so that state
			// refusal is the only one this request can meet, without it an
			// unconfigured policy would answer TY015 and the test would pass
			// for the wrong reason.
			name: "from in stock is TY012",
			setup: func(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) (uuid.UUID, string) {
				plantFleetRetreadPolicy(t, ctx, admin, tenantID, 2, "4.0")
				retreader, _ := plantDepotOfType(t, ctx, admin, tenantID, "RETREADER")
				tyreID := plantTyre(t, ctx, admin, tenantID, "IN-STOCK-"+uuid.NewString()[:8], nil)
				return tyreID, fmt.Sprintf(`{"destination":"AT_RETREADER","depotId":%q}`, retreader)
			},
			wantCode:    "TY012",
			wantMessage: "this tyre is IN_STOCK; a dispatch is from REMOVED only",
			exact:       true,
			checkAfter: func(t *testing.T, ctx context.Context, admin *pgx.Conn, tyreID uuid.UUID) {
				var jobs int
				require.NoError(t, admin.QueryRow(ctx,
					`SELECT count(*) FROM app.retread_job WHERE tyre_id = $1`, tyreID).Scan(&jobs))
				require.Zero(t, jobs, "a refused dispatch opens no job")
			},
		},
		{
			// BR-FIT-009 on the way out, and the fail-without-it test for
			// TY015's entry in submitStatus: remove that entry and this
			// answers 500. The message is pinned as well as the code because
			// "no retread policy is configured for this fleet" is also
			// TY015, a code-only assertion would pass against a tenant that
			// merely has no policy row, which is the opposite claim.
			name: "at the retread cap is TY015",
			setup: func(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) (uuid.UUID, string) {
				plantFleetRetreadPolicy(t, ctx, admin, tenantID, 0, "4.0")
				retreader, _ := plantDepotOfType(t, ctx, admin, tenantID, "RETREADER")
				tyreID := plantRemovedTyre(t, ctx, admin, tenantID, "AT-CAP-"+uuid.NewString()[:8])
				return tyreID, fmt.Sprintf(`{"destination":"AT_RETREADER","depotId":%q}`, retreader)
			},
			wantCode: "TY015",
			wantMessage: "this casing has been retreaded 0 time(s), at a cap of 0; " +
				"at its cap it is a purchase, not a retread candidate",
			exact: true,
			checkAfter: func(t *testing.T, ctx context.Context, admin *pgx.Conn, tyreID uuid.UUID) {
				var state string
				require.NoError(t, admin.QueryRow(ctx,
					`SELECT state::text FROM app.tyre WHERE id = $1`, tyreID).Scan(&state))
				require.Equal(t, "REMOVED", state, "a casing at its cap did not leave the workshop")
			},
		},
		{
			// sentOn is parsed in Go before the transaction opens, the way
			// listTyres parses its on, for the reason instantField's note
			// gives (fitments.go).
			name: "malformed sentOn",
			setup: func(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) (uuid.UUID, string) {
				plantFleetRetreadPolicy(t, ctx, admin, tenantID, 2, "4.0")
				retreader, _ := plantDepotOfType(t, ctx, admin, tenantID, "RETREADER")
				tyreID := plantRemovedTyre(t, ctx, admin, tenantID, "BAD-DATE-"+uuid.NewString()[:8])
				return tyreID, fmt.Sprintf(`{"destination":"AT_RETREADER","depotId":%q,"sentOn":"yesterday"}`, retreader)
			},
			wantCode:    "invalid_submission",
			wantMessage: "sentOn",
			checkAfter: func(t *testing.T, ctx context.Context, admin *pgx.Conn, tyreID uuid.UUID) {
				var state string
				require.NoError(t, admin.QueryRow(ctx,
					`SELECT state::text FROM app.tyre WHERE id = $1`, tyreID).Scan(&state))
				require.Equal(t, "REMOVED", state, "the refusal never reached the database")
			},
		},
		{
			// Which states are a dispatch destination is app.dispatch_tyre's
			// list and app.tyre_state's, never a second one kept in step in
			// Go (ADR-0013 d.5): a real tyre state that is not a destination
			// reaches the function and comes back as its own TY012 naming
			// both destinations.
			name: "a destination that is a real state but not one",
			setup: func(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) (uuid.UUID, string) {
				plantFleetRetreadPolicy(t, ctx, admin, tenantID, 2, "4.0")
				retreader, _ := plantDepotOfType(t, ctx, admin, tenantID, "RETREADER")
				tyreID := plantRemovedTyre(t, ctx, admin, tenantID, "DEST-"+uuid.NewString()[:8])
				return tyreID, fmt.Sprintf(`{"destination":"FITTED","depotId":%q}`, retreader)
			},
			wantCode:    "TY012",
			wantMessage: "a dispatch is to the retreader or to the breakdown supplier",
			exact:       true,
			checkAfter: func(t *testing.T, ctx context.Context, admin *pgx.Conn, tyreID uuid.UUID) {
				var state string
				require.NoError(t, admin.QueryRow(ctx,
					`SELECT state::text FROM app.tyre WHERE id = $1`, tyreID).Scan(&state))
				require.Equal(t, "REMOVED", state, "the refusal did not move the casing")
			},
		},
		{
			// The other half of the pair above: a value outside the enum
			// never survives the cast and arrives as 22P02, canned as
			// invalid_submission because the message Postgres wrote is not
			// ours to forward (ADR-0012).
			name: "a destination outside the enum entirely",
			setup: func(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) (uuid.UUID, string) {
				plantFleetRetreadPolicy(t, ctx, admin, tenantID, 2, "4.0")
				retreader, _ := plantDepotOfType(t, ctx, admin, tenantID, "RETREADER")
				tyreID := plantRemovedTyre(t, ctx, admin, tenantID, "DEST2-"+uuid.NewString()[:8])
				return tyreID, fmt.Sprintf(`{"destination":"THE MOON","depotId":%q}`, retreader)
			},
			wantCode: "invalid_submission",
			checkAfter: func(t *testing.T, ctx context.Context, admin *pgx.Conn, tyreID uuid.UUID) {
				var state string
				require.NoError(t, admin.QueryRow(ctx,
					`SELECT state::text FROM app.tyre WHERE id = $1`, tyreID).Scan(&state))
				require.Equal(t, "REMOVED", state, "neither refusal moved the casing")
			},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			s, admin := testStore(t, ctx)
			tenantID, _ := plantTenant(t, ctx, admin, "dispatch-refusal")
			controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
			h := httpapi.New(s, httpapi.HeaderActorResolver{})

			tyreID, body := tc.setup(t, ctx, admin, tenantID)
			rec := post(t, h, "/api/tyres/"+tyreID.String()+"/dispatch", tenantID.String(), controller.String(), body)
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, tc.wantCode, ref.Code)
			if tc.wantMessage != "" {
				if tc.exact {
					require.Equal(t, tc.wantMessage, ref.Message)
				} else {
					require.Contains(t, ref.Message, tc.wantMessage)
				}
			}
			tc.checkAfter(t, ctx, admin, tyreID)
		})
	}
}

// A value too large for its numeric column is Postgres's 22003: a client
// mistake canned as invalid_submission like 22P02, never a 500 the client
// retries (ADR-0012). newTreadMm overflows app.receive_tyres's numeric(4,1)
// local before any rule runs; a price overflows its numeric(12,2) one.
func TestReceiveTyresRefusesAnOverflowingNumberAs422(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "receive-overflow")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	cat := plantReceiveCatalogue(t, ctx, admin, tenantID)

	for _, tc := range []struct {
		name   string
		fields map[string]any
	}{
		{"a tread past numeric(4,1)", map[string]any{"newTreadMm": "1234"}},
		{"a price past numeric(12,2)", map[string]any{"purchasePrice": "12345678901.00", "costSource": "INVOICE"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fields := map[string]any{"displayCode": "OVF-" + uuid.NewString()[:8]}
			maps.Copy(fields, tc.fields)
			rec := post(t, h, "/api/tyres", tenantID.String(), controller.String(), cat.body(t, fields))
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, "invalid_submission", ref.Code)
			require.Equal(t, "the submission was refused as invalid", ref.Message)
			require.NotContains(t, rec.Body.String(), "numeric",
				"Postgres's own message never reaches the wire (ADR-0012)")
		})
	}

	var landed int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.tyre WHERE tenant_id = $1`, tenantID).Scan(&landed))
	require.Zero(t, landed, "a refused receive must not mint a tyre")
}

// TYRE-421: withActor's warn line for a 22003 (refusal.go). The client's own
// price overflow is the case a test can reach.
func TestWithActorLogsANumericOverflowAtWarn(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "overflow-log")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	cat := plantReceiveCatalogue(t, ctx, admin, tenantID)

	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })

	rec := post(t, h, "/api/tyres", tenantID.String(), controller.String(),
		cat.body(t, map[string]any{
			"displayCode":   "OVFLOG-" + uuid.NewString()[:8],
			"purchasePrice": "12345678901.00", "costSource": "INVOICE",
		}))
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())

	var overflow map[string]any
	for line := range strings.Lines(buf.String()) {
		var entry map[string]any
		require.NoError(t, json.Unmarshal([]byte(line), &entry), line)
		if entry["sqlstate"] == "22003" {
			overflow = entry
		}
	}
	require.NotNil(t, overflow, "no log line names SQLSTATE 22003: %s", buf.String())
	require.Equal(t, "WARN", overflow["level"])
	require.Equal(t, tenantID.String(), overflow["tenant"])
}
