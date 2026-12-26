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

func TestReceiveTyresSendsTheTrimmedAndParsedFields(t *testing.T) {
	const upper, lower = "6BA7B810-9DAD-11D1-80B4-00C04FD430C8", "6ba7b810-9dad-11d1-80b4-00c04fd430c8"
	for _, tt := range []struct {
		name string
		body string
		want string
	}{
		{"nothing sent", `{}`, `{}`},
		{"a zero quantity is kept", `{"quantity":0}`, `{"quantity":0}`},
		{"blank text is dropped", `{"displayCode":"  ","invoiceNumber":""}`, `{}`},
		{
			"every field",
			`{"quantity":4,"displayCode":" T-1 ","sizeId":"` + upper + `","brandId":"` + upper + `","patternId":"` + upper + `",
			  "purchaseDate":" 2026-07-01 ","purchasePrice":"1500.00","costSource":"INVOICE","newTreadMm":"14.0",
			  "receivedDate":"2026-07-02","depotId":"` + upper + `","invoiceNumber":" INV-1 "}`,
			`{"quantity":4,"display_code":"T-1","size_id":"` + lower + `","brand_id":"` + lower + `","pattern_id":"` + lower + `",
			  "purchase_date":"2026-07-01","purchase_price":"1500.00","cost_source":"INVOICE","new_tread_mm":"14.0",
			  "received_date":"2026-07-02","depot_id":"` + lower + `","invoice_number":"INV-1"}`,
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var body receiveTyresRequest
			require.NoError(t, json.Unmarshal([]byte(tt.body), &body))
			payload, err := body.validate()
			require.NoError(t, err)
			raw, err := json.Marshal(payload)
			require.NoError(t, err)
			require.JSONEq(t, tt.want, string(raw))
		})
	}
}
