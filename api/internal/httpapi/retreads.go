package httpapi

import (
	"fmt"
	"net/http"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/store"
)

type retreadJobJSON struct {
	ID          string  `json:"id"`
	TyreID      string  `json:"tyreId"`
	DisplayCode string  `json:"displayCode"`
	DepotName   string  `json:"depotName"`
	SentAt      string  `json:"sentAt"`
	DaysOut     int     `json:"daysOut"`
	PatternID   *string `json:"patternId"`
	PatternName *string `json:"patternName"`
}

func listRetreadJobs(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		if r.URL.Query().Get("open") != "true" {
			writeError(ctx, w, http.StatusBadRequest, codeBadRequest,
				"only ?open=true is supported for now")
			return
		}
		out := []retreadJobJSON{}
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.LogRetread); err != nil {
				return err
			}
			rows, err := tx.Query(ctx, `
				SELECT rj.id, rj.tyre_id, t.display_code, d.name, rj.sent_at::text,
				       (app.tenant_today(tn.timezone) - rj.sent_at)::int,
				       p.id::text, p.name
				  FROM app.retread_job rj
				  JOIN app.tyre t    ON t.id = rj.tyre_id
				  LEFT JOIN app.tyre_pattern p ON p.id = t.pattern_id
				  JOIN app.depot d   ON d.id = rj.retreader_depot_id
				  JOIN app.tenant tn ON tn.id = rj.tenant_id
				 WHERE rj.returned_at IS NULL
				 ORDER BY rj.sent_at`)
			if err != nil {
				return fmt.Errorf("listing open retread jobs: %w", err)
			}
			defer rows.Close()
			for rows.Next() {
				var (
					id, tyreID             uuid.UUID
					displayCode, depotName string
					sentAt                 string
					daysOut                int
					patternID, patternName *string
				)
				if err := rows.Scan(&id, &tyreID, &displayCode, &depotName, &sentAt, &daysOut,
					&patternID, &patternName); err != nil {
					return fmt.Errorf("scanning retread job: %w", err)
				}
				out = append(out, retreadJobJSON{
					ID: id.String(), TyreID: tyreID.String(), DisplayCode: displayCode,
					DepotName: depotName, SentAt: sentAt, DaysOut: daysOut,
					PatternID: patternID, PatternName: patternName,
				})
			}
			return rows.Err()
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, out)
	}
}

type retreadReturnRequest struct {
	ReturnedOn      string  `json:"returnedOn"`
	CasingAccepted  *bool   `json:"casingAccepted"`
	ReportReference string  `json:"reportReference"`
	RetreadCost     *string `json:"retreadCost"`
	PostTreadMm     *string `json:"postTreadMm"`
	CasingValue     *string `json:"casingValue"`
	NewPatternID    *string `json:"newPatternId"`
}

func logRetreadReturn(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		jobID, ok := pathID(w, r, "jobID")
		if !ok {
			return
		}
		var body retreadReturnRequest
		if !decodeJSON(w, r, &body) {
			return
		}
		if body.CasingAccepted == nil {
			refuseInvalid(w, r, invalid("casingAccepted", "is required"))
			return
		}
		reportReference, err := requiredText("reportReference", body.ReportReference)
		if refuseInvalid(w, r, err) {
			return
		}
		if len(reportReference) > maxTextLen {
			refuseInvalid(w, r, invalid("reportReference", "is too long"))
			return
		}
		rawReturnedOn, err := requiredText("returnedOn", body.ReturnedOn)
		if refuseInvalid(w, r, err) {
			return
		}
		returnedOn, err := dateField("returnedOn", &rawReturnedOn)
		if refuseInvalid(w, r, err) {
			return
		}
		var newPatternID *uuid.UUID
		if body.NewPatternID != nil {
			parsed, err := uuidField("newPatternId", *body.NewPatternID)
			if refuseInvalid(w, r, err) {
				return
			}
			newPatternID = &parsed
		}

		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.LogRetread); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx,
				`SELECT app.log_retread_return($1, $2::date, $3, $4,
				                               $5::numeric, $6::numeric, $7::numeric, $8)`,
				jobID, returnedOn, body.CasingAccepted, reportReference,
				body.RetreadCost, body.PostTreadMm, body.CasingValue, newPatternID); err != nil {
				return fmt.Errorf("logging the return of retread job %s: %w", jobID, err)
			}
			return nil
		})
		if !ok {
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}
