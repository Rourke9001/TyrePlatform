package httpapi

import (
	"context"
	"os"
	"regexp"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/stretchr/testify/require"
)

var (
	schemaFunctionRef = regexp.MustCompile(`app\.([a-z][a-z0-9_]*)\(`)
	schemaViewRef     = regexp.MustCompile(`app\.(v_[a-z0-9_]+)`)
)

func discoverSchemaReferences(t *testing.T) (functions map[string]bool, views map[string]bool) {
	t.Helper()
	functions = map[string]bool{}
	views = map[string]bool{}
	entries, err := os.ReadDir(".")
	require.NoError(t, err)
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			continue
		}
		src, err := os.ReadFile(name)
		require.NoError(t, err)
		text := string(src)
		for _, m := range schemaFunctionRef.FindAllStringSubmatch(text, -1) {
			functions[m[1]] = true
		}
		for _, m := range schemaViewRef.FindAllStringSubmatch(text, -1) {
			views[m[1]] = true
		}
	}
	return functions, views
}

func TestSchemaFunctionsAndViewsExistLive(t *testing.T) {
	ctx := context.Background()
	adminURL := os.Getenv("TEST_ADMIN_DATABASE_URL")
	if adminURL == "" {
		t.Skip("TEST_ADMIN_DATABASE_URL not set; this check needs a migrated Postgres")
	}
	conn, err := pgx.Connect(ctx, adminURL)
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close(context.Background()) })

	functions, views := discoverSchemaReferences(t)

	for name := range functions {
		var exists bool
		require.NoError(t, conn.QueryRow(ctx,
			`SELECT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
			                 WHERE n.nspname = 'app' AND p.proname = $1)`,
			name).Scan(&exists))
		require.True(t, exists, "this package calls app.%s(), which no live function carries", name)
	}

	for name := range views {
		var exists bool
		require.NoError(t, conn.QueryRow(ctx,
			`SELECT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
			                 WHERE n.nspname = 'app' AND c.relname = $1 AND c.relkind = 'v')`,
			name).Scan(&exists))
		require.True(t, exists, "this package names app.%s, which no live view carries", name)
	}
}
