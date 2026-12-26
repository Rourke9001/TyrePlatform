package httpapi

import (
	"encoding/json"
	"testing"

	"github.com/google/uuid"

	req "github.com/stretchr/testify/require"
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
	req.NotNil(t, withMoney.PurchasePrice)
	req.Equal(t, price, *withMoney.PurchasePrice)
	req.NotNil(t, withMoney.RandPerMm)
	req.Equal(t, rate, *withMoney.RandPerMm)
	req.NotNil(t, withMoney.CasingValue)
	req.Equal(t, casing, *withMoney.CasingValue)
	req.NotNil(t, withMoney.CostSource)
	req.Equal(t, source, *withMoney.CostSource)
	req.NotNil(t, withMoney.RateBasis)
	req.Equal(t, rateBasis, *withMoney.RateBasis)
	req.NotNil(t, withMoney.CasingBasis)
	req.Equal(t, basis, *withMoney.CasingBasis)

	withoutMoney := tyreJSONFor(row, false)
	wire, err := json.Marshal(withoutMoney)
	req.NoError(t, err)
	for _, field := range []string{"purchasePrice", "randPerMm", "casingValue", "costSource", "rateBasis", "casingBasis"} {
		req.Contains(t, string(wire), `"`+field+`":null`)
	}
	req.Nil(t, withoutMoney.PurchasePrice)
	req.Nil(t, withoutMoney.RandPerMm)
	req.Nil(t, withoutMoney.CasingValue)
	req.Nil(t, withoutMoney.CostSource)
	req.Nil(t, withoutMoney.RateBasis)
	req.Nil(t, withoutMoney.CasingBasis)
	req.Equal(t, row.displayCode, withoutMoney.DisplayCode)
	req.Equal(t, row.id.String(), withoutMoney.ID)
	req.Equal(t, row.state, withoutMoney.State)
	req.Equal(t, row.status, withoutMoney.Status)
	req.Equal(t, row.depotID, withoutMoney.DepotID)
	req.Equal(t, row.depotName, withoutMoney.DepotName)
	req.Equal(t, row.depotID, withMoney.DepotID)
	req.Equal(t, row.depotName, withMoney.DepotName)
}
