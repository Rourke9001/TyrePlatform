// The tyre register (TYRE-91, TYRE-93): listTyres reads it, and receiveTyres,
// setTyreCost and disposeTyre write to it through the lifecycle functions in
// migration 000031, while dispatchTyre and returnTyreToStock send a casing
// off site and take it back, over the functions in migration 000033, and
// transferTyre moves a tyre in stock between depots (000075). Every
// business rule any of these depends on lives in SQL, per db/CLAUDE.md: the
// dated code lookup, the awaiting-cost set, the display-code policy, the
// disposal transition table, the retread cap. Nothing here does more than
// shape a request and read back a result.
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

// tyreRow is what the register query scans into. Nullable columns are
// *string: size/brand/pattern are optional references, received_date is
// unset until the tyre is received, and purchase_price/rand_per_mm/
// casing_value are absent until a cost is recorded (CFL-002) or the tyre is
// never costed at all.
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

// tyreJSON is the wire shape. Money fields carry omitempty: a nil pointer
// must vanish from the payload rather than round-trip as a JSON null, which
// is what "hidden" means for a projection a client cannot be trusted to
// enforce itself (NFR-SEC-006). web/src/api/tyres.ts's Tyre type mirrors
// this one.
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
	// The basis each figure rests on (NFR-PRO-001): the stored cost source
	// for the price (BR-VAL-002), the rate's own basis, RETREAD_COST or that
	// cost source (BR-VAL-006, listTyres), and the valuation's basis for the
	// casing (BR-VAL-004). Each follows the money's projection, since it
	// describes a figure the actor may not see.
	CostSource  *string `json:"costSource,omitempty"`
	RateBasis   *string `json:"rateBasis,omitempty"`
	CasingBasis *string `json:"casingBasis,omitempty"`
	// The receipt a received tyre is priced on (FR-CFG-041); null for a tyre
	// received before receipts existed, which keeps per-tyre costing.
	ReceiptID *string `json:"receiptId"`
	// True while a code the platform issued waits to be marked on the
	// sidewall (B22), read from app.v_tyre_code_to_mark.
	CodePending bool `json:"codePending"`
	// Where the tyre is held (FR-TYR-012): null for a fitted or disposed tyre
	// and for one with no depot on record; listTyres decides which.
	DepotID   *string `json:"depotId"`
	DepotName *string `json:"depotName"`
}

// tyreJSONFor is the FR-AUT-005a projection: every field copies straight
// across except the three money fields and their three bases, which are nilled
// unless the actor holds ViewValuation. It is a pure function of its two
// arguments so the no-money branch is unit-testable directly. Every role
// that can reach listTyres today (gated on ManageAssets) also holds
// ViewValuation, so that branch is not reachable by driving the handler;
// see TestTyreJSONForProjectsMoneyByCapability.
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

// listTyres is the register read (FR-TYR-040..042), gated on ManageAssets.
// code+on resolve through app.tyre_for_code (a display code is reissued
// after a tyre leaves the estate). awaitingCost narrows to
// app.v_tyre_awaiting_cost (CFL-002), and codesToMark to
// app.v_tyre_code_to_mark (B22), which also gives each row's flag and the
// count; the views are the rules, with no copy here (TYRE-99). Depot scope
// is deliberately unapplied, unlike listVehicles: widening or narrowing this
// read is TYRE-76's open question, not this slice's (D6). Do not "fix" this
// in passing.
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
		// Validated before any transaction opens (ADR-0013 decision 5), for
		// the reason instantField's note gives (request.go).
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
			// Money leaves the server only for a holder of ViewValuation
			// (FR-AUT-005a, NFR-SEC-006): projected out here, never filtered
			// client-side.
			canSeeMoney := a.Can(auth.ViewValuation)
			// v_tyre_awaiting_cost is joined rather than reimplemented inline
			// (WHERE purchase_price IS NULL AND state NOT IN
			// ('SCRAPPED','LOST','SOLD'), migration 000012). See this
			// function's doc comment for why the flag and the filter share it.
			//
			// The casing value and its basis are today's slice of the one
			// valuation, the dashboard's figure (U253), read from
			// app.v_tyre_valuation rather than restating its fallback here.
			//
			// BR-VAL-006: an accepted retread return re-rates the casing from
			// the retread cost and leaves cost_source as the price's, and
			// app.costed_rand_per_mm keeps that rate through any later
			// costing, so one such job decides the rate's basis. The status
			// is not the test: a casing received as a retread is rated on its
			// price (TYRE-240 F3).
			//
			// FR-TYR-012: the depot joined is where the tyre is held. A fitted
			// tyre is on a unit, and a disposed one keeps the depot it left
			// (app.dispose_tyre changes the state only, 000031:162-226), so
			// neither row names a depot. A tyre in stock is held only at a depot
			// or store: one taken back from the supplier keeps the supplier on
			// record (000067:1157-1159), as app.transfer_tyre reads it too
			// (TYRE-100 spec, Lead's call 13).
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
			// The filter's own badge: the whole queue, whatever is filtered.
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

