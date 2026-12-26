package httpapi

import (
	"fmt"
	"net/http"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/store"
)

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
			if err := requireCapability(a, auth.ManageAssets); err != nil {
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
			if err := requireCapability(a, auth.ManageAssets); err != nil {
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
	ToDepotID      *string `json:"depotId"`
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
		var toDepotID *uuid.UUID
		if body.ToDepotID != nil {
			parsed, err := uuidField("depotId", *body.ToDepotID)
			if refuseInvalid(w, r, err) {
				return
			}
			toDepotID = &parsed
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
			if err := requireCapability(a, auth.ManageAssets); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx,
				`SELECT app.return_tyre_to_stock($1, $2, NULL, $3, $4::date)`,
				tyreID, toDepotID, backdateReason, occurredOn); err != nil {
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
			if err := requireCapability(a, auth.ManageAssets); err != nil {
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
