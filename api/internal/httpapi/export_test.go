package httpapi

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
