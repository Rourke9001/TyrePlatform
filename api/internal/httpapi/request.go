package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

func pathID(w http.ResponseWriter, r *http.Request, name string) (uuid.UUID, bool) {
	raw := chi.URLParam(r, name)
	id, err := uuid.Parse(raw)
	if err != nil {
		writeError(r.Context(), w, http.StatusBadRequest, codeBadRequest, "malformed id in path")
		return uuid.Nil, false
	}
	return id, true
}

func writeJSON(ctx context.Context, w http.ResponseWriter, body any) {
	writeStatus(ctx, w, http.StatusOK, body)
}

type errorBody struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Detail  any    `json:"detail,omitempty"`
}

func writeError(ctx context.Context, w http.ResponseWriter, status int, code, message string) {
	writeErrorDetail(ctx, w, status, code, message, nil)
}

func writeErrorDetail(ctx context.Context, w http.ResponseWriter, status int, code, message string, detail any) {
	writeStatus(ctx, w, status, errorBody{Code: code, Message: message, Detail: detail})
}

func writeStatus(ctx context.Context, w http.ResponseWriter, status int, body any) {
	b, err := json.Marshal(body)
	if err != nil {
		slog.ErrorContext(ctx, "encoding response", "err", err)
		writeError(ctx, w, http.StatusInternalServerError, codeInternal, msgInternal)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if _, err := w.Write(append(b, '\n')); err != nil {
		slog.WarnContext(ctx, "writing response", "err", err)
	}
}

const maxTextLen = 200

const maxUnitTags = 50

const maxUnitTexts = 7

// An edit of a unit is the largest write. It says each value twice: what the
// page showed, and what it becomes.
const maxWriteBytes = 2 * (maxUnitTexts + maxUnitTags) * maxTextLen * utf8.UTFMax

const isoDate = "2006-01-02"

type invalidError struct {
	field, why string
}

func (e invalidError) Error() string { return e.field + " " + e.why }

func invalid(field, why string) error {
	return invalidError{field: field, why: why}
}

func decodeJSON(w http.ResponseWriter, r *http.Request, into any) bool {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxWriteBytes))
	if err != nil {
		writeError(r.Context(), w, http.StatusBadRequest, codeBadRequest, "body too large or unreadable")
		return false
	}
	if err := json.Unmarshal(raw, into); err != nil {
		writeError(r.Context(), w, http.StatusBadRequest, codeMalformedJSON, "malformed json")
		return false
	}
	return true
}

func decodeJSONStrict(w http.ResponseWriter, r *http.Request, into any) bool {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxWriteBytes))
	if err != nil {
		writeError(r.Context(), w, http.StatusBadRequest, codeBadRequest, "body too large or unreadable")
		return false
	}
	if !json.Valid(raw) || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		writeError(r.Context(), w, http.StatusBadRequest, codeMalformedJSON, "malformed json")
		return false
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(into); err != nil {
		if field, found := unknownJSONField(err); found {
			writeError(r.Context(), w, http.StatusUnprocessableEntity, codeInvalidSubmission,
				clipCallerText(field)+" is not a field of this request")
			return false
		}
		writeError(r.Context(), w, http.StatusBadRequest, codeMalformedJSON, "malformed json")
		return false
	}
	return true
}

const maxEchoedBytes = 200

func clipCallerText(s string) string {
	if len(s) <= maxEchoedBytes {
		return s
	}
	return strings.ToValidUTF8(s[:maxEchoedBytes], "")
}

const unknownFieldPrefix = `json: unknown field `

func unknownJSONField(err error) (string, bool) {
	msg := err.Error()
	if !strings.HasPrefix(msg, unknownFieldPrefix) {
		return "", false
	}
	name, unquoteErr := strconv.Unquote(strings.TrimPrefix(msg, unknownFieldPrefix))
	if unquoteErr != nil {
		return "", false
	}
	return name, true
}

func refuseInvalid(w http.ResponseWriter, r *http.Request, err error) bool {
	if err == nil {
		return false
	}
	writeError(r.Context(), w, http.StatusUnprocessableEntity, codeInvalidSubmission, err.Error())
	return true
}

