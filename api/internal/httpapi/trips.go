package httpapi

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/store"
)

type tripUnitJSON struct {
	VehicleID   string `json:"vehicleId"`
	FleetNumber string `json:"fleetNumber"`
}

type tripPersonJSON struct {
	UserID      string `json:"userId"`
	DisplayName string `json:"displayName"`
}

type tripJSON struct {
	ID        string          `json:"id"`
	Motive    tripUnitJSON    `json:"motive"`
	Driver    tripPersonJSON  `json:"driver"`
	StartedAt string          `json:"startedAt"`
	StartedBy *tripPersonJSON `json:"startedBy"`
	EndedAt   *string         `json:"endedAt"`
	Trailers  []tripUnitJSON  `json:"trailers"`
}

type unitTripJSON struct {
	Trip     *tripJSON     `json:"trip"`
	PulledBy *tripUnitJSON `json:"pulledBy"`
}

type driverJSON struct {
	UserID      string        `json:"userId"`
	DisplayName string        `json:"displayName"`
	StaffNumber *string       `json:"staffNumber"`
	OnTrip      *tripUnitJSON `json:"onTrip"`
}

type startTripRequest struct {
	MotiveVehicleID string   `json:"motiveVehicleId"`
	DriverUserID    string   `json:"driverUserId"`
	AddTrailers     []string `json:"addTrailers"`
}

type tripBlockerJSON struct {
	TaskID      string `json:"taskId"`
	VehicleID   string `json:"vehicleId"`
	FleetNumber string `json:"fleetNumber"`
	DueAt       string `json:"dueAt"`
}

func loadTrips(ctx context.Context, tx pgx.Tx, tripID, motiveID, userID *uuid.UUID, openOnly bool) ([]tripJSON, error) {
	trips := []tripJSON{}
	motives := []uuid.UUID{}
	rows, err := tx.Query(ctx, `
		SELECT t.id, t.vehicle_id, mv.fleet_number, t.user_id, u.display_name,
		       t.started_at, t.started_by, sb.display_name, t.ended_at
		  FROM app.trip t
		  JOIN app.vehicle mv ON mv.id = t.vehicle_id
		  JOIN app.app_user u ON u.id = t.user_id
		  LEFT JOIN app.app_user sb ON sb.id = t.started_by
		 WHERE ($1::uuid IS NULL OR t.id = $1)
		   AND ($2::uuid IS NULL OR t.vehicle_id = $2)
		   AND ($3::uuid IS NULL OR t.user_id = $3)
		   AND (NOT $4::boolean OR t.ended_at IS NULL)
		 ORDER BY t.started_at DESC, t.id`, tripID, motiveID, userID, openOnly)
	if err != nil {
		return nil, fmt.Errorf("listing trips: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var (
			trip               tripJSON
			id, motive, driver uuid.UUID
			started            time.Time
			startedBy          *uuid.UUID
			startedByName      *string
			ended              *time.Time
		)
		if err := rows.Scan(&id, &motive, &trip.Motive.FleetNumber, &driver, &trip.Driver.DisplayName,
			&started, &startedBy, &startedByName, &ended); err != nil {
			return nil, fmt.Errorf("scanning trip: %w", err)
		}
		trip.ID = id.String()
		trip.Motive.VehicleID = motive.String()
		trip.Driver.UserID = driver.String()
		trip.StartedAt = started.UTC().Format(time.RFC3339)
		if startedBy != nil && startedByName != nil {
			trip.StartedBy = &tripPersonJSON{UserID: startedBy.String(), DisplayName: *startedByName}
		}
		if ended != nil {
			at := ended.UTC().Format(time.RFC3339)
			trip.EndedAt = &at
		}
		trip.Trailers = []tripUnitJSON{}
		trips = append(trips, trip)
		motives = append(motives, motive)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("reading trips: %w", err)
	}
	if len(trips) == 0 {
		return trips, nil
	}

	trows, err := tx.Query(ctx, `
		SELECT c.motive_vehicle_id, cm.vehicle_id, v.fleet_number
		  FROM app.combination c
		  JOIN app.combination_member cm ON cm.combination_id = c.id
		  JOIN app.vehicle v ON v.id = cm.vehicle_id
		 WHERE c.motive_vehicle_id = ANY($1) AND c.effective_to IS NULL
		   AND cm.vehicle_id <> c.motive_vehicle_id
		 ORDER BY c.motive_vehicle_id, cm.sequence`, motives)
	if err != nil {
		return nil, fmt.Errorf("listing trip trailers: %w", err)
	}
	defer trows.Close()
	towed := map[string][]tripUnitJSON{}
	for trows.Next() {
		var motive uuid.UUID
		var unit tripUnitJSON
		if err := trows.Scan(&motive, &unit.VehicleID, &unit.FleetNumber); err != nil {
			return nil, fmt.Errorf("scanning trip trailer: %w", err)
		}
		towed[motive.String()] = append(towed[motive.String()], unit)
	}
	if err := trows.Err(); err != nil {
		return nil, fmt.Errorf("reading trip trailers: %w", err)
	}
	for i := range trips {
		if units, found := towed[trips[i].Motive.VehicleID]; found {
			trips[i].Trailers = units
		}
	}
	return trips, nil
}

