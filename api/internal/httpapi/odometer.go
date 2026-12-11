package httpapi

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/store"
)

// odometerReadingJSON is one odometer reading. The day is scanned as text,
// so Go never builds an instant from it (rule 6).
type odometerReadingJSON struct {
	ReadingDate string `json:"readingDate"`
	OdometerKm  int64  `json:"odometerKm"`
	Source      string `json:"source"`
}

// odometerReadingRequest is a fleet manager's reading (FR-IMP-015). The
// rules a reading must meet are app.check_odometer_reading's (000079); this
// checks only that the body names a day and a non-negative whole km.
type odometerReadingRequest struct {
	ReadingDate *string `json:"readingDate"`
	OdometerKm  *int64  `json:"odometerKm"`
}

func (b odometerReadingRequest) validate() (string, int64, error) {
	if b.ReadingDate == nil {
		return "", 0, invalid("readingDate", "is required")
	}
	day, err := dateField("readingDate", b.ReadingDate)
	if err != nil {
		return "", 0, err
	}
	if b.OdometerKm == nil {
		return "", 0, invalid("odometerKm", "is required")
	}
	if *b.OdometerKm < 0 {
		return "", 0, invalid("odometerKm", "must be a whole number of kilometres, zero or more")
	}
	return *day, *b.OdometerKm, nil
}

// odometerCheckJSON is what the form's confirm step shows: the reading
// before the typed day, which for a back-dated day is not the latest, and
// the km a day the new reading implies since it (spec D5). Both are nil
// when the unit has no earlier reading.
type odometerCheckJSON struct {
	Previous *odometerReadingJSON `json:"previous"`
	KmPerDay *int64               `json:"kmPerDay"`
}

// checkOdometerReading answers whether a reading would be recorded, with no
// write. Its refusals are TY037's sentences, the same the record answers.
func checkOdometerReading(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		vehicleID, ok := pathID(w, r, "vehicleID")
		if !ok {
			return
		}
		var body odometerReadingRequest
		if !decodeJSON(w, r, &body) {
			return
		}
		day, km, err := body.validate()
		if refuseInvalid(w, r, err) {
			return
		}
		var out odometerCheckJSON
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.ManageAssets); err != nil {
				return err
			}
			if err := checkUnitInScope(ctx, tx, a, vehicleID, "no such unit in this fleet"); err != nil {
				return err
			}
			var prevDay, prevSource *string
			var prevKm *int64
			if err := tx.QueryRow(ctx,
				`SELECT previous_day::text, previous_km, previous_source, km_per_day
				   FROM app.check_odometer_reading($1, $2::date, $3)`, vehicleID, day, km).
				Scan(&prevDay, &prevKm, &prevSource, &out.KmPerDay); err != nil {
				return fmt.Errorf("checking an odometer reading on unit %s: %w", vehicleID, err)
			}
			if prevDay != nil {
				out.Previous = &odometerReadingJSON{ReadingDate: *prevDay, OdometerKm: *prevKm, Source: *prevSource}
			}
			return nil
		})
		if !ok {
			return
		}
		writeStatus(ctx, w, http.StatusOK, out)
	}
}

// recordOdometerReading writes a reading as MANUAL by the actor, through
// the same check (000079).
func recordOdometerReading(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		vehicleID, ok := pathID(w, r, "vehicleID")
		if !ok {
			return
		}
		var body odometerReadingRequest
		if !decodeJSON(w, r, &body) {
			return
		}
		day, km, err := body.validate()
		if refuseInvalid(w, r, err) {
			return
		}
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.ManageAssets); err != nil {
				return err
			}
			if err := checkUnitInScope(ctx, tx, a, vehicleID, "no such unit in this fleet"); err != nil {
				return err
			}
			if err := lockUnitForOdometer(ctx, tx, a, vehicleID); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx,
				`SELECT app.record_odometer_reading($1, $2::date, $3)`, vehicleID, day, km); err != nil {
				return fmt.Errorf("recording an odometer reading on unit %s: %w", vehicleID, err)
			}
			return nil
		})
		if !ok {
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

// lockUnitForOdometer is lockUnitInScope's depot scope (FR-AUT-008) at the
// strength the reading's own insert takes: every write to a unit's odometer
// history writes the unit's row first (000080), so a share lock taken here
// would be upgraded inside that write, and two requests each holding one
// would deadlock. A tenant-wide actor takes it too, so the check that
// follows reads every reading written before it, and a second entry for the
// day is refused in TY037's words, not by the key's bare 409.
func lockUnitForOdometer(ctx context.Context, tx pgx.Tx, a auth.Actor, vehicleID uuid.UUID) error {
	var locked uuid.UUID
	err := tx.QueryRow(ctx,
		`SELECT v.id FROM app.vehicle v
		  WHERE v.id = $1
		    AND EXISTS (SELECT 1 FROM `+unitSource(a)+` s WHERE s.id = v.id)
		  FOR NO KEY UPDATE OF v`, vehicleID).Scan(&locked)
	if errors.Is(err, pgx.ErrNoRows) {
		return refusalError{refusal{status: http.StatusNotFound, code: codeNotFound, message: "no such unit in this fleet"}}
	}
	if err != nil {
		return fmt.Errorf("resolving unit %s: %w", vehicleID, err)
	}
	return nil
}
