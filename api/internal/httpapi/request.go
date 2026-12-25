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
	"reflect"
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
	w.Header().Set("Content-Type", "application/json")
	b, err := json.Marshal(body)
	if err != nil {
		slog.ErrorContext(ctx, "encoding response", "err", err)
		return
	}
	if _, err := w.Write(append(b, '\n')); err != nil {
		slog.WarnContext(ctx, "writing response", "err", err)
	}
}

type errorBody struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func writeError(ctx context.Context, w http.ResponseWriter, status int, code, message string) {
	writeStatus(ctx, w, status, errorBody{Code: code, Message: message})
}

func writeStatus(ctx context.Context, w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	writeJSON(ctx, w, body)
}

const maxWriteBytes = 16 << 10

const maxTextLen = 200

const maxTagsPerPatch = 50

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
		if message, named := typeErrorMessage(err, into); named {
			writeError(r.Context(), w, http.StatusBadRequest, codeMalformedJSON, message)
			return false
		}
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
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(into); err != nil {
		if field, found := unknownJSONField(err); found {
			if len(field) > maxTextLen {
				field = strings.ToValidUTF8(field[:maxTextLen], "")
			}
			writeError(r.Context(), w, http.StatusUnprocessableEntity, codeInvalidSubmission,
				field+" is not a field of this request")
			return false
		}
		writeError(r.Context(), w, http.StatusBadRequest, codeMalformedJSON, "malformed json")
		return false
	}
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		writeError(r.Context(), w, http.StatusBadRequest, codeMalformedJSON, "malformed json")
		return false
	}
	if err := dec.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		writeError(r.Context(), w, http.StatusBadRequest, codeMalformedJSON, "malformed json")
		return false
	}
	return true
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

func typeErrorMessage(err error, into any) (string, bool) {
	var typeErr *json.UnmarshalTypeError
	if !errors.As(err, &typeErr) {
		return "", false
	}
	field, named := typeErrorField(typeErr, into)
	if !named {
		return "", false
	}
	if strings.HasPrefix(typeErr.Value, "number ") && isNumber(deref(typeErr.Type)) {
		return field + " holds a number this field does not accept", true
	}
	return field + " holds a value of the wrong type", true
}

func isNumber(t reflect.Type) bool {
	switch t.Kind() {
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64,
		reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64, reflect.Uintptr,
		reflect.Float32, reflect.Float64:
		return true
	default:
		return false
	}
}

func typeErrorField(typeErr *json.UnmarshalTypeError, into any) (string, bool) {
	if typeErr.Field == "" {
		return "", false
	}
	names, leaf, ok := tagPath(reflect.TypeOf(into), strings.Split(typeErr.Field, "."))
	if !ok || len(names) == 0 {
		return "", false
	}
	if leaf != nil && typeErr.Type != nil && leaf != deref(typeErr.Type) {
		return "", false
	}
	return strings.Join(names, "."), true
}

func tagPath(t reflect.Type, segments []string) ([]string, reflect.Type, bool) {
	t = deref(t)
	if t == nil {
		return nil, nil, false
	}
	if len(segments) == 0 {
		return nil, t, true
	}
	switch t.Kind() {
	case reflect.Map:
		return nil, nil, true
	case reflect.Slice, reflect.Array:
		if !isIndex(segments[0]) {
			return nil, nil, false
		}
		return tagPath(t.Elem(), segments[1:])
	case reflect.Struct:
		name, field, ok := jsonField(t, segments[0])
		if !ok {
			return nil, nil, false
		}
		rest, leaf, ok := tagPath(field, segments[1:])
		if !ok {
			return nil, nil, false
		}
		return append([]string{name}, rest...), leaf, true
	default:
		return nil, nil, false
	}
}

func deref(t reflect.Type) reflect.Type {
	for t != nil && t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	return t
}

func isIndex(segment string) bool {
	_, err := strconv.ParseUint(segment, 10, 0)
	return err == nil
}

type jsonMatch struct {
	name string
	typ  reflect.Type
}

func jsonField(t reflect.Type, segment string) (string, reflect.Type, bool) {
	found := foldMatches(t, segment, map[reflect.Type]bool{})
	if len(found) != 1 {
		return "", nil, false
	}
	return found[0].name, found[0].typ, true
}

func foldMatches(t reflect.Type, segment string, seen map[reflect.Type]bool) []jsonMatch {
	if seen[t] {
		return nil
	}
	seen[t] = true
	var found []jsonMatch
	for i := range t.NumField() {
		f := t.Field(i)
		tag := f.Tag.Get("json")
		if tag == "-" {
			continue
		}
		name, _, _ := strings.Cut(tag, ",")
		embeddedStruct := f.Anonymous && deref(f.Type).Kind() == reflect.Struct
		if embeddedStruct && name == "" {
			found = append(found, foldMatches(deref(f.Type), segment, seen)...)
			continue
		}
		if !f.IsExported() && !embeddedStruct {
			continue
		}
		if name == "" {
			name = f.Name
		}
		if strings.EqualFold(name, segment) {
			found = append(found, jsonMatch{name, f.Type})
		}
	}
	return found
}

func refuseInvalid(w http.ResponseWriter, r *http.Request, err error) bool {
	if err == nil {
		return false
	}
	writeError(r.Context(), w, http.StatusUnprocessableEntity, codeInvalidSubmission, err.Error())
	return true
}

func text(field string, in *string) (*string, error) {
	if in == nil {
		return nil, nil
	}
	trimmed := strings.TrimSpace(*in)
	if trimmed == "" {
		return nil, nil
	}
	if utf8.RuneCountInString(trimmed) > maxTextLen {
		return nil, invalid(field, "is too long")
	}
	return &trimmed, nil
}

func uuidField(field, raw string) (uuid.UUID, error) {
	id, err := uuid.Parse(raw)
	if err != nil {
		return uuid.Nil, invalid(field, "must be a uuid")
	}
	return id, nil
}

var errUUIDForm = errors.New("a uuid in a form Postgres does not read")

// Use this to validate, never for its value. With repeated keys, Go matches
// names in any case and Postgres only the exact name, so the two can read
// different ids.
type castableUUID uuid.UUID

func (id *castableUUID) UnmarshalText(text []byte) error {
	if err := (*uuid.UUID)(id).UnmarshalText(text); err != nil {
		return err
	}
	if !postgresReadsUUID(string(text)) {
		return errUUIDForm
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

func optionalIDOrClear(field string, raw *string) (*string, error) {
	if raw == nil {
		return nil, nil
	}
	trimmed := strings.TrimSpace(*raw)
	if trimmed == "" {
		return &trimmed, nil
	}
	return optionalID(field, &trimmed)
}

func cleanTags(in []string) ([]string, error) {
	if len(in) > maxTagsPerPatch {
		return nil, invalid("tags", fmt.Sprintf("may name at most %d names in one edit", maxTagsPerPatch))
	}
	out := make([]string, 0, len(in))
	seen := make(map[string]bool, len(in))
	for _, raw := range in {
		name := strings.TrimSpace(raw)
		if name == "" {
			return nil, invalid("tags", "may not contain a blank name")
		}
		if len(name) > maxTextLen {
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
