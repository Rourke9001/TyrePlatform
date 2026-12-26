package httpapi

import (
	"encoding/json"
	"testing"

	"github.com/google/uuid"

	"github.com/stretchr/testify/require"
)

func TestTyreJSONForProjectsMoneyByCapability(t *testing.T) {
	price, rate, casing := "1500.00", "250.0000", "800.00"
	source, rateBasis, basis := "INVOICE", "RETREAD_COST", "ACTUAL"
	depotID, depotName := uuid.NewString(), "Johannesburg"
	row := tyreRow{
		id:            uuid.New(),
		displayCode:   "UNIT-1",
		state:         "IN_STOCK",
		status:        "NEW",
		retreadCount:  0,
		purchasePrice: &price,
		randPerMm:     &rate,
		casingValue:   &casing,
		costSource:    &source,
		rateBasis:     &rateBasis,
		casingBasis:   &basis,
		depotID:       &depotID,
		depotName:     &depotName,
	}

	withMoney := tyreJSONFor(row, true)
	require.NotNil(t, withMoney.PurchasePrice)
	require.Equal(t, price, *withMoney.PurchasePrice)
	require.NotNil(t, withMoney.RandPerMm)
	require.Equal(t, rate, *withMoney.RandPerMm)
	require.NotNil(t, withMoney.CasingValue)
	require.Equal(t, casing, *withMoney.CasingValue)
	require.NotNil(t, withMoney.CostSource)
	require.Equal(t, source, *withMoney.CostSource)
	require.NotNil(t, withMoney.RateBasis)
	require.Equal(t, rateBasis, *withMoney.RateBasis)
	require.NotNil(t, withMoney.CasingBasis)
	require.Equal(t, basis, *withMoney.CasingBasis)

	withoutMoney := tyreJSONFor(row, false)
	wire, err := json.Marshal(withoutMoney)
	require.NoError(t, err)
	for _, field := range []string{"purchasePrice", "randPerMm", "casingValue", "costSource", "rateBasis", "casingBasis"} {
		require.Contains(t, string(wire), `"`+field+`":null`)
	}
	require.Nil(t, withoutMoney.PurchasePrice)
	require.Nil(t, withoutMoney.RandPerMm)
	require.Nil(t, withoutMoney.CasingValue)
	require.Nil(t, withoutMoney.CostSource)
	require.Nil(t, withoutMoney.RateBasis)
	require.Nil(t, withoutMoney.CasingBasis)
	require.Equal(t, row.displayCode, withoutMoney.DisplayCode)
	require.Equal(t, row.id.String(), withoutMoney.ID)
	require.Equal(t, row.state, withoutMoney.State)
	require.Equal(t, row.status, withoutMoney.Status)
	require.Equal(t, row.depotID, withoutMoney.DepotID)
	require.Equal(t, row.depotName, withoutMoney.DepotName)
	require.Equal(t, row.depotID, withMoney.DepotID)
	require.Equal(t, row.depotName, withMoney.DepotName)
}
