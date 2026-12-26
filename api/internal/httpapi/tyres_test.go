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
	CodePending   *bool   `json:"codePending"`
	DepotID       *string `json:"depotId"`
	DepotName     *string `json:"depotName"`
}

type tyresListBody struct {
	Tyres        []tyreBody `json:"tyres"`
	CodesToMark  *int       `json:"codesToMark"`
	MoneyVisible bool       `json:"moneyVisible"`
}

func plantTyre(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, code string, purchasePrice *string) uuid.UUID {
	t.Helper()
	var tyreID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.tyre (tenant_id, display_code, purchase_price, cost_source, new_tread_mm, rand_per_mm)
		 VALUES ($1, $2, $3::numeric, (CASE WHEN $3 IS NULL THEN 'UNKNOWN' ELSE 'INVOICE' END)::app.cost_source, 14.0, 250.0000)
		 RETURNING id`,
		tenantID, code, purchasePrice,
	).Scan(&tyreID))
	return tyreID
}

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

func plantBrandedEvent(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID, tyreID uuid.UUID, code string, occurredAt time.Time) {
	t.Helper()
	_, err := admin.Exec(ctx,
		`INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at, payload)
		 VALUES ($1, $2, 'BRANDED', $3, jsonb_build_object('display_code', $4::text))`,
		tenantID, tyreID, occurredAt, code)
	require.NoError(t, err)
}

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

func TestListTyresFindsACodeOnlyFromTheDayItWasBranded(t *testing.T) {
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

	on := brandedAt.AddDate(0, 0, 1).Format("2006-01-02")
	t.Run("a day after the branding finds the tyre", func(t *testing.T) {
		rec := get(t, h, "/api/tyres?code="+code+"&on="+on, tenantID.String(), controller.String())
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var body tyresListBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		require.Len(t, body.Tyres, 1)
		require.Equal(t, tyreID.String(), body.Tyres[0].ID)
	})

	t.Run("a day before the branding finds nothing", func(t *testing.T) {
		before := brandedAt.AddDate(0, 0, -1).Format("2006-01-02")
		rec := get(t, h, "/api/tyres?code="+code+"&on="+before, tenantID.String(), controller.String())
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var body tyresListBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		require.Empty(t, body.Tyres)
	})

	t.Run("a code or a day alone is refused", func(t *testing.T) {
		rec := get(t, h, "/api/tyres?code="+code, tenantID.String(), controller.String())
		require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
		rec = get(t, h, "/api/tyres?on="+on, tenantID.String(), controller.String())
		require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	})

	t.Run("a day that is not a date is refused", func(t *testing.T) {
		rec := get(t, h, "/api/tyres?code="+code+"&on=not-a-date", tenantID.String(), controller.String())
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
		var ref refusalBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
		require.Equal(t, "invalid_submission", ref.Code)
		require.Equal(t, "on must be a date as YYYY-MM-DD", ref.Message)
	})

	t.Run("a day in year 0 is refused", func(t *testing.T) {
		rec := get(t, h, "/api/tyres?code="+code+"&on=0000-01-01", tenantID.String(), controller.String())
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
		var ref refusalBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
		require.Equal(t, refusalBody{Code: "invalid_submission", Message: "on must be a date as YYYY-MM-DD"}, ref)
	})
}

func TestATyreAwaitsItsCostUntilItIsPricedOrDisposed(t *testing.T) {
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

	t.Run("the filter lists only the tyres that wait", func(t *testing.T) {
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
	})

	t.Run("the full list flags only the tyres that wait", func(t *testing.T) {
		rec := get(t, h, "/api/tyres", tenantID.String(), controller.String())
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var body tyresListBody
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
	})
}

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
	require.True(t, body.MoneyVisible)
	require.NotNil(t, found, "the planted tyre must appear in the list")
	require.NotNil(t, found.PurchasePrice)
	require.Equal(t, "2000.00", *found.PurchasePrice)
}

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
		`UPDATE app.tyre SET casing_value = 800.00 WHERE id = $1`, retreaded)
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
		paid := &price
		if source == "UNKNOWN" {
			paid = nil
		}
		id := plantTyre(t, ctx, admin, tenantID, code+"-"+suffix, paid)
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

func TestListTyresCarriesTheDisposalsEachStateAllows(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	tenantID, _ := plantTenant(t, ctx, admin, "tyres-disposals")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	price := "2000.00"
	want := map[string][]string{}
	for state, disposals := range map[string][]string{
		"IN_STOCK": {"SCRAPPED", "LOST"},
		"REMOVED":  {"SCRAPPED", "SOLD", "LOST"},
		"SCRAPPED": {},
	} {
		id := plantTyre(t, ctx, admin, tenantID, "DISPOSE-"+state, &price)
		_, err := admin.Exec(ctx, `UPDATE app.tyre SET state = $2::app.tyre_state WHERE id = $1`, id, state)
		require.NoError(t, err)
		want[id.String()] = disposals
	}

	rec := get(t, h, "/api/tyres", tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var body struct {
		Tyres []struct {
			ID        string   `json:"id"`
			Disposals []string `json:"disposals"`
		} `json:"tyres"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	got := map[string][]string{}
	for _, row := range body.Tyres {
		got[row.ID] = row.Disposals
	}
	require.Equal(t, want, got)
}

