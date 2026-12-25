package httpapi

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/store"
)

type tyreRow struct {
	id            uuid.UUID
	displayCode   string
	state         string
	status        string
	retreadCount  int
	sizeName      *string
	brandName     *string
	patternName   *string
	receivedDate  *string
	awaitingCost  bool
	codePending   bool
	purchasePrice *string
	randPerMm     *string
	casingValue   *string
	costSource    *string
	rateBasis     *string
	casingBasis   *string
	receiptID     *string
	depotID       *string
	depotName     *string
}

type tyreJSON struct {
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
	PurchasePrice *string `json:"purchasePrice,omitempty"`
	RandPerMm     *string `json:"randPerMm,omitempty"`
	CasingValue   *string `json:"casingValue,omitempty"`
	CostSource    *string `json:"costSource,omitempty"`
	RateBasis     *string `json:"rateBasis,omitempty"`
	CasingBasis   *string `json:"casingBasis,omitempty"`
	ReceiptID     *string `json:"receiptId"`
	CodePending   bool    `json:"codePending"`
	DepotID       *string `json:"depotId"`
	DepotName     *string `json:"depotName"`
}

func tyreJSONFor(row tyreRow, canSeeMoney bool) tyreJSON {
	j := tyreJSON{
		ID:            row.id.String(),
		DisplayCode:   row.displayCode,
		State:         row.state,
		Status:        row.status,
		RetreadCount:  row.retreadCount,
		SizeName:      row.sizeName,
		BrandName:     row.brandName,
		PatternName:   row.patternName,
		ReceivedDate:  row.receivedDate,
		AwaitingCost:  row.awaitingCost,
		CodePending:   row.codePending,
		PurchasePrice: row.purchasePrice,
		RandPerMm:     row.randPerMm,
		CasingValue:   row.casingValue,
		CostSource:    row.costSource,
		RateBasis:     row.rateBasis,
		CasingBasis:   row.casingBasis,
		ReceiptID:     row.receiptID,
		DepotID:       row.depotID,
		DepotName:     row.depotName,
	}
	if !canSeeMoney {
		j.PurchasePrice = nil
		j.RandPerMm = nil
		j.CasingValue = nil
		j.CostSource = nil
		j.RateBasis = nil
		j.CasingBasis = nil
	}
	return j
}

