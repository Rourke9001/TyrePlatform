package httpapi

import (
	"encoding/json"
	"testing"

	"github.com/google/uuid"

	"github.com/stretchr/testify/require"
)

func TestEstimateJSONForHidesMoney(t *testing.T) {
	row := &priceEstimateRow{typicalPrice: "4319.91", effectiveFrom: "2026-06-01", brandSpecific: true}

	shown := estimateJSONFor(row, true)
	require.NotNil(t, shown)
	require.Equal(t, priceEstimateJSON{TypicalPrice: "4319.91", EffectiveFrom: "2026-06-01", BrandSpecific: true}, *shown)
	require.Nil(t, estimateJSONFor(row, false), "an estimate is money, so a hidden one is no estimate")
	require.Nil(t, estimateJSONFor(nil, true), "no list entry is no estimate")
}

func TestOpenReceiptJSONForHidesTheUnitPrice(t *testing.T) {
	price := "4319.91"
	row := openReceiptRow{id: uuid.New(), priceState: "ESTIMATED", quantity: 2, inFleet: 2,
		displayCodes: []string{"A-1", "A-2"}, unitPrice: &price}

	shown := openReceiptJSONFor(row, true)
	require.NotNil(t, shown.UnitPrice)
	require.Equal(t, price, *shown.UnitPrice)
	hidden := openReceiptJSONFor(row, false)
	require.Nil(t, hidden.UnitPrice)
	wire, err := json.Marshal(hidden)
	require.NoError(t, err)
	require.Contains(t, string(wire), `"unitPrice":null`)
	require.Equal(t, row.displayCodes, hidden.DisplayCodes, "the projection hides money only")
}
