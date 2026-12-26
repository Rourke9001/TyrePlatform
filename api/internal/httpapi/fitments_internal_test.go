package httpapi

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestRotatePayloadNamesADestinationOnlyWhenTheCallerDid(t *testing.T) {
	const (
		tyre     = "11111111-1111-4111-8111-111111111111"
		position = "33333333-3333-4333-8333-333333333333"
	)
	payloadOf := func(t *testing.T, toVehicle *string) map[string]any {
		t.Helper()
		moves, err := rotateRequest{Moves: []rotateMove{
			{TyreID: tyre, ToVehicleID: toVehicle, ToPositionID: position, TreadMm: "8.0"},
		}}.payload()
		require.NoError(t, err)
		require.Len(t, moves, 1)
		return moves[0]
	}

	t.Run("no destination sends no key, not a null", func(t *testing.T) {
		_, present := payloadOf(t, nil)["to_vehicle_id"]
		require.False(t, present)
	})
	t.Run("a destination is sent", func(t *testing.T) {
		other := "22222222-2222-4222-8222-222222222222"
		require.Equal(t, other, payloadOf(t, &other)["to_vehicle_id"])
	})
	t.Run("a destination in capitals is sent in small letters", func(t *testing.T) {
		upper := "22222222-2222-4222-8222-22222222222A"
		require.Equal(t, strings.ToLower(upper), payloadOf(t, &upper)["to_vehicle_id"])
	})
}

func TestRotateOdometerPayload(t *testing.T) {
	anchor := "11111111-1111-4111-8111-111111111111"
	other := "2a2a2a2a-2b2b-4c2c-8d2d-2e2e2e2e2e2e"

	t.Run("no odometer gives the function nothing to read", func(t *testing.T) {
		none, err := rotateRequest{}.odometerPayload(anchor)
		require.NoError(t, err)
		require.Nil(t, none)
	})
	t.Run("an empty set stays an empty set", func(t *testing.T) {
		empty, err := rotateRequest{Odometers: map[string]int64{}}.odometerPayload(anchor)
		require.NoError(t, err)
		require.NotNil(t, empty)
		require.Empty(t, empty)
	})
	t.Run("a lone reading belongs to the unit in the path", func(t *testing.T) {
		lone, err := rotateRequest{Odometer: int64Ref(1500)}.odometerPayload(anchor)
		require.NoError(t, err)
		require.Equal(t, map[string]int64{anchor: 1500}, lone)
	})
	t.Run("one unit read twice is refused", func(t *testing.T) {
		_, err := rotateRequest{Odometers: map[string]int64{
			other: 1500, strings.ToUpper(other): 1600,
		}}.odometerPayload(anchor)
		require.ErrorContains(t, err, "odometers.")
		require.ErrorContains(t, err, "reads a unit this body already reads")
	})
	t.Run("a key that is no uuid is clipped in the message", func(t *testing.T) {
		long := strings.Repeat("k", maxEchoedBytes*4)
		_, err := rotateRequest{Odometers: map[string]int64{long: 1500}}.odometerPayload(anchor)
		require.EqualError(t, err, "odometers."+strings.Repeat("k", maxEchoedBytes)+" must be a uuid")
	})
	t.Run("a key of accented letters is clipped between letters", func(t *testing.T) {
		long := "k" + strings.Repeat("\u00e9", maxEchoedBytes)
		_, err := rotateRequest{Odometers: map[string]int64{long: 1500}}.odometerPayload(anchor)
		require.EqualError(t, err, "odometers.k"+strings.Repeat("\u00e9", maxEchoedBytes/2-1)+" must be a uuid")
	})
}

func int64Ref(v int64) *int64 { return &v }