// receiveTyresRequest is FR-TYR-040's intake body. What a receive must
// carry (a size, a pattern, a new tread, and a source with any price) is
// app.receive_tyres's rule, refused there as TY011; this struct requires
// nothing (ADR-0013 decision 5). Quantity is *int32 so that "absent" and
// "zero" stay distinguishable: an absent key lets app.receive_tyres's own
// COALESCE supply its default of 1, while an explicit 0 is forwarded and
// comes back as that function's TY011. The 1..200 bound is its rule, not one
// this struct duplicates (ADR-0013 decision 5, no threshold in a Go
// validator).
type receiveTyresRequest struct {
	Quantity      *int32  `json:"quantity"`
	DisplayCode   *string `json:"displayCode"`
	SizeID        *string `json:"sizeId"`
	BrandID       *string `json:"brandId"`
	PatternID     *string `json:"patternId"`
	PurchaseDate  *string `json:"purchaseDate"`
	PurchasePrice *string `json:"purchasePrice"` // money stays a string end to end
	CostSource    *string `json:"costSource"`
	NewTreadMm    *string `json:"newTreadMm"`
	ReceivedDate  *string `json:"receivedDate"`
	DepotID       *string `json:"depotId"`
	InvoiceNumber *string `json:"invoiceNumber"`
}

// payload builds app.receive_tyres's jsonb argument, snake_case, with no key
// for a field the caller left out or sent as null: the decoder reads null
// into a nil pointer, and the function's ->> reads an absent key and a null
// alike, so quantity's default of 1 applies to both. A blank display code or
// invoice number is left out too. Every other field is forwarded in the form
// receiveTyres leaves it after its checks, and a quantity as sent, zero and
// negative included: refusing one here would be a bound check this struct
// does not own (ADR-0013 decision 5), so a quantity outside 1 to 200 reaches
// app.receive_tyres and comes back as its own TY011 rather than being
// silently coerced to the default and minting a tyre nobody asked for. One
// past int4 never reaches it: Quantity's int32 is the decoder's refusal.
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

// receivedTyreJSON is one row of what app.receive_tyres returns: a
// function-backed write answers its function's result, not a list
// projection (ADR-0013 decision 9, as amended).
type receivedTyreJSON struct {
	ID          string `json:"id"`
	DisplayCode string `json:"displayCode"`
}