func tripByID(ctx context.Context, tx pgx.Tx, id uuid.UUID) (tripJSON, error) {
	trips, err := loadTrips(ctx, tx, &id, nil, nil, false)
	if err != nil {
		return tripJSON{}, err
	}
	if len(trips) != 1 {
		return tripJSON{}, fmt.Errorf("reading back trip %s: %d rows", id, len(trips))
	}
	return trips[0], nil
}

func getUnitTrip(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		vehicleID, ok := pathID(w, r, "vehicleID")
		if !ok {
			return
		}
		var out unitTripJSON
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ViewFleet); err != nil {
				return err
			}
			if err := checkUnitInScope(ctx, tx, a, vehicleID, "no such unit in this fleet"); err != nil {
				return err
			}
			holder := vehicleID
			var pulledBy tripUnitJSON
			var motive uuid.UUID
			err := tx.QueryRow(ctx, `
				SELECT c.motive_vehicle_id, mv.fleet_number
				  FROM app.combination_member cm
				  JOIN app.combination c ON c.id = cm.combination_id
				  JOIN app.vehicle mv ON mv.id = c.motive_vehicle_id
				 WHERE cm.vehicle_id = $1 AND cm.vehicle_id <> c.motive_vehicle_id
				   AND c.effective_to IS NULL`, vehicleID).Scan(&motive, &pulledBy.FleetNumber)
			switch {
			case errors.Is(err, pgx.ErrNoRows):
			case err != nil:
				return fmt.Errorf("reading the rig pulling unit %s: %w", vehicleID, err)
			default:
				pulledBy.VehicleID = motive.String()
				out.PulledBy = &pulledBy
				holder = motive
			}
			trips, err := loadTrips(ctx, tx, nil, &holder, nil, true)
			if err != nil {
				return err
			}
			if len(trips) > 0 {
				out.Trip = &trips[0]
			}
			return nil
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, out)
	}
}

func listDrivers(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		drivers := []driverJSON{}
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ManageAssignments); err != nil {
				return err
			}
			rows, err := tx.Query(ctx, `
				SELECT u.id, u.display_name, u.staff_number, u.role::text, t.vehicle_id, v.fleet_number
				  FROM app.app_user u
				  LEFT JOIN app.trip t ON t.user_id = u.id AND t.ended_at IS NULL
				  LEFT JOIN app.vehicle v ON v.id = t.vehicle_id
				 WHERE u.active
				 ORDER BY u.display_name, u.id`)
			if err != nil {
				return fmt.Errorf("listing drivers: %w", err)
			}
			defer rows.Close()
			for rows.Next() {
				var (
					d       driverJSON
					id      uuid.UUID
					role    string
					motive  *uuid.UUID
					onFleet *string
				)
				if err := rows.Scan(&id, &d.DisplayName, &d.StaffNumber, &role, &motive, &onFleet); err != nil {
					return fmt.Errorf("scanning driver: %w", err)
				}
				if !auth.Holds(auth.Role(role), auth.CaptureInspection) {
					continue
				}
				d.UserID = id.String()
				if motive != nil && onFleet != nil {
					d.OnTrip = &tripUnitJSON{VehicleID: motive.String(), FleetNumber: *onFleet}
				}
				drivers = append(drivers, d)
			}
			return rows.Err()
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, drivers)
	}
}

