package store

import (
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5/pgconn"
)

// FailureAttrs names a failure by its SQLSTATE and constraint, or by its Go
// type, and never by its text: this schema's messages name people
// (db/migrations/000060_per_trip_assignment.up.sql:148), and a constraint
// error's detail quotes the row (NFR-PRV-007). The daily job and the
// after-event exception pass both log through it (TYRE-243).
func FailureAttrs(err error) []any {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		attrs := []any{"sqlstate", pgErr.Code}
		if pgErr.ConstraintName != "" {
			attrs = append(attrs, "constraint", pgErr.ConstraintName)
		}
		return attrs
	}
	inner := err
	for next := errors.Unwrap(inner); next != nil; next = errors.Unwrap(inner) {
		inner = next
	}
	return []any{"error_type", fmt.Sprintf("%T", inner)}
}
