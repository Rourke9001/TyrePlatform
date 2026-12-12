package httpapi

import "time"

// Test-only handles on the after-event exception pass. They are compiled
// into the test binary alone, so the external test package can reach the
// pass beside plantDepotFixture (TYRE-243).

// SetEvaluateSQL swaps the pass's statement and returns the restore. No
// httpapi test runs in parallel, so a package variable holds.
func SetEvaluateSQL(sql string) (restore func()) {
	prev := evaluateSQL
	evaluateSQL = sql
	return func() { evaluateSQL = prev }
}

var EvaluateAfter = evaluateAfter

const EvaluateDeadline = evaluateDeadline

// SetRequestBound and SetPhotoTxBound shorten the server's own bounds, so a
// test can stall the database without waiting seconds. Each returns the
// restore.
func SetRequestBound(d time.Duration) (restore func()) {
	prev := requestBound
	requestBound = d
	return func() { requestBound = prev }
}

func SetPhotoTxBound(d time.Duration) (restore func()) {
	prev := photoTxBound
	photoTxBound = d
	return func() { photoTxBound = prev }
}

// The body caps, so a test can size a body against them.
const (
	MaxWriteBytes  = maxWriteBytes
	MaxSubmitBytes = maxSubmitBytes
)
