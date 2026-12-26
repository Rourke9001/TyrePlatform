package httpapi

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestAnEstateWithNoTotalRowIsAnErrorAndNotAZero(t *testing.T) {
	for name, rows := range map[string][]estateRowJSON{
		"no rows":           {},
		"only a part of it": {{Level: "TENANT", LocationClass: "FITTED", TyreCount: 27}},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := estateTotal(rows)
			require.ErrorContains(t, err, "no total row")
		})
	}

	total, err := estateTotal([]estateRowJSON{{LocationClass: "FITTED", TyreCount: 1}, {LocationClass: "ALL", TyreCount: 3}})
	require.NoError(t, err)
	require.Equal(t, int64(3), total.TyreCount)
}