func listTyres(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		q := r.URL.Query()
		code, on := q.Get("code"), q.Get("on")
		awaitingOnly := q.Get("awaitingCost") == "true"
		codesOnly := q.Get("codesToMark") == "true"
		if (code == "") != (on == "") {
			writeError(ctx, w, http.StatusBadRequest, codeBadRequest,
				"a code lookup names both code and on (FR-TYR-042 resolves by date)")
			return
		}
		if on != "" {
			if !isISODate(on) {
				refuseInvalid(w, r, invalid("on", "must be a date as YYYY-MM-DD"))
				return
			}
		}

		var out []tyreJSON
		var codesToMark int
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.ManageAssets); err != nil {
				return err
			}
			canSeeMoney := a.Can(auth.ViewValuation)
			sql := `SELECT t.id, t.display_code, t.state::text, t.status::text,
			               t.retread_count, s.name, b.name, p.name,
			               t.received_date::text, (v.tyre_id IS NOT NULL),
			               t.purchase_price::text, t.rand_per_mm::text, tv.casing_value::text,
			               t.cost_source::text,
			               CASE WHEN EXISTS (SELECT 1 FROM app.retread_job j
			                                  WHERE j.tyre_id = t.id AND j.returned_at IS NOT NULL
			                                    AND j.casing_accepted)
			                    THEN 'RETREAD_COST' ELSE t.cost_source::text END,
			               tv.casing_basis::text,
			               t.receipt_id::text, (m.tyre_id IS NOT NULL),
			               dp.id::text, dp.name
			          FROM app.tyre t
			          LEFT JOIN app.tyre_size    s ON s.id = t.size_id
			          LEFT JOIN app.tyre_brand   b ON b.id = t.brand_id
			          LEFT JOIN app.tyre_pattern p ON p.id = t.pattern_id
			          LEFT JOIN app.v_tyre_awaiting_cost v ON v.tyre_id = t.id
			          LEFT JOIN app.v_tyre_code_to_mark  m ON m.tyre_id = t.id
			          LEFT JOIN app.v_tyre_valuation    tv ON tv.tyre_id = t.id
			          LEFT JOIN app.depot               dp ON dp.id = t.current_depot_id
			                                              AND t.state NOT IN ('FITTED', 'SCRAPPED', 'SOLD', 'LOST')
			                                              AND (t.state <> 'IN_STOCK' OR dp.type IN ('DEPOT', 'STORE'))`
			var args []any
			switch {
			case code != "":
				sql += ` WHERE t.id IN (SELECT app.tyre_for_code($1, $2::date))`
				args = append(args, code, on)
			case awaitingOnly && codesOnly:
				sql += ` WHERE v.tyre_id IS NOT NULL AND m.tyre_id IS NOT NULL`
			case awaitingOnly:
				sql += ` WHERE v.tyre_id IS NOT NULL`
			case codesOnly:
				sql += ` WHERE m.tyre_id IS NOT NULL`
			}
			sql += ` ORDER BY t.received_date DESC NULLS LAST, t.display_code`
			rows, err := tx.Query(ctx, sql, args...)
			if err != nil {
				return fmt.Errorf("listing tyres: %w", err)
			}
			defer rows.Close()
			out = []tyreJSON{}
			for rows.Next() {
				var row tyreRow
				if err := rows.Scan(&row.id, &row.displayCode, &row.state, &row.status,
					&row.retreadCount, &row.sizeName, &row.brandName, &row.patternName,
					&row.receivedDate, &row.awaitingCost,
					&row.purchasePrice, &row.randPerMm, &row.casingValue,
					&row.costSource, &row.rateBasis, &row.casingBasis, &row.receiptID,
					&row.codePending, &row.depotID, &row.depotName); err != nil {
					return fmt.Errorf("scanning tyre: %w", err)
				}
				out = append(out, tyreJSONFor(row, canSeeMoney))
			}
			if err := rows.Err(); err != nil {
				return fmt.Errorf("listing tyres: %w", err)
			}
			if err := tx.QueryRow(ctx, `SELECT count(*) FROM app.v_tyre_code_to_mark`).Scan(&codesToMark); err != nil {
				return fmt.Errorf("counting codes to mark: %w", err)
			}
			return nil
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, map[string]any{"tyres": out, "codesToMark": codesToMark})
	}
}

type receiveTyresRequest struct {
	Quantity      *int32  `json:"quantity"`
	DisplayCode   *string `json:"displayCode"`
	SizeID        *string `json:"sizeId"`
	BrandID       *string `json:"brandId"`
	PatternID     *string `json:"patternId"`
	PurchaseDate  *string `json:"purchaseDate"`
	PurchasePrice *string `json:"purchasePrice"`
	CostSource    *string `json:"costSource"`
	NewTreadMm    *string `json:"newTreadMm"`
	ReceivedDate  *string `json:"receivedDate"`
	DepotID       *string `json:"depotId"`
	InvoiceNumber *string `json:"invoiceNumber"`
}

func (b receiveTyresRequest) payload() map[string]any {
	p := map[string]any{}
	if b.Quantity != nil {
		p["quantity"] = *b.Quantity
	}
	if b.DisplayCode != nil {
		p["display_code"] = *b.DisplayCode
	}
	if b.SizeID != nil {
		p["size_id"] = *b.SizeID
	}
	if b.BrandID != nil {
		p["brand_id"] = *b.BrandID
	}
	if b.PatternID != nil {
		p["pattern_id"] = *b.PatternID
	}
	if b.PurchaseDate != nil {
		p["purchase_date"] = *b.PurchaseDate
	}
	if b.PurchasePrice != nil {
		p["purchase_price"] = *b.PurchasePrice
	}
	if b.CostSource != nil {
		p["cost_source"] = *b.CostSource
	}
	if b.NewTreadMm != nil {
		p["new_tread_mm"] = *b.NewTreadMm
	}
	if b.ReceivedDate != nil {
		p["received_date"] = *b.ReceivedDate
	}
	if b.DepotID != nil {
		p["depot_id"] = *b.DepotID
	}
	if b.InvoiceNumber != nil {
		p["invoice_number"] = *b.InvoiceNumber
	}
	return p
}

