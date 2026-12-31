package httpapi

import (
	"context"
	"slices"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/testdb"
)

func TestByPositionFollowsTheSequenceOfEverySeededLayout(t *testing.T) {
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, testdb.Admin(t))
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close(context.Background()) })

	rows, err := conn.Query(ctx, `
		SELECT c.tenant_id || ' ' || c.code,
		       array_agg(p.position_code ORDER BY p.sequence),
		       array_agg(p.position_code ORDER BY `+byPosition("p")+`)
		  FROM app.axle_configuration c
		  JOIN (SELECT configuration_id, code AS position_code, is_spare, sequence FROM app.position) p
		    ON p.configuration_id = c.id
		 WHERE c.tenant_id IN ('11111111-1111-1111-1111-111111111111',
		                       '22222222-2222-2222-2222-222222222222',
		                       '33333333-3333-3333-3333-333333333333')
		 GROUP BY c.id
		 ORDER BY 1`)
	require.NoError(t, err)
	defer rows.Close()
	withTwoDigits := 0
	for rows.Next() {
		var layout string
		var want, got []string
		require.NoError(t, rows.Scan(&layout, &want, &got))
		t.Run(layout, func(t *testing.T) { require.Equal(t, want, got) })
		if slices.Contains(want, "10") {
			withTwoDigits++
		}
	}
	require.NoError(t, rows.Err())
	require.Positive(t, withTwoDigits, "the premise: a layout with a position 10, run make db-reset for the seeds")
}

func TestByFleetNumberCountsTheNumbersInAName(t *testing.T) {
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, testdb.Admin(t))
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close(context.Background()) })

	order := func(names ...string) (got []string) {
		require.NoError(t, conn.QueryRow(ctx,
			`SELECT array_agg(f ORDER BY `+byFleetNumber("f")+`) FROM unnest($1::text[]) f`, names).Scan(&got))
		return got
	}

	want := []string{"9", "10", "HORSE", "LINK6", "LINK12", "POS2", "POS10", "SBX-9A", "SBX-10", "T2-10", "T10-2"}
	textOrder := slices.Sorted(slices.Values(want))
	require.NotEqual(t, want, textOrder, "the premise: text order is another order")
	require.Equal(t, want, order(textOrder...))

	require.Equal(t, []string{"POS02", "POS2"}, order("POS02", "POS2"))
	require.Equal(t, []string{"POS02", "POS2"}, order("POS2", "POS02"), "two units with one number always stand in one order")
}
