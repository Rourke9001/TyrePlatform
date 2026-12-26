package httpapi

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestTyreHistoryResponseForProjectsMoneyByCapability(t *testing.T) {
	cost, casing, proceeds := "2450.00", "1200.00", "950.00"
	ref, reason := "R-1", "sold"
	entries := []tyreHistoryEntryJSON{
		{EntryID: "event:a", Kind: "RETREAD_RETURNED", RetreadCost: &cost, CasingValue: &casing, ReportReference: &ref},
		{EntryID: "event:b", Kind: "SOLD", Proceeds: &proceeds, Reason: &reason},
	}
	tyre := tyreHistoryTyreJSON{ID: "t1", DisplayCode: "T-1", State: "SOLD", Status: "RETREAD", RetreadCount: 1}

	t.Run("hidden money is null", func(t *testing.T) {
		hidden, err := json.Marshal(tyreHistoryResponseFor(tyre, map[string]string{}, entries, false))
		require.NoError(t, err)
		var got struct {
			MoneyVisible bool             `json:"moneyVisible"`
			Entries      []map[string]any `json:"entries"`
		}
		require.NoError(t, json.Unmarshal(hidden, &got))
		require.False(t, got.MoneyVisible)
		require.Contains(t, string(hidden), `"moneyVisible":false`)
		for _, e := range got.Entries {
			for _, k := range []string{"retreadCost", "casingValue", "proceeds"} {
				v, present := e[k]
				require.True(t, present, "%s is absent from the wire, not null", k)
				require.Nil(t, v, "%s leaked to a caller without ViewValuation", k)
			}
		}
		require.Equal(t, "RETREAD_RETURNED", got.Entries[0]["kind"])
		require.Equal(t, "R-1", got.Entries[0]["reportReference"])
		require.Equal(t, "sold", got.Entries[1]["reason"])
		require.Equal(t, false, got.Entries[1]["casingRejected"])
		require.Equal(t, "2450.00", *entries[0].RetreadCost, "the caller's own entries keep their money")
	})
	t.Run("shown money is a string", func(t *testing.T) {
		shown, err := json.Marshal(tyreHistoryResponseFor(tyre, map[string]string{}, entries, true))
		require.NoError(t, err)
		for _, s := range []string{`"moneyVisible":true`, `"retreadCost":"2450.00"`, `"casingValue":"1200.00"`, `"proceeds":"950.00"`} {
			require.Contains(t, string(shown), s)
		}
	})
	t.Run("no entries and no labels are empty and not null", func(t *testing.T) {
		empty, err := json.Marshal(tyreHistoryResponseFor(tyre, nil, nil, true))
		require.NoError(t, err)
		require.Contains(t, string(empty), `"entries":[]`)
		require.Contains(t, string(empty), `"removalReasonLabels":{}`)
	})
}