func getMyTrip(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		var out struct {
			Trip *tripJSON `json:"trip"`
		}
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.CaptureInspection); err != nil {
				return err
			}
			trips, err := loadTrips(ctx, tx, nil, nil, &a.UserID, true)
			if err != nil {
				return err
			}
			if len(trips) > 0 {
				out.Trip = &trips[0]
			}
			return nil
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, out)
	}
}

func startTrip(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		var body startTripRequest
		if !decodeJSON(w, r, &body) {
			return
		}
		motive, err := uuidField("motiveVehicleId", body.MotiveVehicleID)
		if refuseInvalid(w, r, err) {
			return
		}
		driver, err := uuidField("driverUserId", body.DriverUserID)
		if refuseInvalid(w, r, err) {
			return
		}
		trailers := make([]uuid.UUID, 0, len(body.AddTrailers))
		for i, raw := range body.AddTrailers {
			id, err := uuidField(fmt.Sprintf("addTrailers[%d]", i), raw)
			if refuseInvalid(w, r, err) {
				return
			}
			trailers = append(trailers, id)
		}

		var trip tripJSON
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ManageAssignments); err != nil {
				return err
			}
			const notFound = "no such unit in this fleet"
			if a.Scope() != auth.ScopeTenant {
				if err := checkUnitInScope(ctx, tx, a, motive, notFound); err != nil {
					return err
				}
			}
			if err := refuseDriverTripOutOfScope(ctx, tx, a, driver); err != nil {
				return err
			}
			if err := refuseNonCapturer(ctx, tx, "driverUserId", driver); err != nil {
				return err
			}
			var tripID uuid.UUID
			if err := tx.QueryRow(ctx, `SELECT app.start_trip($1, $2, $3::uuid[])`,
				motive, driver, trailers).Scan(&tripID); err != nil {
				return fmt.Errorf("starting a trip on unit %s: %w", motive, err)
			}
			if a.Scope() != auth.ScopeTenant {
				if err := checkUnitInScope(ctx, tx, a, motive, notFound); err != nil {
					return err
				}
				if err := refuseEndedTripsOutOfScope(ctx, tx, a); err != nil {
					return err
				}
			}
			read, err := tripByID(ctx, tx, tripID)
			if err != nil {
				return err
			}
			trip = read
			return nil
		})
		if !ok {
			return
		}
		writeStatus(ctx, w, http.StatusCreated, trip)
	}
}

func refuseDriverTripOutOfScope(ctx context.Context, tx pgx.Tx, a auth.Actor, driver uuid.UUID) error {
	if a.Scope() == auth.ScopeTenant {
		return nil
	}
	var motive uuid.UUID
	var fleet string
	err := tx.QueryRow(ctx, `
		SELECT t.vehicle_id, v.fleet_number FROM app.trip t JOIN app.vehicle v ON v.id = t.vehicle_id
		 WHERE t.user_id = $1 AND t.ended_at IS NULL`, driver).Scan(&motive, &fleet)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("reading the open trip of user %s: %w", driver, err)
	}
	return refuseOutOfScopeTrip(ctx, tx, a, motive, fleet)
}