func tooLong(s string) bool {
	return utf8.RuneCountInString(s) > maxTextLen
}

func text(field string, in *string) (*string, error) {
	trimmed, err := textOrClear(field, in)
	if err != nil || trimmed == nil || *trimmed == "" {
		return nil, err
	}
	return trimmed, nil
}

func textOrClear(field string, in *string) (*string, error) {
	if in == nil {
		return nil, nil
	}
	trimmed := strings.TrimSpace(*in)
	if tooLong(trimmed) {
		return nil, invalid(field, "is too long")
	}
	return &trimmed, nil
}

type optional[T any] struct {
	Set   bool
	Value *T
}

func (o *optional[T]) UnmarshalJSON(raw []byte) error {
	o.Set = true
	return json.Unmarshal(raw, &o.Value)
}

func uuidField(field, raw string) (uuid.UUID, error) {
	id, err := uuid.Parse(raw)
	if err != nil {
		return uuid.Nil, invalid(field, "must be a uuid")
	}
	return id, nil
}

type castableUUID uuid.UUID

func (id *castableUUID) UnmarshalText(text []byte) error {
	if err := (*uuid.UUID)(id).UnmarshalText(text); err != nil {
		return err
	}
	if !postgresReadsUUID(string(text)) {
		return errors.New("a uuid in a form Postgres does not read")
	}
	return nil
}

func postgresReadsUUID(s string) bool {
	switch len(s) {
	case 32, 36:
		return true
	case 38:
		return s[0] == '{' && s[37] == '}'
	default:
		return false
	}
}

func requiredText(field, raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", invalid(field, "is required")
	}
	if tooLong(trimmed) {
		return "", invalid(field, "is too long")
	}
	return trimmed, nil
}

func instantField(field string, raw *string) (*time.Time, error) {
	if raw == nil {
		return nil, nil
	}
	at, err := time.Parse(time.RFC3339, *raw)
	if err != nil {
		return nil, invalid(field, "must be an RFC 3339 instant")
	}
	return &at, nil
}

func dateField(field string, raw *string) (*string, error) {
	if raw == nil {
		return nil, nil
	}
	trimmed := strings.TrimSpace(*raw)
	if !isISODate(trimmed) {
		return nil, invalid(field, "must be a date as YYYY-MM-DD")
	}
	return &trimmed, nil
}

func occurredFields(at, on *string) (*time.Time, *string, error) {
	instant, err := instantField("occurredAt", at)
	if err != nil {
		return nil, nil, err
	}
	day, err := dateField("occurredOn", on)
	if err != nil {
		return nil, nil, err
	}
	if instant != nil && day != nil {
		return nil, nil, invalid("occurredOn", "and occurredAt cannot both be given; a movement names a day or an instant")
	}
	return instant, day, nil
}

func isISODate(s string) bool {
	t, err := time.Parse(isoDate, s)
	return err == nil && t.Year() >= 1
}

func optionalID(field string, raw *string) (*string, error) {
	if raw == nil {
		return nil, nil
	}
	id, err := uuidField(field, *raw)
	if err != nil {
		return nil, err
	}
	canonical := id.String()
	return &canonical, nil
}

// An empty string clears the id. Null, like a field left out, does not change it.
func idOrClear(field string, raw *string) (*string, error) {
	if raw == nil {
		return nil, nil
	}
	trimmed := strings.TrimSpace(*raw)
	if trimmed == "" {
		return &trimmed, nil
	}
	return optionalID(field, &trimmed)
}

var errTooManyTags = invalid("tags", fmt.Sprintf("may hold at most %d names on one unit", maxUnitTags))

func cleanTags(in []string) ([]string, error) {
	if len(in) > maxUnitTags {
		return nil, errTooManyTags
	}
	out := make([]string, 0, len(in))
	seen := make(map[string]bool, len(in))
	for _, raw := range in {
		name := strings.TrimSpace(raw)
		if name == "" {
			return nil, invalid("tags", "may not contain a blank name")
		}
		if tooLong(name) {
			return nil, invalid("tags", "contains a name that is too long")
		}
		if seen[name] {
			continue
		}
		seen[name] = true
		out = append(out, name)
	}
	return out, nil
}