type receivedTyresBody struct {
	Tyres []struct {
		ID          string `json:"id"`
		DisplayCode string `json:"displayCode"`
	} `json:"tyres"`
}

func plantGeneratedPolicyTenant(t *testing.T, ctx context.Context, admin *pgx.Conn, label, prefix string) uuid.UUID {
	t.Helper()
	tenantID, _ := plantTenant(t, ctx, admin, label)
	_, err := admin.Exec(ctx,
		`UPDATE app.tenant SET display_code_policy = 'GENERATED' WHERE id = $1`, tenantID)
	require.NoError(t, err)
	_, err = admin.Exec(ctx,
		`INSERT INTO app.display_code_counter (tenant_id, prefix) VALUES ($1, $2)`, tenantID, prefix)
	require.NoError(t, err)
	return tenantID
}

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

	t.Run("a date with spaces around it is stored trimmed", func(t *testing.T) {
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
	})
}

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

	t.Run("a day after today is refused", func(t *testing.T) {
		rec := post(t, h, "/api/tyres", tenantID.String(), controller.String(),
			cat.body(t, map[string]any{"displayCode": "FUT-" + uuid.NewString()[:8], "receivedDate": ahead}))
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
		var ref refusalBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
		require.Equal(t, "TY011", ref.Code)
		require.Equal(t, "a tyre is received on or before today, never on a future date", ref.Message)
	})

	t.Run("the tenant's own today is accepted", func(t *testing.T) {
		rec := post(t, h, "/api/tyres", tenantID.String(), controller.String(),
			cat.body(t, map[string]any{"displayCode": "FUT-" + uuid.NewString()[:8], "receivedDate": today}))
		require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	})
}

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

func TestReceiveTyresStoresATrimmedInvoiceNumberAsInvoiced(t *testing.T) {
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

func TestReceiveTyresTakesACodeOnlyFromAFleetThatBrandsItsOwn(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	t.Run("a fleet with issued codes refuses a typed one", func(t *testing.T) {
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
	})

	t.Run("a fleet that brands its own refuses a blank one", func(t *testing.T) {
		freeTenant, _ := plantTenant(t, ctx, admin, "receive-free")
		freeController := plantUser(t, ctx, admin, freeTenant, auth.RoleController)
		rec := post(t, h, "/api/tyres", freeTenant.String(), freeController.String(), `{}`)
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
		var ref refusalBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
		require.Equal(t, "TY011", ref.Code)
		require.Equal(t, "this fleet brands its own tyres; enter the code branded on the sidewall", ref.Message)
	})
}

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
		{"2147483648", http.StatusBadRequest, refusalBody{Code: "malformed_json", Message: "malformed json"}},
		{"3000000000", http.StatusBadRequest, refusalBody{Code: "malformed_json", Message: "malformed json"}},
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

func TestReceiveTyresTakesADisplayCodeOfAtMost200Characters(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "receive-code-len")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	t.Run("201 characters are refused and no tyre is made", func(t *testing.T) {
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
	})

	t.Run("200 characters are accepted", func(t *testing.T) {
		cat := plantReceiveCatalogue(t, ctx, admin, tenantID)
		atBound := strings.Repeat("B", 200)
		rec := post(t, h, "/api/tyres", tenantID.String(), controller.String(),
			cat.body(t, map[string]any{"displayCode": atBound}))
		require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	})
}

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

	t.Run("no refusal made a tyre", func(t *testing.T) {
		var landed int
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT count(*) FROM app.tyre WHERE tenant_id = $1`, tenantID).Scan(&landed))
		require.Zero(t, landed, "a refused receive must not mint a tyre")
	})
}

func TestReceiveTyresWithNoThresholdInForceTakesOnlyAnUnpricedTyre(t *testing.T) {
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

	t.Run("a priced tyre is refused and none is made", func(t *testing.T) {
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
	})

	t.Run("an unpriced tyre is stored with no rate and no tread check", func(t *testing.T) {
		code := "NOTHR-" + uuid.NewString()[:8]
		rec := post(t, h, "/api/tyres", tenantID.String(), controller.String(),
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
	})
}

func TestSetTyreCostHappyPath(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "cost-happy")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	plantFleetRetreadPolicy(t, ctx, admin, tenantID, 2, "6.0")

	tyreID := plantTyre(t, ctx, admin, tenantID, "COST-"+uuid.NewString()[:8], nil)
	rec := post(t, h, "/api/tyres/"+tyreID.String()+"/cost", tenantID.String(), controller.String(),
		`{"price":"1500.00","source":"INVOICE"}`)
	require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())

	var price, rate string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT purchase_price::text, rand_per_mm::text FROM app.tyre WHERE id = $1`, tyreID).Scan(&price, &rate))
	require.Equal(t, "1500.00", price)
	require.Equal(t, "187.5000", rate, "1500.00 over the 8 mm between the 14 mm new tread and the 6 mm threshold")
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
	require.Equal(t, "a tyre is sold from REMOVED only; this one is IN_STOCK", ref.Message)
}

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

