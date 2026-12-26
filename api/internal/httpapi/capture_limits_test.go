package httpapi_test

import (
	"context"
	"encoding/json"
	"os"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
)

func TestTheDatabaseHoldsTheLimitsThePhoneCopies(t *testing.T) {
	raw, err := os.ReadFile("testdata/capture_limits.json")
	require.NoError(t, err)
	var limits struct {
		TreadCeilingMm     float64 `json:"treadCeilingMm"`
		PressureCeilingKpa float64 `json:"pressureCeilingKpa"`
		DaysPerMonth       float64 `json:"daysPerMonth"`
	}
	require.NoError(t, json.Unmarshal(raw, &limits))

	ctx := context.Background()
	_, admin := testStore(t, ctx)
	f := plantCaptureFixture(t, ctx, admin, "capture-limits")
	driverID := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)

	submit := func(field string, value any) error {
		var body map[string]any
		require.NoError(t, json.Unmarshal([]byte(captureFixture(t, ctx, admin, f.Tenant, f.Horse)), &body))
		body["readings"].([]any)[0].(map[string]any)[field] = value
		payload, err := json.Marshal(body)
		require.NoError(t, err)

		tx, err := admin.Begin(ctx)
		require.NoError(t, err)
		defer func() { _ = tx.Rollback(ctx) }()
		_, err = tx.Exec(ctx, `SELECT set_config('app.tenant_id', $1, true), set_config('app.actor_id', $2, true)`,
			f.Tenant.String(), driverID.String())
		require.NoError(t, err)
		_, err = tx.Exec(ctx, `SELECT app.submit_inspection($1::jsonb)`, string(payload))
		return err
	}
	for _, tc := range []struct {
		field    string
		at, past any
	}{
		{"treads", []float64{limits.TreadCeilingMm, 8, 8}, []float64{limits.TreadCeilingMm + 1, 8, 8}},
		{"pressure_kpa", limits.PressureCeilingKpa, limits.PressureCeilingKpa + 1},
	} {
		t.Run(tc.field, func(t *testing.T) {
			require.NoError(t, submit(tc.field, tc.at))
			var refused *pgconn.PgError
			require.ErrorAs(t, submit(tc.field, tc.past), &refused)
			require.Equal(t, "TY005", refused.Code)
			require.Contains(t, refused.Message, "outside the accepted range")
		})
	}

	t.Run("a month", func(t *testing.T) {
		_, tyreID := capturePositionAndTyre(t, ctx, admin, f.Horse)
		var lossPerDay, perMonth float64
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT 1.0 / span_days, rate_mm_per_month::float8 FROM app.wear_rate_mm_per_month($1)`,
			tyreID).Scan(&lossPerDay, &perMonth))
		require.InDelta(t, limits.DaysPerMonth*lossPerDay, perMonth, 0.0001, "the fixture's tyre loses 1 mm over its readings")
	})
}