func refuseEndedTripsOutOfScope(ctx context.Context, tx pgx.Tx, a auth.Actor) error {
	rows, err := tx.Query(ctx, `
		SELECT t.vehicle_id, v.fleet_number FROM app.trip t JOIN app.vehicle v ON v.id = t.vehicle_id
		 WHERE t.ended_at = now() AND t.ended_by = app.current_actor_id()`)
	if err != nil {
		return fmt.Errorf("reading the trips the start ended: %w", err)
	}
	type ended struct {
		motive uuid.UUID
		fleet  string
	}
	var all []ended
	for rows.Next() {
		var e ended
		if err := rows.Scan(&e.motive, &e.fleet); err != nil {
			rows.Close()
			return fmt.Errorf("scanning an ended trip: %w", err)
		}
		all = append(all, e)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return fmt.Errorf("reading the trips the start ended: %w", err)
	}
	for _, e := range all {
		if err := refuseOutOfScopeTrip(ctx, tx, a, e.motive, e.fleet); err != nil {
			return err
		}
	}
	return nil
}

func refuseOutOfScopeTrip(ctx context.Context, tx pgx.Tx, a auth.Actor, motive uuid.UUID, fleet string) error {
	in, err := unitInScope(ctx, tx, a, motive)
	if err != nil {
		return err
	}
	if in {
		return nil
	}
	return refusalError{refusal{
		status:  http.StatusUnprocessableEntity,
		code:    codeInvalidSubmission,
		message: "driverUserId is on the trip with " + fleet + ", outside your depots; end it there first",
	}}
}

func endTrip(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		tripID, ok := pathID(w, r, "tripID")
		if !ok {
			return
		}
		var trip tripJSON
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ManageAssignments); err != nil {
				return err
			}
			const notFound = "no such trip in this fleet"
			if a.Scope() != auth.ScopeTenant {
				var motive uuid.UUID
				err := tx.QueryRow(ctx, `SELECT vehicle_id FROM app.trip WHERE id = $1`, tripID).Scan(&motive)
				if errors.Is(err, pgx.ErrNoRows) {
					return refusalError{refusal{status: http.StatusNotFound, code: codeNotFound, message: notFound}}
				}
				if err != nil {
					return fmt.Errorf("resolving trip %s: %w", tripID, err)
				}
				if err := lockUnitInScope(ctx, tx, a, motive, notFound); err != nil {
					return err
				}
			}
			if _, err := tx.Exec(ctx, `SELECT app.end_trip($1)`, tripID); err != nil {
				return fmt.Errorf("ending trip %s: %w", tripID, err)
			}
			read, err := tripByID(ctx, tx, tripID)
			if err != nil {
				return err
			}
			trip = read
			return nil
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, trip)
	}
}

func listTripBlockers(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		vehicleID, ok := pathID(w, r, "vehicleID")
		if !ok {
			return
		}
		trailers := []uuid.UUID{}
		if raw := strings.TrimSpace(r.URL.Query().Get("addTrailers")); raw != "" {
			for i, part := range strings.Split(raw, ",") {
				id, err := uuidField(fmt.Sprintf("addTrailers[%d]", i), strings.TrimSpace(part))
				if refuseInvalid(w, r, err) {
					return
				}
				trailers = append(trailers, id)
			}
		}
		blockers := []tripBlockerJSON{}
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ManageAssignments); err != nil {
				return err
			}
			if err := checkUnitInScope(ctx, tx, a, vehicleID, "no such unit in this fleet"); err != nil {
				return err
			}
			rows, err := tx.Query(ctx, `
				SELECT task_id, vehicle_id, fleet_number, due_at
				  FROM app.trip_start_blockers($1, $2::uuid[])
				 ORDER BY walk_order, due_at, task_id`, vehicleID, trailers)
			if err != nil {
				return fmt.Errorf("listing what holds a trip on unit %s: %w", vehicleID, err)
			}
			defer rows.Close()
			for rows.Next() {
				var b tripBlockerJSON
				var task, unit uuid.UUID
				var due time.Time
				if err := rows.Scan(&task, &unit, &b.FleetNumber, &due); err != nil {
					return fmt.Errorf("scanning a trip blocker: %w", err)
				}
				b.TaskID = task.String()
				b.VehicleID = unit.String()
				b.DueAt = due.UTC().Format(time.RFC3339)
				blockers = append(blockers, b)
			}
			return rows.Err()
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, blockers)
	}
}
