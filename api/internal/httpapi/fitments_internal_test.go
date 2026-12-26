package httpapi

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestDecodeFitWarningsNeverAnswersNil(t *testing.T) {
	for _, tc := range []struct {
		name string
		raw  []byte
		want []fitWarningJSON
	}{
		{"a SQL NULL", nil, []fitWarningJSON{}},
		{"a jsonb null literal", []byte(`null`), []fitWarningJSON{}},
		{"the empty array app.fit_tyre actually answers", []byte(`[]`), []fitWarningJSON{}},
		{
			"warnings forwarded verbatim",
			[]byte(`[{"code":"FIT_RETREAD_ON_STEER","message":"a retread on a steer axle"}]`),
			[]fitWarningJSON{{Code: "FIT_RETREAD_ON_STEER", Message: "a retread on a steer axle"}},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := decodeFitWarnings(tc.raw)
			require.NoError(t, err)
			require.NotNil(t, got, "an empty list, never a nil one")
			require.Equal(t, tc.want, got)
		})
	}

	got, err := decodeFitWarnings([]byte(`{"code":"NOT_A_LIST"}`))
	require.Error(t, err)
	require.Nil(t, got)
}

func TestRotatePayloadNamesADestinationOnlyWhenTheCallerDid(t *testing.T) {
	anchored := "11111111-1111-4111-8111-111111111111"
	crossing := "22222222-2222-4222-8222-222222222222"
	position := "33333333-3333-4333-8333-333333333333"

	moves, err := rotateRequest{Moves: []rotateMove{
		{TyreID: anchored, ToPositionID: position, TreadMm: "8.0"},
		{TyreID: anchored, ToVehicleID: &crossing, ToPositionID: position, TreadMm: "8.0"},
	}}.payload()
	require.NoError(t, err)
	require.Len(t, moves, 2)

	_, present := moves[0]["to_vehicle_id"]
	require.False(t, present, "a move naming no destination carries no key, not a null")
	require.Equal(t, crossing, moves[1]["to_vehicle_id"])

	upper := "22222222-2222-4222-8222-22222222222A"
	crossed, err := rotateRequest{Moves: []rotateMove{
		{TyreID: anchored, ToVehicleID: &upper, ToPositionID: position, TreadMm: "8.0"},
	}}.payload()
	require.NoError(t, err)
	require.Equal(t, strings.ToLower(upper), crossed[0]["to_vehicle_id"])
}

func TestRotateOdometerPayloadDistinguishesNoneFromEmpty(t *testing.T) {
	anchor := "11111111-1111-4111-8111-111111111111"
	other := "2a2a2a2a-2b2b-4c2c-8d2d-2e2e2e2e2e2e"

	none, err := rotateRequest{}.odometerPayload(anchor)
	require.NoError(t, err)
	require.Nil(t, none, "a body naming no odometer gives the function nothing to read")

	empty, err := rotateRequest{Odometers: map[string]int64{}}.odometerPayload(anchor)
	require.NoError(t, err)
	require.NotNil(t, empty, "a body naming an empty set asked for one")
	require.Empty(t, empty)

	lone, err := rotateRequest{Odometer: int64Ref(1500)}.odometerPayload(anchor)
	require.NoError(t, err)
	require.Equal(t, map[string]int64{anchor: 1500}, lone)

	_, err = rotateRequest{Odometers: map[string]int64{
		other: 1500, strings.ToUpper(other): 1600,
	}}.odometerPayload(anchor)
	require.Error(t, err)
	require.Contains(t, err.Error(), "odometers.")

	long := strings.Repeat("k", maxTextLen*4)
	_, err = rotateRequest{Odometers: map[string]int64{long: 1500}}.odometerPayload(anchor)
	require.Error(t, err, "a key no uuid could be is still refused")
	require.Equal(t, "odometers."+strings.Repeat("k", maxTextLen)+" must be a uuid", err.Error())
	require.NotContains(t, err.Error(), strings.Repeat("k", maxTextLen+1),
		"the caller's key reaches the message clipped, not whole")
}

func int64Ref(v int64) *int64 { return &v }