type receivedTyreJSON struct {
	ID          string `json:"id"`
	DisplayCode string `json:"displayCode"`
}

func receiveTyres(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		var body receiveTyresRequest
		if !decodeJSON(w, r, &body) {
			return
		}

		sizeID, err := optionalID("sizeId", body.SizeID)
		if refuseInvalid(w, r, err) {
			return
		}
		body.SizeID = sizeID
		patternID, err := optionalID("patternId", body.PatternID)
		if refuseInvalid(w, r, err) {
			return
		}
		body.PatternID = patternID
		brandID, err := optionalID("brandId", body.BrandID)
		if refuseInvalid(w, r, err) {
			return
		}
		body.BrandID = brandID
		depotID, err := optionalID("depotId", body.DepotID)
		if refuseInvalid(w, r, err) {
			return
		}
		body.DepotID = depotID
		purchaseDate, err := dateField("purchaseDate", body.PurchaseDate)
		if refuseInvalid(w, r, err) {
			return
		}
		body.PurchaseDate = purchaseDate
		receivedDate, err := dateField("receivedDate", body.ReceivedDate)
		if refuseInvalid(w, r, err) {
			return
		}
		body.ReceivedDate = receivedDate
		displayCode, err := text("displayCode", body.DisplayCode)
		if refuseInvalid(w, r, err) {
			return
		}
		body.DisplayCode = displayCode
		invoiceNumber, err := text("invoiceNumber", body.InvoiceNumber)
		if refuseInvalid(w, r, err) {
			return
		}
		body.InvoiceNumber = invoiceNumber

		raw, err := json.Marshal(body.payload())
		if err != nil {
			slog.ErrorContext(ctx, "marshalling receive payload", "err", err)
			writeError(ctx, w, http.StatusInternalServerError, codeInternal, msgInternal)
			return
		}

		received := []receivedTyreJSON{}
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.ManageAssets); err != nil {
				return err
			}
			rows, err := tx.Query(ctx,
				`SELECT tyre_id, display_code FROM app.receive_tyres($1::jsonb)`, raw)
			if err != nil {
				return fmt.Errorf("receiving tyres: %w", err)
			}
			defer rows.Close()
			for rows.Next() {
				var id uuid.UUID
				var code string
				if err := rows.Scan(&id, &code); err != nil {
					return fmt.Errorf("scanning received tyre: %w", err)
				}
				received = append(received, receivedTyreJSON{ID: id.String(), DisplayCode: code})
			}
			return rows.Err()
		})
		if !ok {
			return
		}
		writeStatus(ctx, w, http.StatusCreated, map[string]any{"tyres": received})
	}
}

type setTyreCostRequest struct {
	Price  string `json:"price"`
	Source string `json:"source"`
}

