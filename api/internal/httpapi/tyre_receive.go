package httpapi

import (
	"fmt"
	"net/http"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/store"
)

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

type receiveTyresPayload struct {
	Quantity      *int32  `json:"quantity,omitempty"`
	DisplayCode   *string `json:"display_code,omitempty"`
	SizeID        *string `json:"size_id,omitempty"`
	BrandID       *string `json:"brand_id,omitempty"`
	PatternID     *string `json:"pattern_id,omitempty"`
	PurchaseDate  *string `json:"purchase_date,omitempty"`
	PurchasePrice *string `json:"purchase_price,omitempty"`
	CostSource    *string `json:"cost_source,omitempty"`
	NewTreadMm    *string `json:"new_tread_mm,omitempty"`
	ReceivedDate  *string `json:"received_date,omitempty"`
	DepotID       *string `json:"depot_id,omitempty"`
	InvoiceNumber *string `json:"invoice_number,omitempty"`
}

func (b receiveTyresRequest) validate() (receiveTyresPayload, error) {
	p := receiveTyresPayload{
		Quantity:      b.Quantity,
		PurchasePrice: b.PurchasePrice,
		CostSource:    b.CostSource,
		NewTreadMm:    b.NewTreadMm,
	}
	for _, f := range []struct {
		into  **string
		check func(string, *string) (*string, error)
		field string
		raw   *string
	}{
		{&p.SizeID, optionalID, "sizeId", b.SizeID},
		{&p.PatternID, optionalID, "patternId", b.PatternID},
		{&p.BrandID, optionalID, "brandId", b.BrandID},
		{&p.DepotID, optionalID, "depotId", b.DepotID},
		{&p.PurchaseDate, dateField, "purchaseDate", b.PurchaseDate},
		{&p.ReceivedDate, dateField, "receivedDate", b.ReceivedDate},
		{&p.DisplayCode, text, "displayCode", b.DisplayCode},
		{&p.InvoiceNumber, text, "invoiceNumber", b.InvoiceNumber},
	} {
		checked, err := f.check(f.field, f.raw)
		if err != nil {
			return receiveTyresPayload{}, err
		}
		*f.into = checked
	}
	return p, nil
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
		payload, err := body.validate()
		if refuseInvalid(w, r, err) {
			return
		}

		received := []receivedTyreJSON{}
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ManageAssets); err != nil {
				return err
			}
			rows, err := tx.Query(ctx,
				`SELECT tyre_id, display_code FROM app.receive_tyres($1::jsonb)`, payload)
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
			if err := requireCapability(a, auth.ManageAssets); err != nil {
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