type dispatchedBody struct {
	RetreadJobID *string `json:"retreadJobId"`
}

func plantRemovedTyre(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, code string) uuid.UUID {
	t.Helper()
	tyreID := plantTyre(t, ctx, admin, tenantID, code, nil)
	_, err := admin.Exec(ctx, `UPDATE app.tyre SET state = 'REMOVED' WHERE id = $1`, tyreID)
	require.NoError(t, err)
	return tyreID
}

func plantFleetRetreadPolicy(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, maxRetreads int, retreadThresholdMm string) {
	t.Helper()
	_, err := admin.Exec(ctx,
		`INSERT INTO app.threshold_policy
		   (tenant_id, operating_group_id, axle_class, max_retreads, retread_threshold_mm, effective_from)
		 VALUES ($1, NULL, NULL, $2, $3::numeric, '-infinity')`,
		tenantID, maxRetreads, retreadThresholdMm)
	require.NoError(t, err)
}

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

func tenantToday(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) string {
	t.Helper()
	var today string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT app.tenant_today(tn.timezone)::text FROM app.tenant tn WHERE tn.id = $1`,
		tenantID).Scan(&today))
	return today
}

func TestDispatchToRetreaderOpensAJob(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "dispatch-opens-job")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	plantFleetRetreadPolicy(t, ctx, admin, tenantID, 2, "4.0")
	retreader, retreaderName := plantDepotOfType(t, ctx, admin, tenantID, "RETREADER")
	tyreID := plantRemovedTyre(t, ctx, admin, tenantID, "DISPATCH-"+uuid.NewString()[:8])

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	var created dispatchedBody
	named := t.Run("the answer names the job", func(t *testing.T) {
		rec := post(t, h, "/api/tyres/"+tyreID.String()+"/dispatch", tenantID.String(), controller.String(),
			fmt.Sprintf(`{"destination":"AT_RETREADER","depotId":%q}`, retreader))
		require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())

		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &created))
		require.NotNil(t, created.RetreadJobID, "a dispatch to the retreader opens a job")
	})
	if !named {
		return
	}

	t.Run("the queue lists that job", func(t *testing.T) {
		jobsRec := get(t, h, "/api/retread-jobs?open=true", tenantID.String(), controller.String())
		require.Equal(t, http.StatusOK, jobsRec.Code, jobsRec.Body.String())
		var jobs []retreadJobBody
		require.NoError(t, json.Unmarshal(jobsRec.Body.Bytes(), &jobs))
		require.Len(t, jobs, 1)
		require.Equal(t, *created.RetreadJobID, jobs[0].ID, "the queue lists the job the dispatch answered")
		require.Equal(t, tyreID.String(), jobs[0].TyreID)
		require.Equal(t, retreaderName, jobs[0].DepotName)
		require.Equal(t, 0, jobs[0].DaysOut, "a casing sent today has been out no days")
	})

	t.Run("the casing is at the retreader", func(t *testing.T) {
		var state string
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT state::text FROM app.tyre WHERE id = $1`, tyreID).Scan(&state))
		require.Equal(t, "AT_RETREADER", state)
	})
}

