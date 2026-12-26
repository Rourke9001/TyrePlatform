package httpapi

import (
	"context"
	"os"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/stretchr/testify/require"
)

func TestEnumMirrorsMatchTheLiveSchema(t *testing.T) {
	ctx := context.Background()
	adminURL := os.Getenv("TEST_ADMIN_DATABASE_URL")
	if adminURL == "" {
		t.Skip("TEST_ADMIN_DATABASE_URL not set; this check needs a migrated Postgres")
	}
	conn, err := pgx.Connect(ctx, adminURL)
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close(context.Background()) })

	cases := []struct {
		name    string
		enum    string
		mirror  map[string]bool
		omitted []string
	}{
		{"unitKinds", "app.unit_kind", unitKinds, nil},
		{"tenantRoles", "app.user_role", tenantRoles, []string{"PLATFORM_ADMIN"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			rows, err := conn.Query(ctx, `SELECT unnest(enum_range(NULL::`+c.enum+`))::text`)
			require.NoError(t, err)
			want := map[string]bool{}
			for rows.Next() {
				var v string
				require.NoError(t, rows.Scan(&v))
				want[v] = true
			}
			require.NoError(t, rows.Err())
			for _, v := range c.omitted {
				require.True(t, want[v], "%s no longer carries %q; drop it from omitted", c.enum, v)
				delete(want, v)
			}
			require.Equal(t, want, c.mirror, "%s must equal %s minus %v", c.name, c.enum, c.omitted)
		})
	}
}