func setTyreCost(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		tyreID, ok := pathID(w, r, "tyreID")
		if !ok {
			return
		}
		var body setTyreCostRequest
		if !decodeJSON(w, r, &body) {
			return
		}
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.ManageAssets); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx,
				`SELECT app.set_tyre_cost($1, $2::numeric, $3::app.cost_source)`,
				tyreID, body.Price, body.Source); err != nil {
				return fmt.Errorf("costing tyre %s: %w", tyreID, err)
			}
			return nil
		})
		if !ok {
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

type disposeTyreRequest struct {
	Disposal string  `json:"disposal"`
	Reason   *string `json:"reason"`
	Proceeds *string `json:"proceeds"`
}

func disposeTyre(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		tyreID, ok := pathID(w, r, "tyreID")
		if !ok {
			return
		}
		var body disposeTyreRequest
		if !decodeJSON(w, r, &body) {
			return
		}
		reason, err := text("reason", body.Reason)
		if refuseInvalid(w, r, err) {
			return
		}
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.ManageAssets); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx,
				`SELECT app.dispose_tyre($1, $2::app.tyre_state, $3, $4::numeric, now())`,
				tyreID, body.Disposal, reason, body.Proceeds); err != nil {
				return fmt.Errorf("disposing tyre %s: %w", tyreID, err)
			}
			return nil
		})
		if !ok {
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

type dispatchTyreRequest struct {
	Destination string  `json:"destination"`
	DepotID     string  `json:"depotId"`
	SentOn      *string `json:"sentOn"`
}

type dispatchTyreResponse struct {
	RetreadJobID *string `json:"retreadJobId,omitempty"`
}

func dispatchTyre(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		tyreID, ok := pathID(w, r, "tyreID")
		if !ok {
			return
		}
		var body dispatchTyreRequest
		if !decodeJSON(w, r, &body) {
			return
		}
		destination, err := requiredText("destination", body.Destination)
		if refuseInvalid(w, r, err) {
			return
		}
		depotID, err := uuidField("depotId", body.DepotID)
		if refuseInvalid(w, r, err) {
			return
		}
		sentOn, err := dateField("sentOn", body.SentOn)
		if refuseInvalid(w, r, err) {
			return
		}

		var jobID *uuid.UUID
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.ManageAssets); err != nil {
				return err
			}
			if err := tx.QueryRow(ctx,
				`SELECT retread_job_id
				   FROM app.dispatch_tyre($1, $2::app.tyre_state, $3, $4::date)`,
				tyreID, destination, depotID, sentOn).Scan(&jobID); err != nil {
				return fmt.Errorf("dispatching tyre %s: %w", tyreID, err)
			}
			return nil
		})
		if !ok {
			return
		}
		var out dispatchTyreResponse
		if jobID != nil {
			opened := jobID.String()
			out.RetreadJobID = &opened
		}
		writeStatus(ctx, w, http.StatusCreated, out)
	}
}

type returnTyreRequest struct {
	DepotID        *string `json:"depotId"`
	OccurredOn     *string `json:"occurredOn"`
	BackdateReason *string `json:"backdateReason"`
}

func returnTyreToStock(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		tyreID, ok := pathID(w, r, "tyreID")
		if !ok {
			return
		}
		var body returnTyreRequest
		if !decodeJSON(w, r, &body) {
			return
		}
		var depotID *uuid.UUID
		if body.DepotID != nil {
			parsed, err := uuidField("depotId", *body.DepotID)
			if refuseInvalid(w, r, err) {
				return
			}
			depotID = &parsed
		}
		occurredOn, err := dateField("occurredOn", body.OccurredOn)
		if refuseInvalid(w, r, err) {
			return
		}
		backdateReason, err := text("backdateReason", body.BackdateReason)
		if refuseInvalid(w, r, err) {
			return
		}
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.ManageAssets); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx,
				`SELECT app.return_tyre_to_stock($1, $2, NULL, $3, $4::date)`,
				tyreID, depotID, backdateReason, occurredOn); err != nil {
				return fmt.Errorf("returning tyre %s to stock: %w", tyreID, err)
			}
			return nil
		})
		if !ok {
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

type transferTyreRequest struct {
	ToDepotID      string  `json:"toDepotId"`
	OccurredOn     *string `json:"occurredOn"`
	BackdateReason *string `json:"backdateReason"`
}

func transferTyre(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		tyreID, ok := pathID(w, r, "tyreID")
		if !ok {
			return
		}
		var body transferTyreRequest
		if !decodeJSON(w, r, &body) {
			return
		}
		toDepotID, err := uuidField("toDepotId", body.ToDepotID)
		if refuseInvalid(w, r, err) {
			return
		}
		occurredOn, err := dateField("occurredOn", body.OccurredOn)
		if refuseInvalid(w, r, err) {
			return
		}
		backdateReason, err := text("backdateReason", body.BackdateReason)
		if refuseInvalid(w, r, err) {
			return
		}
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.ManageAssets); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx,
				`SELECT app.transfer_tyre($1, $2, $3::date, $4)`,
				tyreID, toDepotID, occurredOn, backdateReason); err != nil {
				return fmt.Errorf("transferring tyre %s: %w", tyreID, err)
			}
			return nil
		})
		if !ok {
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}