// receiveTyres is FR-TYR-040's intake over app.receive_tyres. Every rule
// belongs to that function, not here: the display-code policy (D12), the
// 1..200 bulk bound, the catalogue, tread and cost-source refusals (all
// TY011), and the code's own uniqueness (one_active_display_code_per_tenant).
// This handler only decodes the request shape, translates it to the
// function's jsonb argument, and reads back what it minted (ADR-0013
// decision 5).
func receiveTyres(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		var body receiveTyresRequest
		if !decodeJSON(w, r, &body) {
			return
		}

		// ADR-0013 decision 5: a date or an id that cannot be read as its
		// type is refused here, naming the field, before a transaction opens.
		// The checked text is what payload() forwards, a date trimmed
		// (TYRE-174) and an id in canonical form (TYRE-379), so what
		// app.receive_tyres casts is what was checked.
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
		// Every screen renders the code, so it carries maxTextLen (TYRE-180
		// F3). app.receive_tyres trims and blanks it the same way text() does.
		displayCode, err := text("displayCode", body.DisplayCode)
		if refuseInvalid(w, r, err) {
			return
		}
		body.DisplayCode = displayCode
		// TYRE-418: the receipt's invoice number, free text, carrying maxTextLen
		// as every rendered field does.
		invoiceNumber, err := text("invoiceNumber", body.InvoiceNumber)
		if refuseInvalid(w, r, err) {
			return
		}
		body.InvoiceNumber = invoiceNumber

		raw, err := json.Marshal(body.payload())
		if err != nil {
			// Unreachable in practice, since every value above is a string or
			// an int, but a handler never panics (api/CLAUDE.md), so the
			// failure still answers rather than crashing.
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

// setTyreCostRequest is set_tyre_cost's body, so a test can name the request
// shape (D6).
type setTyreCostRequest struct {
	Price  string `json:"price"` // money stays a string; the DB casts and refuses
	Source string `json:"source"`
}

// setTyreCost is FR-TYR-041's costing step, the discharge for the
// awaiting-cost backlog CFL-002 names. The tyre id is the URL's, refused
// before any transaction opens if it does not even parse as a uuid. Every
// actual rule (a second costing, a negative amount, and TY012's RLS-hidden
// tyre) is app.set_tyre_cost's alone (ADR-0013 decision 5).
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

// disposeTyreRequest is dispose_tyre's body, so a test can name the request
// shape (D6).
type disposeTyreRequest struct {
	Disposal string  `json:"disposal"`
	Reason   *string `json:"reason"`
	Proceeds *string `json:"proceeds"`
}

// disposeTyre is the disposal step (Appendix C's transition table): scrap,
// sale or loss. The tyre id is the URL's, refused before any
// transaction opens if it does not parse. Everything else is
// app.dispose_tyre's alone (ADR-0013 decision 5): which transitions are
// legal from which state, that a scrap records its reason, that a sale
// records its proceeds, and TY012's cross-tenant/RLS-hidden case. A cross-tenant
// actor naming another tenant's tyre id meets the identical "no such tyre in
// this fleet" refusal a genuinely missing id would, because RLS makes the
// two indistinguishable by construction (db/tests/004_tests.sql section 39).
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
		// The reason lands in append-only tyre_event.reason (maxTextLen).
		reason, err := text("reason", body.Reason)
		if refuseInvalid(w, r, err) {
			return
		}
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.ManageAssets); err != nil {
				return err
			}
			// TY012 arrives via refusalForPgError with the message intact.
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

// dispatchTyreRequest is app.dispatch_tyre's body. Destination is a bare
// string: which states are a dispatch destination is app.tyre_state's and
// the function's own list (FR-FIT-011/012), so a value outside it reaches
// the enum cast as 22P02 rather than a second list kept in step here.
// SentOn is *string so an absent date reaches the function's own
// tenant_today default. Today is the tenant's civil day (rule 6), which a
// Go clock cannot name.
type dispatchTyreRequest struct {
	Destination string  `json:"destination"`
	DepotID     string  `json:"depotId"`
	SentOn      *string `json:"sentOn"`
}

// dispatchTyreResponse carries the retread job the dispatch opened. omitempty
// for the same reason tyreJSON's money fields carry it: a dispatch to the
// breakdown supplier opens no job, and the key must be absent rather than
// round-trip as a null a client has to special-case.
type dispatchTyreResponse struct {
	RetreadJobID *string `json:"retreadJobId,omitempty"`
}

// dispatchTyre is FR-FIT-011/012's write: a removed casing leaves the
// workshop for the retreader or for the breakdown supplier. Everything the
// dispatch means is app.dispatch_tyre's alone (ADR-0013 decision 5): that
// only a REMOVED casing goes (U2, Appendix C), that the depot's type must
// match the destination, that BR-FIT-009's retread cap refuses a casing with
// no retread left in it, and that the retreader branch is what opens the
// job. A cross-tenant tyre id meets the same "no such tyre in this fleet" a
// missing one does, because RLS makes the two indistinguishable.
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
			// TY012, TY014 and TY015 arrive via refusalForPgError with their
			// messages intact.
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

// returnTyreRequest is app.return_tyre_to_stock's body. DepotID is optional:
// a NULL leaves the casing where the register already has it, because the
// return says the fleet has it back rather than that it moved. OccurredOn is
// the day the casing came back, absent for today (FR-FIT-016 as amended,
// U253).
type returnTyreRequest struct {
	DepotID        *string `json:"depotId"`
	OccurredOn     *string `json:"occurredOn"`
	BackdateReason *string `json:"backdateReason"`
}

// returnTyreToStock is FR-FIT-013's receipt back, for the casing the
// workshop has in hand again. It takes a day, never an instant: the office
// records the day a casing came back, and SQL places it and asks an earlier
// day why (000067). Which states restock (never AT_RETREADER, because that
// casing comes back through Log Retread, which records the tread, the cost
// and the casing decision) and which depot types may hold stock are
// app.return_tyre_to_stock's rules.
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

// transferTyreRequest is app.transfer_tyre's body. ToDepotID is required,
// since a transfer with no destination means nothing (TYRE-100 spec,
// Approaches B). OccurredOn is the day the tyre moved, absent for today
// (FR-FIT-016 as amended, U253).
type transferTyreRequest struct {
	ToDepotID      string  `json:"toDepotId"`
	OccurredOn     *string `json:"occurredOn"`
	BackdateReason *string `json:"backdateReason"`
}

// transferTyre is FR-FIT-011's transfer between depots. Which states
// transfer, which depots receive, the day rule and the tenant-wide reach
// (U90) are app.transfer_tyre's rules. A cross-tenant tyre id meets the same
// "no such tyre in this fleet" a missing one does, because RLS makes the two
// indistinguishable.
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