func TestABreakdownSupplierOpensNoJobAndItsTyreReturnsToTheNamedStore(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "return-to-stock")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	supplier, _ := plantDepotOfType(t, ctx, admin, tenantID, "BREAKDOWN_SUPPLIER")
	storeDepot, _ := plantDepotOfType(t, ctx, admin, tenantID, "STORE")
	tyreID := plantRemovedTyre(t, ctx, admin, tenantID, "RETURN-"+uuid.NewString()[:8])

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	t.Run("the dispatch opens no job", func(t *testing.T) {
		out := post(t, h, "/api/tyres/"+tyreID.String()+"/dispatch", tenantID.String(), controller.String(),
			fmt.Sprintf(`{"destination":"AT_BREAKDOWN_SUPPLIER","depotId":%q}`, supplier))
		require.Equal(t, http.StatusCreated, out.Code, out.Body.String())
		var dispatched dispatchedBody
		require.NoError(t, json.Unmarshal(out.Body.Bytes(), &dispatched))
		require.Nil(t, dispatched.RetreadJobID, "a breakdown supplier is not a retreader; no job is opened")
		require.NotContains(t, out.Body.String(), "retreadJobId", "with no job the key is absent, not null")
	})

	t.Run("the return moves the casing to the named store", func(t *testing.T) {
		back := post(t, h, "/api/tyres/"+tyreID.String()+"/return", tenantID.String(), controller.String(),
			fmt.Sprintf(`{"depotId":%q}`, storeDepot))
		require.Equal(t, http.StatusNoContent, back.Code, back.Body.String())

		var state string
		var depotID uuid.UUID
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT state::text, current_depot_id FROM app.tyre WHERE id = $1`, tyreID).Scan(&state, &depotID))
		require.Equal(t, "IN_STOCK", state)
		require.Equal(t, storeDepot, depotID, "the return moved the casing to the store it named")
	})

	t.Run("the round trip leaves no job", func(t *testing.T) {
		var jobs int
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT count(*) FROM app.retread_job WHERE tyre_id = $1`, tyreID).Scan(&jobs))
		require.Zero(t, jobs)
	})
}

