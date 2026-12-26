package testdb

import (
	"os"
	"testing"
)

func App(t testing.TB) string {
	t.Helper()
	return url(t, "TEST_DATABASE_URL")
}

func Admin(t testing.TB) string {
	t.Helper()
	return url(t, "TEST_ADMIN_DATABASE_URL")
}

func Job(t testing.TB) string {
	t.Helper()
	return url(t, "TEST_JOB_DATABASE_URL")
}

func url(t testing.TB, name string) string {
	t.Helper()
	dsn := os.Getenv(name)
	if dsn == "" {
		if testing.Short() {
			t.Skipf("%s is not set, and -short leaves out the tests that need it", name)
		}
		t.Fatalf("%s is not set; run make api-test, or go test -short for the tests that need no database", name)
	}
	return dsn
}
