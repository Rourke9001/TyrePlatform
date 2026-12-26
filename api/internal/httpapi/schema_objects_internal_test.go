package httpapi

import (
	"context"
	"os"
	"regexp"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/testdb"
)

func packageSources(t *testing.T) map[string]string {
	t.Helper()
	entries, err := os.ReadDir(".")
	require.NoError(t, err)
	sources := map[string]string{}
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			continue
		}
		src, err := os.ReadFile(name)
		require.NoError(t, err)
		sources[name] = string(src)
	}
	require.NotEmpty(t, sources)
	return sources
}

func TestSchemaObjectsThatTheCodeNamesExistLive(t *testing.T) {
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, testdb.Admin(t))
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close(context.Background()) })
	sources := packageSources(t)

	for _, tt := range []struct {
		kind   string
		ref    *regexp.Regexp
		exists string
	}{
		{"function", regexp.MustCompile(`app\.([a-z][a-z0-9_]*)\(`),
			`SELECT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'app'::regnamespace AND proname = $1)`},
		{"view", regexp.MustCompile(`app\.(v_[a-z0-9_]+)`),
			`SELECT EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = 'app'::regnamespace AND relname = $1 AND relkind = 'v')`},
		{"type", regexp.MustCompile(`::app\.([a-z][a-z0-9_]*)`),
			`SELECT EXISTS (SELECT 1 FROM pg_type WHERE typnamespace = 'app'::regnamespace AND typname = $1)`},
	} {
		t.Run(tt.kind, func(t *testing.T) {
			named := map[string]string{}
			for file, src := range sources {
				for _, m := range tt.ref.FindAllStringSubmatch(src, -1) {
					named[m[1]] = file
				}
			}
			require.NotEmpty(t, named)
			for name, file := range named {
				var exists bool
				require.NoError(t, conn.QueryRow(ctx, tt.exists, name).Scan(&exists))
				require.True(t, exists, "%s names app.%s, and the database has no such %s", file, name, tt.kind)
			}
		})
	}
}

var refusalPastWriteError = regexp.MustCompile(`\bhttp\.(Error|NotFound)\(|\berrorBody\{`)

func TestOnlyWriteErrorSendsARefusal(t *testing.T) {
	for _, planted := range []string{
		`http.Error(w, "no", http.StatusBadRequest)`,
		`http.NotFound(w, r)`,
		`writeStatus(ctx, w, 400, errorBody{Code: code})`,
	} {
		require.Regexp(t, refusalPastWriteError, planted)
	}
	for file, src := range packageSources(t) {
		if file != "request.go" {
			require.False(t, refusalPastWriteError.MatchString(src), "%s sends a refusal of its own; call writeError", file)
		}
	}
}
