package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/testdb"
)

type probeBody struct {
	Odometer *int           `json:"odometer"`
	Count    int            `json:"count,string"`
	ByNum    map[int]string `json:"byNum"`
}

func TestDecodingRefusesAValueItCannotStoreAndNamesNoField(t *testing.T) {
	decoders := map[string]func(http.ResponseWriter, *http.Request, any) bool{
		"decodeJSON": decodeJSON, "decodeJSONStrict": decodeJSONStrict,
	}
	for name, decode := range decoders {
		for _, body := range []string{
			`{"odometer":"1500"}`, `{"odometer":1.5}`, `{"odometer":1e400}`,
			`{"count":"abc"}`, `{"byNum":{"abc":"x"}}`, `{"odometer":`,
		} {
			t.Run(name+" "+body, func(t *testing.T) {
				rec := httptest.NewRecorder()
				r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
				var into probeBody
				require.False(t, decode(rec, r, &into))
				require.Equal(t, http.StatusBadRequest, rec.Code)
				var refusal errorBody
				require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &refusal))
				require.Equal(t, errorBody{Code: "malformed_json", Message: "malformed json"}, refusal)
			})
		}
	}
}

func TestDecodeJSONStrictRefusesAnythingAfterTheBody(t *testing.T) {
	for _, body := range []string{`{"odometer":1} x`, `{"odometer":1}}`, `{"odometer":1}{"odometer":2}`, `null`, ` null `, ``} {
		t.Run(body, func(t *testing.T) {
			rec := httptest.NewRecorder()
			var into probeBody
			require.False(t, decodeJSONStrict(rec, httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body)), &into))
			require.Equal(t, http.StatusBadRequest, rec.Code)
			require.JSONEq(t, `{"code":"malformed_json","message":"malformed json"}`, rec.Body.String())
		})
	}
	t.Run("a control: space around one value is accepted", func(t *testing.T) {
		var into probeBody
		rec := httptest.NewRecorder()
		require.True(t, decodeJSONStrict(rec, httptest.NewRequest(http.MethodPost, "/", strings.NewReader(" {\"odometer\":1}\n")), &into))
		require.Equal(t, 1, *into.Odometer)
	})
}

func TestOptionalTellsAbsentNullEmptyAndAValueApart(t *testing.T) {
	empty, value := "", "x"
	for _, tt := range []struct {
		name, body string
		want       optional[string]
	}{
		{"absent", `{}`, optional[string]{}},
		{"null", `{"field":null}`, optional[string]{Set: true}},
		{"empty", `{"field":""}`, optional[string]{Set: true, Value: &empty}},
		{"a value", `{"field":"x"}`, optional[string]{Set: true, Value: &value}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var body struct {
				Field optional[string] `json:"field"`
			}
			require.NoError(t, json.Unmarshal([]byte(tt.body), &body))
			require.Equal(t, tt.want, body.Field)
		})
	}
}

func TestDecodeJSONStrictClipsAnUnknownFieldBetweenLetters(t *testing.T) {
	name := "k" + strings.Repeat("\u00e9", maxEchoedBytes)
	body, err := json.Marshal(map[string]int{name: 1})
	require.NoError(t, err)
	rec := httptest.NewRecorder()
	var into probeBody
	require.False(t, decodeJSONStrict(rec, httptest.NewRequest(http.MethodPost, "/", strings.NewReader(string(body))), &into))
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code)
	var refusal errorBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &refusal))
	require.Equal(t, "k"+strings.Repeat("\u00e9", maxEchoedBytes/2-1)+" is not a field of this request", refusal.Message)
}

func TestPostgresReadsUUIDAgreesWithTheCast(t *testing.T) {
	appURL := testdb.App(t)
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, appURL)
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close(context.Background()) })

	const id = "6ba7b810-9dad-11d1-80b4-00c04fd430c8"
	const digits = "0123456789abcdefABCDEF"
	var texts []string
	for _, base := range []string{id, strings.ReplaceAll(id, "-", "")} {
		for i := range len(base) {
			for _, d := range digits {
				texts = append(texts, base[:i]+string(d)+base[i+1:])
			}
		}
	}
	for first := byte(1); first < 128; first++ {
		for last := byte(1); last < 128; last++ {
			texts = append(texts, string([]byte{first})+id+string([]byte{last}))
		}
	}
	const prefix = "urn:uuid:"
	for mask := range 1 << len(prefix) {
		var p strings.Builder
		for i := range len(prefix) {
			c := prefix[i : i+1]
			if mask&(1<<i) != 0 {
				c = strings.ToUpper(c)
			}
			p.WriteString(c)
		}
		texts = append(texts, p.String()+id)
	}
	accepted := texts[:0]
	for _, s := range texts {
		if _, err := uuid.Parse(s); err == nil {
			accepted = append(accepted, s)
		}
	}

	rows, err := conn.Query(ctx, `SELECT s, pg_input_is_valid(s, 'uuid') FROM unnest($1::text[]) AS s`, accepted)
	require.NoError(t, err)
	var checked, read int
	var disagree []string
	for rows.Next() {
		var s string
		var valid bool
		require.NoError(t, rows.Scan(&s, &valid))
		checked++
		if valid {
			read++
		}
		if postgresReadsUUID(s) != valid {
			disagree = append(disagree, s)
		}
	}
	require.NoError(t, rows.Err())
	t.Logf("%d of %d texts parse as a uuid, and the cast reads %d of them", checked, len(texts), read)
	require.Equal(t, len(accepted), checked)
	require.Empty(t, disagree, "texts where postgresReadsUUID and the cast disagree")
	require.NotZero(t, read, "a control: the cast reads some of these texts")
	require.Less(t, read, checked, "a control: the cast refuses some of these texts")
}

func TestDateChecksAgreeWithTheCast(t *testing.T) {
	appURL := testdb.App(t)
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, appURL)
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close(context.Background()) })

	var texts []string
	for _, y := range []int{0, 1, 2, 3, 4, 100, 400, 1582, 1900, 2000, 2024, 2100, 9999} {
		for m := 0; m <= 13; m++ {
			for d := 0; d <= 32; d++ {
				texts = append(texts, fmt.Sprintf("%04d-%02d-%02d", y, m, d))
			}
		}
	}
	rows, err := conn.Query(ctx, `SELECT s, pg_input_is_valid(s, 'date') FROM unnest($1::text[]) AS s`, texts)
	require.NoError(t, err)
	var checked, read int
	var disagree []string
	for rows.Next() {
		var s string
		var valid bool
		require.NoError(t, rows.Scan(&s, &valid))
		checked++
		if valid {
			read++
		}
		_, fieldErr := dateField("d", &s)
		_, paramErr := dateParam(url.Values{"d": {s}}, "d")
		if (fieldErr == nil) != valid || (paramErr == nil) != valid {
			disagree = append(disagree, s)
		}
	}
	require.NoError(t, rows.Err())
	require.Equal(t, len(texts), checked)
	require.Empty(t, disagree, "texts where a date check and the cast disagree")
	require.NotZero(t, read, "a control: the cast reads some of these texts")
	require.Less(t, read, checked, "a control: the cast refuses some of these texts")
}
