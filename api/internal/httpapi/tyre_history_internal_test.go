package httpapi

import (
	"encoding/json"
	"testing"

	req "github.com/stretchr/testify/require" // aliased: see ratelimit_test.go
)

// Every role holding ManageAssets holds ViewValuation today and the
// capability table has no test seam, so, as tyreJSONFor's test says of the
// register, this is the only place the hidden branch runs.
func TestTyreHistoryResponseForProjectsMoneyByCapability(t *testing.T) {
	cost, casing, proceeds := "2450.00", "1200.00", "950.00"
	ref, reason := "R-1", "sold"
	entries := []tyreHistoryEntryJSON{
		{EntryID: "event:a", Kind: "RETREAD_RETURNED", RetreadCost: &cost, CasingValue: &casing, ReportReference: &ref},
		{EntryID: "event:b", Kind: "SOLD", Proceeds: &proceeds, Reason: &reason},
	}
	tyre := tyreHistoryTyreJSON{ID: "t1", DisplayCode: "T-1", State: "SOLD", Status: "RETREAD", RetreadCount: 1}

	hidden, err := json.Marshal(tyreHistoryResponseFor(tyre, map[string]string{}, entries, false))
	req.NoError(t, err)
	var got struct {
		MoneyVisible bool             `json:"moneyVisible"`
		Entries      []map[string]any `json:"entries"`
	}
	req.NoError(t, json.Unmarshal(hidden, &got))
	req.False(t, got.MoneyVisible)
	req.Contains(t, string(hidden), `"moneyVisible":false`)
	for _, e := range got.Entries {
		for _, k := range []string{"retreadCost", "casingValue", "proceeds"} {
			v, present := e[k]
			req.True(t, present, "%s is absent from the wire, not null", k)
			req.Nil(t, v, "%s leaked to a caller without ViewValuation", k)
		}
	}
	req.Equal(t, "RETREAD_RETURNED", got.Entries[0]["kind"])
	req.Equal(t, "R-1", got.Entries[0]["reportReference"])
	req.Equal(t, "sold", got.Entries[1]["reason"])
	req.Equal(t, false, got.Entries[1]["casingRejected"])
	// The projection copies; the caller's entries keep their money.
	req.Equal(t, "2450.00", *entries[0].RetreadCost)

	shown, err := json.Marshal(tyreHistoryResponseFor(tyre, map[string]string{}, entries, true))
	req.NoError(t, err)
	for _, s := range []string{`"moneyVisible":true`, `"retreadCost":"2450.00"`, `"casingValue":"1200.00"`, `"proceeds":"950.00"`} {
		req.Contains(t, string(shown), s)
	}

	empty, err := json.Marshal(tyreHistoryResponseFor(tyre, nil, nil, true))
	req.NoError(t, err)
	req.Contains(t, string(empty), `"entries":[]`)
	req.Contains(t, string(empty), `"removalReasonLabels":{}`)
}