func TestReturnTyreToStockRefusals(t *testing.T) {
	for _, tc := range []struct {
		name        string
		plantTyre   func(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) uuid.UUID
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

	other := plantRemovedTyre(t, ctx, admin, tenantID, "RET-DAY-"+uuid.NewString()[:8])
	tyreID := plantRemovedTyre(t, ctx, admin, tenantID, "RET-DAY-"+uuid.NewString()[:8])
	t.Run("the return lands at the tenant's start of that day", func(t *testing.T) {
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
	})

	t.Run("a day that is not a date is refused", func(t *testing.T) {
		rec := send(other, `{"occurredOn":"2026-13-01","backdateReason":"yard book"}`)
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
		var ref refusalBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
		require.Equal(t, refusalBody{Code: "invalid_submission", Message: "occurredOn must be a date as YYYY-MM-DD"}, ref)
	})

	t.Run("an earlier day with no reason is refused", func(t *testing.T) {
		rec := send(other, fmt.Sprintf(`{"occurredOn":%q}`, day))
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
		var ref refusalBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
		require.Equal(t, refusalBody{Code: "TY014", Message: "a movement recorded for an earlier day records why"}, ref)
	})
}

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

func tyreWhere(t *testing.T, ctx context.Context, admin *pgx.Conn, tyreID uuid.UUID) (state string, depot *uuid.UUID, transfers int) {
	t.Helper()
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT t.state::text, t.current_depot_id,
		        (SELECT count(*) FROM app.tyre_event e WHERE e.tyre_id = t.id AND e.type = 'TRANSFERRED')
		   FROM app.tyre t WHERE t.id = $1`, tyreID).Scan(&state, &depot, &transfers))
	return state, depot, transfers
}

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
	plantTyreAt(t, ctx, admin, tenantID, "LOC-FIT-"+suffix, "FITTED", nil)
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

func TestTransferAfterTheBreakdownSupplierHasNoOrigin(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "transfer-after-supplier")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	supplier, supplierName := plantDepotOfType(t, ctx, admin, tenantID, "BREAKDOWN_SUPPLIER")
	storeDepot, storeName := plantDepotOfType(t, ctx, admin, tenantID, "STORE")
	tyreID := plantRemovedTyre(t, ctx, admin, tenantID, "XFER-SUP-"+uuid.NewString()[:8])
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	t.Run("the dispatch lists the supplier as the location", func(t *testing.T) {
		out := post(t, h, "/api/tyres/"+tyreID.String()+"/dispatch", tenantID.String(), controller.String(),
			fmt.Sprintf(`{"destination":"AT_BREAKDOWN_SUPPLIER","depotId":%q}`, supplier))
		require.Equal(t, http.StatusCreated, out.Code, out.Body.String())
		_, name := listedDepot(t, h, tenantID, controller, tyreID)
		require.NotNil(t, name)
		require.Equal(t, supplierName, *name)
	})

	t.Run("the return to stock lists no location", func(t *testing.T) {
		back := post(t, h, "/api/tyres/"+tyreID.String()+"/return", tenantID.String(), controller.String(), `{}`)
		require.Equal(t, http.StatusNoContent, back.Code, back.Body.String())
		_, depot, _ := tyreWhere(t, ctx, admin, tyreID)
		require.Equal(t, &supplier, depot, "a return that names no store leaves the supplier as the recorded depot")
		id, name := listedDepot(t, h, tenantID, controller, tyreID)
		require.Nil(t, id, "a tyre in stock lists the supplier's id")
		require.Nil(t, name, "a tyre in stock lists the supplier as its location")
	})

	t.Run("the transfer records no origin", func(t *testing.T) {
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
		_, name := listedDepot(t, h, tenantID, controller, tyreID)
		require.NotNil(t, name)
		require.Equal(t, storeName, *name)
	})
}

func TestTransferTyreMovesItAndRecordsTheEvent(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "transfer-happy")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	depotA, _ := plantDepotOfType(t, ctx, admin, tenantID, "DEPOT")
	storeDepot, _ := plantDepotOfType(t, ctx, admin, tenantID, "STORE")
	tyreID := plantTyreAt(t, ctx, admin, tenantID, "XFER-"+uuid.NewString()[:8], "IN_STOCK", &depotA)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	t.Run("the tyre is at the named store", func(t *testing.T) {
		rec := post(t, h, transferPath(tyreID), tenantID.String(), controller.String(),
			fmt.Sprintf(`{"toDepotId":%q}`, storeDepot))
		require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())
		require.Empty(t, rec.Body.String())

		state, depot, transfers := tyreWhere(t, ctx, admin, tyreID)
		require.Equal(t, "IN_STOCK", state)
		require.NotNil(t, depot)
		require.Equal(t, storeDepot, *depot)
		require.Equal(t, 1, transfers)
	})

	t.Run("its one event names both depots and the actor", func(t *testing.T) {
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
	})
}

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

	t.Run("the transfer lands at the tenant's start of that day", func(t *testing.T) {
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
	})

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
	t.Run("a refused transfer writes no history", func(t *testing.T) {
		var events int
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT count(*) FROM app.tyre_event WHERE tyre_id = $1`, other).Scan(&events))
		require.Zero(t, events, "a refused transfer wrote no history")
	})
}

func TestTransferTyreRefusals(t *testing.T) {
	for _, tc := range []struct {
		name          string
		state         string
		atDestination bool
		destination   func(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) (uuid.UUID, string)
		wantCode      string
		wantMessage   string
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

func TestTransferTyreIsTenantWideForADepotManager(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "transfer-manager")
	depotA, _ := plantDepotOfType(t, ctx, admin, tenantID, "DEPOT")
	depotB, _ := plantDepotOfType(t, ctx, admin, tenantID, "DEPOT")
	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	joinDepot(t, ctx, admin, tenantID, manager, depotA)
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
	t.Run("the tyre did not move", func(t *testing.T) {
		_, depot, transfers := tyreWhere(t, ctx, admin, tyreID)
		require.Equal(t, &depotA, depot)
		require.Zero(t, transfers)
	})
}

func TestDispatchTyreRefusals(t *testing.T) {
	for _, tc := range []struct {
		name        string
		setup       func(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) (tyreID uuid.UUID, body string)
		wantCode    string
		wantMessage string
		exact       bool
		checkAfter  func(t *testing.T, ctx context.Context, admin *pgx.Conn, tyreID uuid.UUID)
	}{
		{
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

	t.Run("no refusal made a tyre", func(t *testing.T) {
		var landed int
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT count(*) FROM app.tyre WHERE tenant_id = $1`, tenantID).Scan(&landed))
		require.Zero(t, landed, "a refused receive must not mint a tyre")
	})
}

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
	require.Equal(t, "/api/tyres", overflow["route"])
	require.NotContains(t, buf.String(), "12345678901.00", "the log holds the caller's value")
}
