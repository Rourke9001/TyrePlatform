package httpapi

import (
	"fmt"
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
	disposals     []string
	status        string
	retreadCount  int
	sizeName      *string
	brandName     *string
	patternName   *string
	receivedDate  *string
	awaitingCost  bool
	codeToMark    bool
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
	ID            string   `json:"id"`
	DisplayCode   string   `json:"displayCode"`
	State         string   `json:"state"`
	Disposals     []string `json:"disposals"`
	Status        string   `json:"status"`
	RetreadCount  int      `json:"retreadCount"`
	SizeName      *string  `json:"sizeName"`
	BrandName     *string  `json:"brandName"`
	PatternName   *string  `json:"patternName"`
	ReceivedDate  *string  `json:"receivedDate"`
	AwaitingCost  bool     `json:"awaitingCost"`
	PurchasePrice *string  `json:"purchasePrice"`
	RandPerMm     *string  `json:"randPerMm"`
	CasingValue   *string  `json:"casingValue"`
	CostSource    *string  `json:"costSource"`
	RateBasis     *string  `json:"rateBasis"`
	CasingBasis   *string  `json:"casingBasis"`
	ReceiptID     *string  `json:"receiptId"`
	CodeToMark    bool     `json:"codePending"`
	DepotID       *string  `json:"depotId"`
	DepotName     *string  `json:"depotName"`
}

func tyreJSONFor(row tyreRow, moneyVisible bool) tyreJSON {
	j := tyreJSON{
		ID:            row.id.String(),
		DisplayCode:   row.displayCode,
		State:         row.state,
		Disposals:     row.disposals,
		Status:        row.status,
		RetreadCount:  row.retreadCount,
		SizeName:      row.sizeName,
		BrandName:     row.brandName,
		PatternName:   row.patternName,
		ReceivedDate:  row.receivedDate,
		AwaitingCost:  row.awaitingCost,
		CodeToMark:    row.codeToMark,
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
	if !moneyVisible {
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
		awaitingOnly, err := boolParam(q, "awaitingCost")
		if refuseInvalid(w, r, err) {
			return
		}
		codesOnly, err := boolParam(q, "codesToMark")
		if refuseInvalid(w, r, err) {
			return
		}
		if (code == "") != (on == "") {
			writeError(ctx, w, http.StatusBadRequest, codeBadRequest,
				"a code lookup names both code and on")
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
		var moneyVisible bool
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ManageAssets); err != nil {
				return err
			}
			moneyVisible = a.Can(auth.ViewValuation)
			sql := `SELECT t.tyre_id, t.display_code, t.state::text, t.disposals::text[], t.status::text,
			               t.retread_count, t.size_name, t.brand_name, t.pattern_name,
			               t.received_date::text, t.awaiting_cost,
			               t.purchase_price::text, t.rand_per_mm::text, t.casing_value::text,
			               t.cost_source::text, t.rate_basis, t.casing_basis,
			               t.receipt_id::text, t.code_to_mark,
			               t.depot_id::text, t.depot_name
			          FROM app.v_tyre_register t`
			var args []any
			switch {
			case code != "":
				sql += ` WHERE t.tyre_id IN (SELECT app.tyre_for_code($1, $2::date))`
				args = append(args, code, on)
			case awaitingOnly && codesOnly:
				sql += ` WHERE t.awaiting_cost AND t.code_to_mark`
			case awaitingOnly:
				sql += ` WHERE t.awaiting_cost`
			case codesOnly:
				sql += ` WHERE t.code_to_mark`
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
				if err := rows.Scan(&row.id, &row.displayCode, &row.state, &row.disposals, &row.status,
					&row.retreadCount, &row.sizeName, &row.brandName, &row.patternName,
					&row.receivedDate, &row.awaitingCost,
					&row.purchasePrice, &row.randPerMm, &row.casingValue,
					&row.costSource, &row.rateBasis, &row.casingBasis, &row.receiptID,
					&row.codeToMark, &row.depotID, &row.depotName); err != nil {
					return fmt.Errorf("scanning tyre: %w", err)
				}
				out = append(out, tyreJSONFor(row, moneyVisible))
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
		writeJSON(ctx, w, map[string]any{"tyres": out, "codesToMark": codesToMark, "moneyVisible": moneyVisible})
	}
}
